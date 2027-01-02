import type { RouterSystemSnapshot } from "@vps-smooth/core";
import { address, choice, commonTelemetry, integer, snapshotFields } from "./inspect-common.js";
import { defaultRoute, firewallFallback, linkStats, systemStats } from "./inspect-shell.js";
import { runSshCommand, SshCommandError, type SshConnectionInput, type SshProcessRunner } from "./ssh-auth.js";

/** BusyBox ash / POSIX sh. Read individual values without sourcing release files or dumping UCI. */
export const ROUTER_INSPECT_SCRIPT = String.raw`
if [ -r /etc/openwrt_release ]; then
  release=/etc/openwrt_release
  echo OS_FAMILY=openwrt
else
  release=/etc/os-release
  echo OS_FAMILY=linux
fi
awk '/^(DISTRIB_ID|NAME)=/ {fallback=$0}
     /^(DISTRIB_DESCRIPTION|PRETTY_NAME)=/ {name=$0}
     END {if (!name) name=fallback; sub(/^[^=]*=/,"",name); gsub(/["\047]/,"",name); print "DISTRO=" name}' "$release" 2>/dev/null
printf 'ARCH=%s\nKERNEL=%s\n' "$(uname -m)" "$(uname -r)"
${systemStats}
host=$(uci -q get 'system.@system[0].hostname' 2>/dev/null)
if [ -z "$host" ]; then host=$(hostname 2>/dev/null || cat /proc/sys/kernel/hostname 2>/dev/null); fi
printf 'HOSTNAME=%s\n' "$host"
model=$(board_model /tmp/sysinfo/model)
if [ -z "$model" ]; then model=$(board_model /proc/device-tree/model); fi
if [ -z "$model" ]; then model=$(cpu_from_proc); fi
printf 'CPU_MODEL=%s\n' "$model"
awk '/^SwapTotal:/ {printf "SWAP_MB=%.0f\n",$2/1024}' /proc/meminfo 2>/dev/null
df -Pm / 2>/dev/null | awk 'NR==2 && NF>=5 {
  printf "DISK_TOTAL_MB=%s\nDISK_USED_MB=%s\nDISK_AVAIL_MB=%s\nDISK_USED_PCT=%d\n",$2,$3,$4,$5
}'
if [ -d /overlay ]; then
  df -Pm /overlay 2>/dev/null | awk 'NR==2 && NF>=5 {print "OVERLAY_AVAIL_MB=" $4}'
fi
if command -v fw4 >/dev/null 2>&1; then firewall=fw4-nftables
elif command -v fw3 >/dev/null 2>&1; then firewall=fw3-iptables
${firewallFallback}
netval() { cat "/proc/sys/net/$1" 2>/dev/null || sysctl -n "net.$(printf '%s' "$1" | tr / .)" 2>/dev/null; }
echo "CONGESTION_CONTROL=$(netval ipv4/tcp_congestion_control)"
echo "AVAILABLE_CONGESTION=$(netval ipv4/tcp_available_congestion_control)"
qdisc=$(netval core/default_qdisc)
echo "DEFAULT_QDISC=$qdisc"
echo "RP_FILTER=$(netval ipv4/conf/all/rp_filter)"
echo "ACCEPT_REDIRECTS=$(netval ipv4/conf/all/accept_redirects)"
echo "CONNTRACK_MAX=$(netval netfilter/nf_conntrack_max)"
echo "CONNTRACK_COUNT=$(netval netfilter/nf_conntrack_count)"
echo "CONNTRACK_TCP_ESTABLISHED=$(netval netfilter/nf_conntrack_tcp_timeout_established)"
{
  printf '%s\n' "$qdisc"
  tc qdisc show 2>/dev/null | awk '$1=="qdisc" {print $2}'
  if [ -r /proc/net/psched ] && [ -r /proc/modules ]; then
    awk '/^sch_/ {print substr($1,5)}' /proc/modules
  fi
  for mod in /sys/module/sch_*; do
    if [ -d "$mod" ]; then printf '%s\n' "$mod"; fi
  done
} | awk '{sub(/^.*\/sch_/,""); if (NF && !seen[$1]++) list=list " " $1} END {print "AVAILABLE_QDISCS=" list}'
wan=
lan=
lan_ip=
gateway=
if command -v uci >/dev/null 2>&1; then
  mtu_fix=$(uci -q get 'firewall.@defaults[0].mtu_fix')
  if [ -z "$mtu_fix" ]; then
    for i in 0 1 2 3 4 5 6 7; do
      z=$(uci -q get "firewall.@zone[$i].mtu_fix")
      if [ "$z" = 1 ]; then mtu_fix=1; break; fi
      if [ "$z" = 0 ] && [ -z "$mtu_fix" ]; then mtu_fix=0; fi
    done
  fi
  echo "MTU_FIX=$mtu_fix"
  echo "FLOW_OFFLOADING=$(uci -q get 'firewall.@defaults[0].flow_offloading')"
  echo "PACKET_STEERING=$(uci -q get network.globals.packet_steering)"
  lan=$(uci -q get network.lan.device || uci -q get network.lan.ifname)
  echo "LAN_IFACE=$lan"
  lan_ip=$(uci -q get network.lan.ipaddr)
  gateway=$(uci -q get network.lan.gateway)
  wan=$(uci -q get network.wan.device || uci -q get network.wan.ifname)
  if [ -n "$gateway" ] || { [ -z "$wan" ] && ! uci -q get network.wan >/dev/null; }; then
    echo IS_SIDE_ROUTER=1
  else
    echo IS_SIDE_ROUTER=0
  fi
fi
${defaultRoute}
if valid_iface "$iface"; then wan=$iface; fi
if valid_iface "$wan"; then
  printf 'WAN_MTU=%s\n' "$(cat "/sys/class/net/$wan/mtu" 2>/dev/null)"
  printf 'WAN_IP=%s\n' "$(ipv4 "$wan")"
fi
if [ -z "$gateway_ip" ]; then gateway_ip=$gateway; fi
printf 'GATEWAY_IP=%s\n' "$gateway_ip"
for candidate in "$lan" br-lan lan; do
  valid_iface "$candidate" || continue
  if [ -z "$lan_ip" ]; then lan_ip=$(ipv4 "$candidate"); fi
  if ! valid_iface "$lan" && [ -d "/sys/class/net/$candidate" ]; then lan=$candidate; fi
  if valid_iface "$lan" && [ -n "$lan_ip" ]; then break; fi
done
printf 'LAN_IP=%s\n' "${"$"}{lan_ip%%/*}"
iface=$wan
if ! valid_iface "$iface"; then iface=$lan; fi
if valid_iface "$iface"; then
  link=$iface
  first_up=
  # Some DSA ports have no device symlink. Keep the first live port as a fallback.
  for member in "/sys/class/net/$iface/brif/"*; do
    port=${"$"}{member##*/}
    valid_iface "$port" || continue
    [ "$(cat "/sys/class/net/$port/operstate" 2>/dev/null)" = up ] || continue
    if [ -d "/sys/class/net/$port/device" ]; then first_up=$port; break; fi
    if [ -z "$first_up" ]; then first_up=$port; fi
  done
  if [ -n "$first_up" ]; then link=$first_up; fi
  ${linkStats}
fi
`.trim();

export function parseRouterSnapshot(stdout: string): RouterSystemSnapshot {
  const fields = snapshotFields(stdout, true);
  function get(...names: string[]) {
    for (const name of names) {
      const value = fields.get(name);
      if (value) return value;
    }
  }
  function flag(value?: string) {
    if (/^(1|yes|true|on)$/i.test(value ?? "")) return true;
    if (/^(0|no|false|off)$/i.test(value ?? "")) return false;
  }
  function list(value?: string) {
    const items = value?.split(/[\s,]+/).filter(item => /^[a-zA-Z0-9_-]+$/.test(item));
    return items?.length ? [...new Set(items)] : undefined;
  }

  const distro = get("DISTRO");
  const family = get("OS_FAMILY")?.toLowerCase();
  const osFamily = family === "openwrt" || family === "immortalwrt" || /(?:open|immortal)wrt/i.test(distro ?? "")
    ? "openwrt" : family === "linux" ? "linux" : undefined;
  let side = flag(get("IS_SIDE_ROUTER", "SIDE_ROUTER"));
  if (osFamily === "openwrt" && side === undefined) {
    if (get("LAN_GATEWAY")) side = true;
    else if (fields.has("WAN_IFNAME")) side = !get("WAN_IFNAME", "WAN_DEVICE");
  }
  const snapshot: RouterSystemSnapshot = {
    ...commonTelemetry(fields),
    osFamily, distro, arch: get("ARCH"), kernel: get("KERNEL"),
    ramMb: integer(get("RAM_MB"), 1),
    swapMb: integer(get("SWAP_MB")),
    diskTotalMb: integer(get("DISK_TOTAL_MB")),
    diskUsedMb: integer(get("DISK_USED_MB")),
    diskAvailMb: integer(get("DISK_AVAIL_MB")),
    diskUsedPct: integer(get("DISK_USED_PCT"), 0, 100),
    overlayAvailMb: integer(get("OVERLAY_AVAIL_MB")),
    firewallBackend: choice(get("FIREWALL_BACKEND"), "fw4-nftables", "fw3-iptables", "nftables", "iptables", "none"),
    isSideRouter: side,
    congestionControl: get("CONGESTION_CONTROL", "TCP_CONGESTION_CONTROL"),
    availableCongestion: list(get("AVAILABLE_CONGESTION", "TCP_AVAILABLE_CONGESTION_CONTROL")),
    defaultQdisc: get("DEFAULT_QDISC"),
    availableQdiscs: list(get("AVAILABLE_QDISCS")),
    rpFilter: integer(get("RP_FILTER"), 0, 2),
    acceptRedirects: integer(get("ACCEPT_REDIRECTS"), 0, 1),
    conntrackMax: integer(get("CONNTRACK_MAX", "NF_CONNTRACK_MAX"), 1),
    conntrackCount: integer(get("CONNTRACK_COUNT", "NF_CONNTRACK_COUNT")),
    conntrackTcpEstablished: integer(get("CONNTRACK_TCP_ESTABLISHED", "CONNTRACK_TCP_TIMEOUT_ESTABLISHED",
      "NF_CONNTRACK_TCP_TIMEOUT_ESTABLISHED")),
    mtuFixEnabled: flag(get("MTU_FIX", "MTU_FIX_ENABLED")),
    flowOffloading: integer(get("FLOW_OFFLOADING")),
    packetSteering: flag(get("PACKET_STEERING")),
    lanIface: get("LAN_IFACE"),
    lanIp: address(get("LAN_IP")),
    wanIp: address(get("WAN_IP")),
    wanMtu: integer(get("WAN_MTU"), 68, 65535)
  };
  return Object.fromEntries(Object.entries(snapshot).filter(([, value]) => value !== undefined));
}

export async function inspectRouterViaSsh(
  conn: SshConnectionInput, { runner }: { runner?: SshProcessRunner } = {}
): Promise<RouterSystemSnapshot> {
  const result = await runSshCommand(conn, "sh -s", { stdin: ROUTER_INSPECT_SCRIPT + "\n", runner });
  if (!result.ok) throw new SshCommandError("SSH router inspection failed", result.errorCode ?? "unknown");
  return parseRouterSnapshot(result.stdout);
}
