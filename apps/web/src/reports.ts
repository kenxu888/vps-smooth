import type { ClientOs, HostProbeReport, Locale, RemoteSystemSnapshot, RouterSystemSnapshot, StackStats } from "@vps-smooth/core";
import { sanitizeHost, sanitizePort } from "@vps-smooth/generator";

type Data = Record<string, unknown>;
function record(input: unknown): Data {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("Invalid object");
  return input as Data;
}

function number(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw Error("Invalid number");
  return value;
}

function string(value: unknown) {
  if (typeof value !== "string") throw Error("Invalid text");
  return value;
}

function boolean(value: unknown) {
  if (typeof value !== "boolean") throw Error("Invalid boolean");
  return value;
}

function choice<T extends string | number>(value: unknown, ...values: T[]): T {
  const result = values.find(item => item === value);
  if (result === undefined) throw Error("Invalid option");
  return result;
}

// Only carry report fields into the UI and exported plans, even for wrapped CLI files.
function pick<K extends string, V>(source: Data, read: (v: unknown) => V, ...keys: K[]) {
  const result: Partial<Record<K, V>> = {};
  for (const k of keys) if (source[k] !== undefined) result[k] = read(source[k]);
  return result;
}

function deviceSnapshot(data: Data) {
  return {
    ...pick(data, string, "distro", "hostname", "arch", "kernel", "cpuModel", "loadAvg", "netIface",
      "nicDriver", "gatewayIp", "congestionControl", "defaultQdisc"),
    ...pick(data, number, "cpuCores", "uptimeSec", "ramMb", "ramUsedMb", "swapMb", "swapUsedMb",
      "diskUsedPct", "linkSpeedMbps"),
    ...pick(data, v => choice(v, "full", "half", "unknown"), "linkDuplex"),
    ...pick(data, v => choice(v, "up", "down", "unknown"), "linkState"),
    ...pick(data, v => choice(v, "openssh", "dropbear", "unknown"), "sshDaemon")
  };
}

export function snapshot(input: unknown): RemoteSystemSnapshot {
  const data = record(input);
  const available = data.availableCongestion;
  if (available !== undefined && !Array.isArray(available)) throw Error("Invalid algorithms");
  return {
    ...deviceSnapshot(data),
    ...pick(data, string, "rootLoginPolicy", "ipv4Addr", "ipv6Addr"),
    ...pick(data, number, "kernelMajor", "kernelMinor", "diskTotalGb", "diskUsedGb", "diskAvailGb",
      "netMtu", "mtuProbing", "sshPort", "journalUsedMb"),
    ...pick(data, v => choice(v, "nftables", "iptables", "ufw", "firewalld", "none"), "firewallBackend"),
    ...pick(data, boolean, "hasIptablesReject", "passwordAuthEnabled", "isOci"),
    ...(available && { availableCongestion: available.map(string) })
  };
}

export function routerSnapshot(input: unknown): RouterSystemSnapshot {
  const data = record(input);
  const list = (v: unknown) => {
    if (!Array.isArray(v)) throw Error("Invalid capabilities");
    return v.map(string);
  };
  return {
    osFamily: data.osFamily === undefined ? undefined : choice(data.osFamily, "openwrt", "linux"),
    ...deviceSnapshot(data),
    ...pick(data, string, "lanIface", "lanIp", "wanIp"),
    ...pick(data, number, "rpFilter", "acceptRedirects", "conntrackMax", "conntrackCount",
      "conntrackTcpEstablished", "flowOffloading", "wanMtu", "diskTotalMb", "diskUsedMb",
      "diskAvailMb", "overlayAvailMb"),
    ...pick(data, v => choice(v, "fw4-nftables", "fw3-iptables", "nftables", "iptables", "none"), "firewallBackend"),
    ...pick(data, boolean, "isSideRouter", "mtuFixEnabled", "packetSteering"),
    ...pick(data, list, "availableCongestion", "availableQdiscs")
  };
}

function stack(input: unknown, family: 4 | 6): StackStats | undefined {
  if (input === undefined) return;
  const data = record(input);
  const sent = number(data.sent), received = number(data.received), lossRate = number(data.lossRate);
  if (data.family !== family || !Number.isInteger(sent) || !Number.isInteger(received) ||
      received > sent || lossRate > 1 || !Array.isArray(data.samples)) throw Error("Invalid statistics");
  return {
    family, sent, received, lossRate, ...pick(data, string, "address"),
    ...pick(data, number, "minMs", "p50Ms", "p95Ms", "maxMs", "meanMs", "jitterMs"),
    samples: data.samples.map(input => {
      const sample = record(input);
      return {
        seq: number(sample.seq), ok: boolean(sample.ok), ...pick(sample, number, "rttMs"),
        ...pick(sample, string, "detail"),
        error: sample.error === undefined ? undefined :
          choice(sample.error, "timeout", "refused", "unreachable", "reset", "dns", "other")
      };
    })
  };
}

function report(input: unknown): HostProbeReport {
  const wrapper = record(input);
  const data = record(wrapper.report ?? wrapper.probe ?? wrapper);
  const result: HostProbeReport = {
    version: string(data.version), timestamp: string(data.timestamp),
    host: sanitizeHost(string(data.host)), port: sanitizePort(number(data.port)),
    ...pick(data, string, "label"),
    preferredFamily: choice<HostProbeReport["preferredFamily"]>(data.preferredFamily, 4, 6, "none"),
    ipv4: stack(data.ipv4, 4), ipv6: stack(data.ipv6, 6)
  };
  if (data.sshBanner !== undefined) {
    const banner = record(data.sshBanner);
    result.sshBanner = {
      reachable: boolean(banner.reachable),
      ...pick(banner, number, "tcpConnectMs", "bannerMs", "totalMs"),
      ...pick(banner, string, "software", "banner", "protocolVersion", "error")
    };
  }
  if (data.pmtu !== undefined) {
    const path = record(data.pmtu);
    result.pmtu = {
      status: choice(path.status, "measured", "skipped", "error", "icmp-blocked"),
      bottleneckRisk: choice(path.bottleneckRisk, "none", "tunnel", "pppoe", "severe"),
      ...pick(path, number, "mtu", "mss"), ...pick(path, string, "detail")
    };
  }
  if (data.remote !== undefined) result.remote = snapshot(data.remote);
  return result;
}

export function readReports(input: unknown): HostProbeReport[] {
  const items = Array.isArray(input) ? input : record(input).reports ?? [input];
  if (!Array.isArray(items) || !items.length) throw Error("No reports");
  return items.map(report);
}

export interface Bootstrap {
  mode: "local";
  apiBase: string;
  defaultOs: ClientOs;
  defaultLocale?: Locale;
  preloadedReports?: HostProbeReport[];
}

export function parseBootstrap(text?: string | null): Bootstrap | undefined {
  if (!text) return;
  try {
    const data = record(JSON.parse(text));
    if (data.mode !== "local") return;
    const apiBase = string(data.apiBase ?? "");
    if (apiBase && (!/^\/[\w/-]*$/.test(apiBase) || apiBase.includes("//"))) return;
    return {
      mode: "local", apiBase: apiBase.replace(/\/$/, ""),
      defaultLocale: data.defaultLocale === undefined ? undefined : choice(data.defaultLocale, "zh", "en"),
      defaultOs: choice(data.defaultOs ?? "linux", "windows", "macos", "linux"),
      preloadedReports: data.preloadedReports === undefined ||
        (Array.isArray(data.preloadedReports) && !data.preloadedReports.length)
        ? [] : readReports(data.preloadedReports)
    };
  } catch {
    return;
  }
}
