import type { RemoteSystemSnapshot } from "@vps-smooth/core";
import { runCommand as defaultRunner, type CommandRunner } from "./command.js";
import { validateHost, validatePort, validateTimeoutMs } from "./validate.js";

/** Static POSIX sh. Only emit selected fields, never entire configs or command diagnostics. */
export const REMOTE_INSPECT_SCRIPT = [
  `printf 'ARCH=%s\\nKERNEL=%s\\n' "$(uname -m)" "$(uname -r)"`,
  `awk '/^MemTotal:/ {printf "RAM_MB=%.0f\\n",$2/1024}' /proc/meminfo`,
  `if sizes=$(swapon --show --bytes --noheadings --output SIZE 2>/dev/null); then ` +
    `printf '%s\\n' "$sizes" | awk '{n+=$1} END {printf "SWAP_MB=%.0f\\n",n/1048576}'; ` +
    `else awk '/^SwapTotal:/ {printf "SWAP_MB=%.0f\\n",$2/1024}' /proc/meminfo; fi`,
  `df -Pk / | awk 'NR==2 {printf "DISK_TOTAL_GB=%.0f\\nDISK_USED_PCT=%d\\n",$2/1048576,$5}'`,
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
].join("; ");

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
  const fields = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const pair = line.trim().match(/^([A-Z_]+)=(.+)$/);
    if (pair && pair[2]!.trim()) fields.set(pair[1]!, pair[2]!.trim());
  }
  const kernel = fields.get("KERNEL");
  const version = kernel?.match(/^(\d+)\.(\d+)\b/);
  const sshPort = numeric(fields.get("SSH_PORT"), 1, 65535);
  const snapshot: RemoteSystemSnapshot = {
    arch: fields.get("ARCH"),
    kernel,
    kernelMajor: numeric(version?.[1]),
    kernelMinor: numeric(version?.[2]),
    ramMb: numeric(fields.get("RAM_MB")),
    swapMb: numeric(fields.get("SWAP_MB")),
    diskTotalGb: numeric(fields.get("DISK_TOTAL_GB")),
    diskUsedPct: numeric(fields.get("DISK_USED_PCT"), 0, 100),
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

export interface RemoteInspectOptions {
  host: string;
  user?: string;
  port?: number;
  timeoutMs?: number;
  runCommand?: CommandRunner;
}

export async function inspectRemoteViaSsh({
  host, user, port = 22, timeoutMs = 10000, runCommand = defaultRunner
}: RemoteInspectOptions): Promise<RemoteSystemSnapshot> {
  const address = validateHost(host);
  validatePort(port);
  validateTimeoutMs(timeoutMs);
  if (user !== undefined && (typeof user !== "string" || !/^[a-z_][a-z0-9_.-]{0,31}$/i.test(user))) {
    throw new TypeError("Invalid SSH user");
  }
  const target = user === undefined ? address : `${user}@${address}`;
  const args = [
    "-o", "BatchMode=yes", "-o", `ConnectTimeout=${Math.ceil(timeoutMs / 1000)}`,
    "-o", "StrictHostKeyChecking=accept-new", "-p", String(port), "--", target, REMOTE_INSPECT_SCRIPT
  ];
  let result;
  try {
    result = await runCommand("ssh", args, { timeout: timeoutMs, shell: false });
  } catch {
    throw new Error("Unable to complete SSH inspection");
  }
  if (result.code) throw new Error("SSH inspection failed");
  return parseRemoteSnapshot(result.stdout);
}
