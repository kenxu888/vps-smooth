import type { RemoteSystemSnapshot } from "@vps-smooth/core";
import type { CommandRunner } from "./command.js";
import { address, choice, commonTelemetry, integer, snapshotFields } from "./inspect-common.js";
import { defaultRoute, firewallFallback, linkStats, systemStats } from "./inspect-shell.js";
import { runSshCommand, SshCommandError, type SshConnectionInput, type SshProcessRunner } from "./ssh-auth.js";

/** Static POSIX sh. Only emit selected fields, never entire configs or command diagnostics. */
export const REMOTE_INSPECT_SCRIPT = [
  `printf 'ARCH=%s\\nKERNEL=%s\\n' "$(uname -m)" "$(uname -r)"`,
  systemStats,
  String.raw`awk '/^NAME=/ {fallback=$0} /^PRETTY_NAME=/ {name=$0}
    END {if (!name) name=fallback; sub(/^[^=]*=/,"",name); gsub(/["\047]/,"",name); print "DISTRO=" name}'
    /etc/os-release 2>/dev/null`,
  String.raw`printf 'HOSTNAME=%s\n' "$(hostname 2>/dev/null || cat /proc/sys/kernel/hostname 2>/dev/null)"`,
  `model=$(cpu_from_proc)`,
  `if [ -z "$model" ]; then model=$(board_model /proc/device-tree/model); fi`,
  String.raw`printf 'CPU_MODEL=%s\n' "$model"`,
  `if sizes=$(swapon --show=SIZE --bytes --noheadings 2>/dev/null) && ` +
    `printf '%s\\n' "$sizes" | awk 'NF {if ($1 !~ /^[0-9]+$/) {bad=1; exit 1} n+=$1; ok=1} END {if (bad || !ok) exit 1; printf "SWAP_MB=%.0f\\n",n/1048576}'; then :; ` +
    `else awk '/^SwapTotal:/ {printf "SWAP_MB=%.0f\\n",$2/1024}' /proc/meminfo; fi`,
  String.raw`df -Pk / | awk 'NR==2 {
    printf "DISK_TOTAL_GB=%.0f\nDISK_USED_PCT=%d\n",$2/1048576,$5;
    printf "DISK_USED_GB=%.1f\nDISK_AVAIL_GB=%.1f\n",$3/1048576,$4/1048576
  }'`,
  defaultRoute,
  String.raw`if valid_iface "$iface"; then
    link=$iface;
    ${linkStats};
    printf 'NET_MTU=%s\n' "$(cat "/sys/class/net/$iface/mtu" 2>/dev/null)";
    printf 'IPV4_ADDR=%s\n' "$(ipv4 "$iface")";
    ip -6 addr show dev "$iface" scope global 2>/dev/null |
      awk '$1=="inet6" {split($2,a,"/"); print "IPV6_ADDR=" a[1]; exit}';
    printf 'GATEWAY_IP=%s\n' "$gateway_ip";
  fi`,
  `if command -v ufw >/dev/null 2>&1; then firewall=ufw;
  elif command -v firewall-cmd >/dev/null 2>&1 || command -v firewalld >/dev/null 2>&1; then firewall=firewalld;
  ${firewallFallback}`,
  `echo "CONGESTION_CONTROL=$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null)"`,
  `echo "AVAILABLE_CONGESTION=$(sysctl -n net.ipv4.tcp_available_congestion_control 2>/dev/null)"`,
  `echo "DEFAULT_QDISC=$(sysctl -n net.core.default_qdisc 2>/dev/null)"`,
  `echo "MTU_PROBING=$(sysctl -n net.ipv4.tcp_mtu_probing 2>/dev/null)"`,
  `{ iptables -S INPUT 2>/dev/null || cat /etc/iptables/rules.v4 2>/dev/null; } | ` +
    `awk '($1=="-A" || $1=="-P") && $2=="INPUT" {seen=1; if (/ -j REJECT( |$)/) reject=1} ` +
    `END {if (seen) print "HAS_IPTABLES_REJECT=" (reject+0)}'`,
  `{ sshd -T 2>/dev/null || cat /etc/ssh/sshd_config 2>/dev/null; } | ` +
    `awk '{k=tolower($1); v=tolower($2)} k=="match" {exit} k=="port" && !p++ {print "SSH_PORT=" v} ` +
    `k=="passwordauthentication" && !a++ {print "PASSWORD_AUTH_ENABLED=" v} ` +
    `k=="permitrootlogin" && !r++ {print "ROOT_LOGIN_POLICY=" v}'`,
  `LC_ALL=C journalctl --disk-usage 2>/dev/null | awk '{for(i=1;i<=NF;i++) ` +
    `if ($i ~ /^[0-9.]+[BKMGT]$/) {u=substr($i,length($i)); ` +
    `printf "JOURNAL_USED_MB=%.0f\\n",$i*1024^(index("BKMGT",u)-3); exit}}'`,
  `if grep -Eqi 'oracle ?cloud|^oci' /sys/class/dmi/id/chassis_asset_tag 2>/dev/null || ` +
    `command -v oracle-cloud-agent >/dev/null 2>&1 || [ -d /etc/oracle-cloud-agent ]; ` +
    `then echo IS_OCI=1; elif [ -r /sys/class/dmi/id/chassis_asset_tag ]; then echo IS_OCI=0; fi`
].join("; ").replace(/\s*\n\s*/g, " ");

function numeric(value?: string, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return;
  const n = Number(value);
  if (n >= min && n <= max) return n;
}

function flag(value?: string) {
  if (/^(1|yes|true)$/i.test(value ?? "")) return true;
  if (/^(0|no|false)$/i.test(value ?? "")) return false;
}

export function parseRemoteSnapshot(stdout: string): RemoteSystemSnapshot {
  const fields = snapshotFields(stdout);
  const distro = fields.get("DISTRO");
  const kernel = fields.get("KERNEL");
  const version = kernel?.match(/^(\d+)\.(\d+)\b/);
  const sshPort = numeric(fields.get("SSH_PORT"), 1, 65535);
  const snapshot: RemoteSystemSnapshot = {
    ...commonTelemetry(fields),
    distro: distro && distro.length <= 256 ? distro : undefined,
    arch: fields.get("ARCH"),
    kernel,
    kernelMajor: numeric(version?.[1]),
    kernelMinor: numeric(version?.[2]),
    ramMb: numeric(fields.get("RAM_MB")),
    swapMb: numeric(fields.get("SWAP_MB")),
    diskTotalGb: numeric(fields.get("DISK_TOTAL_GB")),
    diskUsedGb: numeric(fields.get("DISK_USED_GB")),
    diskAvailGb: numeric(fields.get("DISK_AVAIL_GB")),
    diskUsedPct: numeric(fields.get("DISK_USED_PCT"), 0, 100),
    netMtu: integer(fields.get("NET_MTU"), 68, 65535),
    ipv4Addr: address(fields.get("IPV4_ADDR")),
    ipv6Addr: address(fields.get("IPV6_ADDR"), 6),
    firewallBackend: choice(fields.get("FIREWALL_BACKEND"), "ufw", "firewalld", "nftables", "iptables", "none"),
    congestionControl: fields.get("CONGESTION_CONTROL"),
    availableCongestion: fields.get("AVAILABLE_CONGESTION")?.split(/\s+/),
    defaultQdisc: fields.get("DEFAULT_QDISC"),
    mtuProbing: numeric(fields.get("MTU_PROBING"), 0, 2),
    hasIptablesReject: flag(fields.get("HAS_IPTABLES_REJECT")),
    sshPort: Number.isInteger(sshPort) ? sshPort : undefined,
    passwordAuthEnabled: flag(fields.get("PASSWORD_AUTH_ENABLED")),
    rootLoginPolicy: fields.get("ROOT_LOGIN_POLICY")?.toLowerCase(),
    journalUsedMb: numeric(fields.get("JOURNAL_USED_MB")),
    isOci: flag(fields.get("IS_OCI"))
  };
  return Object.fromEntries(Object.entries(snapshot).filter(([, value]) => value !== undefined));
}

export interface RemoteInspectOptions extends SshConnectionInput {
  runner?: SshProcessRunner;
  runCommand?: CommandRunner;
}

export async function inspectRemoteViaSsh({
  runCommand, runner = runCommand, ...conn
}: RemoteInspectOptions): Promise<RemoteSystemSnapshot> {
  if (runCommand && runner === runCommand && (conn.authMode ?? "agent") === "agent") {
    // Keep the original runCommand contract, including BatchMode first.
    runner = (file, args, { timeout, shell }) => {
      const batch = args.indexOf("BatchMode=yes");
      args.unshift(...args.splice(batch - 1, 2));
      return runCommand(file, args, { timeout, shell });
    };
  }
  let result;
  try {
    result = await runSshCommand(conn, REMOTE_INSPECT_SCRIPT, { runner });
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError || error instanceof SshCommandError) throw error;
    throw new Error("Unable to complete SSH inspection");
  }
  if (!result.ok) throw new SshCommandError("SSH inspection failed", result.errorCode ?? "unknown");
  return parseRemoteSnapshot(result.stdout);
}
