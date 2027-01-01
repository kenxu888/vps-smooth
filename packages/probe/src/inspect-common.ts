import { isIP } from "node:net";

// Router snapshots also accept lowercase sysctl names and empty UCI values.
export function snapshotFields(stdout: string, router = false) {
  const fields = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const pair = line.trimStart().match(/^([A-Za-z0-9_]+)=(.*)$/);
    if (!pair) continue;
    const name = pair[1]!;
    const value = pair[2]!;
    // Legacy lists can use tabs as separators. Reject controls before trimming.
    const checked = /AVAILABLE_/i.test(name) ? value.replaceAll("\t", " ") : value;
    if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(checked)) continue;
    if (router) fields.set(name.toUpperCase(), value.trim());
    else if (value.trim()) fields.set(name, value.trim());
  }
  return fields;
}

export function integer(value?: string, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!value || !/^\d+$/.test(value)) return;
  const n = Number(value);
  if (n >= min && n <= max) return n;
}

export function address(value?: string, family: 4 | 6 = 4) {
  if (value && !value.includes("%") && isIP(value) === family) return value;
}

export function choice<const T extends string>(value: string | undefined, ...allowed: T[]) {
  const normalized = value?.toLowerCase();
  return allowed.find(item => item === normalized);
}

function loadAverage(value?: string) {
  if (!value || value.length > 96) return;
  const values = value.split(",").map(n => n.trim());
  if (values.length === 3 && values.every(n => /^\d+(?:\.\d+)?$/.test(n) && Number(n) <= Number.MAX_SAFE_INTEGER)) {
    return values.join(", ");
  }
}

export function commonTelemetry(fields: Map<string, string>) {
  const speed = integer(fields.get("LINK_SPEED_MBPS"), 1, 400000);
  const daemon = fields.get("SSH_DAEMON")?.toLowerCase();
  const cpuModel = fields.get("CPU_MODEL");
  return {
    hostname: fields.get("HOSTNAME")?.match(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,252}$/)?.[0],
    cpuModel: cpuModel && cpuModel.length <= 512 ? cpuModel : undefined,
    cpuCores: integer(fields.get("CPU_CORES"), 1),
    loadAvg: loadAverage(fields.get("LOAD_AVG")),
    uptimeSec: integer(fields.get("UPTIME_SEC")),
    ramUsedMb: integer(fields.get("RAM_USED_MB")),
    swapUsedMb: integer(fields.get("SWAP_USED_MB")),
    netIface: fields.get("NET_IFACE")?.match(/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,14}$/)?.[0],
    linkSpeedMbps: speed && (speed < 65535 || [100000, 200000, 400000].includes(speed)) ? speed : undefined,
    linkDuplex: choice(fields.get("LINK_DUPLEX"), "full", "half"),
    linkState: choice(fields.get("LINK_STATE"), "up", "down"),
    nicDriver: fields.get("NIC_DRIVER")?.match(/^[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,127}$/)?.[0],
    gatewayIp: address(fields.get("GATEWAY_IP")),
    sshDaemon: daemon === "sshd" ? "openssh" as const : choice(daemon, "openssh", "dropbear", "unknown")
  };
}
