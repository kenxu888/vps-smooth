import { computeStackStats, type StackStats, type TcpProbeSample } from "@vps-smooth/core";
import { measureConnection } from "./socket.js";
import {
  validateAddress, validateCount, validateIntervalMs, validatePort, validateTimeoutMs
} from "./validate.js";

export interface TcpProbeOptions {
  count?: number;
  intervalMs?: number;
  timeoutMs?: number;
}

export function tcpSettings({ count = 5, intervalMs = 80, timeoutMs = 3000 }: TcpProbeOptions) {
  return {
    count: validateCount(count),
    intervalMs: validateIntervalMs(intervalMs),
    timeoutMs: validateTimeoutMs(timeoutMs)
  };
}

export async function probeTcpStack(
  address: string, port: number, family: 4 | 6, options: TcpProbeOptions = {}
): Promise<StackStats> {
  const ip = validateAddress(address, family);
  validatePort(port);
  const { count, intervalMs, timeoutMs } = tcpSettings(options);
  const samples: TcpProbeSample[] = [];
  for (let seq = 1; seq <= count; seq++) {
    if (seq > 1 && intervalMs) await new Promise(resolve => setTimeout(resolve, intervalMs));
    const sample = await measureConnection<TcpProbeSample>(
      ip, port, family, timeoutMs,
      ({ tcpConnectMs, finish }) => finish({ seq, ok: true, rttMs: tcpConnectMs }),
      error => ({ seq, ok: false, error })
    );
    samples.push(sample);
  }
  return computeStackStats(family, samples, ip);
}
