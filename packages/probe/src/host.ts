import { promises as dns, type LookupAddress } from "node:dns";
import { isIP } from "node:net";
import { choosePreferredFamily, computeStackStats, type HostProbeReport } from "@vps-smooth/core";
import { probePmtu, type PmtuProbeOptions } from "./pmtu.js";
import { probeSshBanner } from "./ssh-banner.js";
import { probeTcpStack, tcpSettings, type TcpProbeOptions } from "./tcp.js";
import { validateHost, validatePort, validateTimeoutMs } from "./validate.js";
import { PROBE_VERSION } from "./version.js";

export type DnsLookup = (
  host: string, options: { all: true; verbatim: true }
) => Promise<readonly LookupAddress[]>;

export interface ProbeHostOptions extends TcpProbeOptions {
  host: string;
  port?: number;
  label?: string;
  family?: 4 | 6 | "both";
  lookup?: DnsLookup;
  skipBanner?: boolean;
  includePmtu?: boolean;
  pmtuOptions?: PmtuProbeOptions;
}

export interface ProbeManyOptions {
  concurrency?: number;
}

function prepareTarget(target: ProbeHostOptions) {
  const { port = 22, family = "both" } = target;
  const host = validateHost(target.host);
  validatePort(port);
  if (family !== "both" && family !== 4 && family !== 6) {
    throw new TypeError("Expected family 4, 6 or both");
  }
  if (target.includePmtu === true && target.pmtuOptions?.timeoutMs !== undefined) {
    validateTimeoutMs(target.pmtuOptions.timeoutMs);
  }
  return { ...target, host, port, family, settings: tcpSettings(target) };
}

export async function probeHost(target: ProbeHostOptions): Promise<HostProbeReport> {
  return probePrepared(prepareTarget(target));
}

async function probePrepared(target: ReturnType<typeof prepareTarget>): Promise<HostProbeReport> {
  const { host, port, family, settings } = target;
  const lookup: DnsLookup = target.lookup ?? dns.lookup;
  const report: HostProbeReport = {
    version: PROBE_VERSION, timestamp: new Date().toISOString(), host, port, preferredFamily: "none"
  };
  if (target.label !== undefined) report.label = target.label;

  const literal = isIP(host);
  let addresses: readonly LookupAddress[];
  if (literal) {
    addresses = [{ address: host, family: literal }];
  } else {
    try {
      addresses = await lookup(host, { all: true, verbatim: true });
    } catch {
      addresses = [];
    }
  }

  async function probeFamily(version: 4 | 6) {
    if (family !== "both" && family !== version) return;
    if (!addresses.length) {
      return computeStackStats(version, [{ seq: 1, ok: false, error: "dns" }]);
    }
    const entry = addresses.find(item => item.family === version);
    if (!entry) return;
    return probeTcpStack(entry.address, port, version, settings);
  }

  const [ipv4, ipv6] = await Promise.all([probeFamily(4), probeFamily(6)]);
  if (ipv4) report.ipv4 = ipv4;
  if (ipv6) report.ipv6 = ipv6;
  const preferred = choosePreferredFamily(ipv4, ipv6);
  report.preferredFamily = preferred;
  if (preferred === "none") return report;
  const address = (preferred === 4 ? ipv4 : ipv6)?.address;
  if (!address) return report;
  if (!target.skipBanner) {
    report.sshBanner = await probeSshBanner(address, port, preferred, settings);
  }
  if (target.includePmtu === true) {
    report.pmtu = await probePmtu(address, preferred, target.pmtuOptions);
  }
  return report;
}

export async function probeMany(
  targets: readonly ProbeHostOptions[], { concurrency = 4 }: ProbeManyOptions = {}
): Promise<HostProbeReport[]> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new RangeError("concurrency must be a positive integer");
  }
  // Validate the entire batch before starting any network activity.
  const prepared = targets.map(prepareTarget);
  const reports: HostProbeReport[] = [];
  let next = 0;
  async function worker() {
    while (next < prepared.length) {
      const index = next++;
      reports[index] = await probePrepared(prepared[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  return reports;
}
