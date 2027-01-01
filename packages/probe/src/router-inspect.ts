import type { RouterSystemSnapshot } from "@vps-smooth/core";
import { runSshCommand, type SshConnectionInput, type SshProcessRunner } from "./ssh-auth.js";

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
awk '/^MemTotal:/ {printf "RAM_MB=%.0f\n",$2/1024}' /proc/meminfo
cores=$(nproc 2>/dev/null || awk '/^processor[ \t]*:/ {n++} END {print n}' /proc/cpuinfo)
printf 'CPU_CORES=%s\n' "$cores"
if pidof dropbear >/dev/null 2>&1; then daemon=dropbear
elif pidof sshd >/dev/null 2>&1; then daemon=openssh
elif command -v dropbear >/dev/null 2>&1; then daemon=dropbear
elif command -v sshd >/dev/null 2>&1; then daemon=openssh
else daemon=unknown
fi
echo "SSH_DAEMON=$daemon"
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
if command -v uci >/dev/null 2>&1; then
  echo "MTU_FIX=$(uci -q get 'firewall.@defaults[0].mtu_fix')"
  echo "FLOW_OFFLOADING=$(uci -q get 'firewall.@defaults[0].flow_offloading')"
  echo "PACKET_STEERING=$(uci -q get network.globals.packet_steering)"
  echo "LAN_IFACE=$(uci -q get network.lan.device || uci -q get network.lan.ifname)"
  gateway=$(uci -q get network.lan.gateway)
  wan=$(uci -q get network.wan.device || uci -q get network.wan.ifname)
  if [ -n "$gateway" ] || { [ -z "$wan" ] && ! uci -q get network.wan >/dev/null; }; then
    echo IS_SIDE_ROUTER=1
  else
    echo IS_SIDE_ROUTER=0
  fi
fi
route=$(awk '$2=="00000000" {print $1; exit}' /proc/net/route 2>/dev/null)
if [ -n "$route" ]; then wan=$route; fi
case "$wan" in
  ''|.|..|*[!a-zA-Z0-9_.:-]*) ;;
  *) echo "WAN_MTU=$(cat "/sys/class/net/$wan/mtu" 2>/dev/null)" ;;
esac
`.trim();

export function parseRouterSnapshot(stdout: string): RouterSystemSnapshot {
  const fields = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const pair = line.trim().match(/^([A-Za-z0-9_]+)=(.*)$/);
    if (pair) fields.set(pair[1]!.toUpperCase(), pair[2]!.trim());
  }
  function get(...names: string[]) {
    for (const name of names) {
      const value = fields.get(name);
      if (value) return value;
    }
  }
  function integer(value?: string, min = 0, max = Number.MAX_SAFE_INTEGER) {
    if (!value || !/^\d+$/.test(value)) return;
    const n = Number(value);
    if (n >= min && n <= max) return n;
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
  const daemon = get("SSH_DAEMON")?.toLowerCase();
  let side = flag(get("IS_SIDE_ROUTER", "SIDE_ROUTER"));
  if (osFamily === "openwrt" && side === undefined) {
    if (get("LAN_GATEWAY")) side = true;
    else if (fields.has("WAN_IFNAME")) side = !get("WAN_IFNAME", "WAN_DEVICE");
  }
  const snapshot: RouterSystemSnapshot = {
    osFamily, distro, arch: get("ARCH"), kernel: get("KERNEL"),
    ramMb: integer(get("RAM_MB"), 1),
    cpuCores: integer(get("CPU_CORES"), 1),
    sshDaemon: daemon === "sshd" ? "openssh" :
      daemon === "dropbear" || daemon === "openssh" || daemon === "unknown" ? daemon : undefined,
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
    wanMtu: integer(get("WAN_MTU"), 68, 65535)
  };
  return Object.fromEntries(Object.entries(snapshot).filter(([, value]) => value !== undefined));
}

export async function inspectRouterViaSsh(
  conn: SshConnectionInput, { runner }: { runner?: SshProcessRunner } = {}
): Promise<RouterSystemSnapshot> {
  const result = await runSshCommand(conn, ROUTER_INSPECT_SCRIPT, { runner });
  if (!result.ok) throw new Error("SSH router inspection failed");
  return parseRouterSnapshot(result.stdout);
}
