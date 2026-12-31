import type { HostProbeReport, StackStats, TcpProbeSample } from "./types.js";

/** Nearest rank on the full sample, without interpolation or histogram bins. */
function percentile(sorted: number[], fraction: number): number {
  return sorted[Math.ceil(sorted.length * fraction) - 1]!;
}

export function computeStackStats(
  family: 4 | 6, samples: readonly TcpProbeSample[], address?: string
): StackStats {
  const times: number[] = [];
  let delta = 0;
  let total = 0;
  let received = 0;
  for (const { ok, rttMs } of samples) {
    if (!ok) continue;
    received++;
    // A successful, untimed connect still counts towards reachability.
    if (rttMs === undefined || !Number.isFinite(rttMs) || rttMs < 0) continue;
    const last = times.at(-1);
    if (last !== undefined) delta += Math.abs(rttMs - last);
    total += rttMs;
    times.push(rttMs);
  }
  const sent = samples.length;
  const stats: StackStats = {
    family, address, sent, received, samples: [...samples],
    lossRate: sent ? (sent - received) / sent : 0
  };
  if (!times.length) return stats;
  times.sort((a, b) => a - b);
  return {
    ...stats, minMs: times[0], maxMs: times.at(-1),
    p50Ms: percentile(times, 0.5), p95Ms: percentile(times, 0.95),
    meanMs: total / times.length, jitterMs: times.length === 1 ? 0 : delta / (times.length - 1)
  };
}

export function choosePreferredFamily(ipv4?: StackStats, ipv6?: StackStats): 4 | 6 | "none" {
  if (!ipv4?.received) return ipv6?.received ? 6 : "none";
  if (!ipv6?.received) return 4;
  // Favor reliable connects, then tail latency, then typical latency.
  for (const key of ["lossRate", "p95Ms", "p50Ms"] as const) {
    const a = ipv4[key] ?? Infinity;
    const b = ipv6[key] ?? Infinity;
    if (a !== b) return b < a ? 6 : 4;
  }
  return 4;
}

/** Decimal megabits/s × milliseconds × 1,000,000 / (1,000 × 8). */
export function computeBdpBytes(bandwidthMbps: number, rttMs: number): number {
  const bytes = bandwidthMbps * rttMs * 125;
  return bandwidthMbps > 0 && rttMs > 0 && Number.isFinite(bytes) ? bytes : 0;
}

export function linkMetrics(probe: HostProbeReport) {
  const { ipv4, ipv6, sshBanner, pmtu } = probe;
  const preferredFamily = choosePreferredFamily(ipv4, ipv6);
  const stack = preferredFamily === 4 ? ipv4 : preferredFamily === 6 ? ipv6 : undefined;
  const attempted = (ipv4?.sent ?? 0) + (ipv6?.sent ?? 0);
  const lossRate = stack?.lossRate ?? (attempted ? 1 : 0);
  const jitterMs = stack?.jitterMs;
  const effectiveRttMs = stack?.p50Ms ?? (sshBanner?.reachable ? sshBanner.tcpConnectMs : undefined);
  const effectiveMtu = pmtu?.status === "measured" && pmtu.mtu && pmtu.mtu > 0 ? pmtu.mtu : 1500;
  return {
    preferredFamily, effectiveRttMs, p95RttMs: stack?.p95Ms, jitterMs, lossRate, effectiveMtu,
    reachable: !!stack || sshBanner?.reachable === true,
    unstable: lossRate >= 0.05 || (jitterMs ?? 0) >= 25
  };
}
