import type { HostProbeReport } from "@vps-smooth/core";
import { sanitizePort } from "@vps-smooth/generator";

type Fields = Record<string, unknown>;
type Check = (value: unknown) => boolean;

function record(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const string = (v: unknown) => typeof v === "string";
const bool = (v: unknown) => typeof v === "boolean";
const number = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const integer = (v: unknown) => number(v) && Number.isSafeInteger(v);
function port(value: unknown) {
  if (typeof value !== "number") return false;
  try {
    return sanitizePort(value) === value;
  } catch {
    return false;
  }
}
const known = (...values: unknown[]) => (v: unknown) => values.includes(v);

function optional(object: Fields, checks: Record<string, Check>): boolean {
  return Object.entries(checks).every(([key, check]) => object[key] === undefined || check(object[key]));
}

function sample(v: unknown) {
  return record(v) && integer(v.seq) && bool(v.ok) && optional(v, {
    rttMs: number, detail: string, error: known("timeout", "refused", "unreachable", "reset", "dns", "other")
  });
}

function stack(v: unknown, family: 4 | 6) {
  return record(v) && v.family === family && integer(v.sent) && integer(v.received) &&
    Number(v.received) <= Number(v.sent) && number(v.lossRate) && Number(v.lossRate) <= 1 &&
    Array.isArray(v.samples) && v.samples.every(sample) && optional(v, {
      address: string, minMs: number, p50Ms: number, p95Ms: number, maxMs: number, meanMs: number, jitterMs: number
    });
}

export function isHostProbeReport(v: unknown): v is HostProbeReport {
  return record(v) && typeof v.host === "string" && !!v.host.trim() && port(v.port) &&
    string(v.version) && string(v.timestamp) && known(4, 6, "none")(v.preferredFamily) && optional(v, {
      label: string,
      ipv4: value => stack(value, 4),
      ipv6: value => stack(value, 6),
      sshBanner: b => record(b) && bool(b.reachable) && optional(b, {
        banner: string, tcpConnectMs: number, bannerMs: number, totalMs: number,
        protocolVersion: string, software: string, error: string
      }),
      pmtu: p => record(p) && known("measured", "icmp-blocked", "skipped", "error")(p.status) &&
        known("none", "pppoe", "tunnel", "severe")(p.bottleneckRisk) &&
        optional(p, { mtu: number, mss: number, detail: string }),
      remote: r => record(r) && optional(r, {
        arch: string, kernel: string, kernelMajor: number, kernelMinor: number, ramMb: number, swapMb: number,
        diskTotalGb: number, diskUsedPct: number, congestionControl: string, defaultQdisc: string,
        availableCongestion: a => Array.isArray(a) && a.every(string),
        mtuProbing: number, hasIptablesReject: bool, sshPort: port, passwordAuthEnabled: bool,
        rootLoginPolicy: string, journalUsedMb: number, isOci: bool
      })
    });
}
