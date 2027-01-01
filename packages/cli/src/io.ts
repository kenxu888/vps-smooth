import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HostProbeReport, OptimizationPlan, StackStats } from "@vps-smooth/core";
import { generateOptimizationBundle, type BundleOptions } from "@vps-smooth/generator";
import { validateHost, validatePort } from "@vps-smooth/probe";

export async function writeUtf8(path: string, content: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content.replace(/\r\n?/g, "\n"), { mode });
}

export async function writeBundle(dir: string, plan: OptimizationPlan, options: BundleOptions): Promise<string[]> {
  // The generator validates the complete bundle before any files are written.
  const bundle = generateOptimizationBundle(plan, options);
  if (!bundle.safety.passed) {
    throw new Error("Bundle validation failed. " + [...bundle.safety.errors, ...bundle.safety.warnings].join(", "));
  }
  const files = {
    ssh_config: bundle.sshConfig, "99-vps-smooth.conf": bundle.sysctlConf,
    "apply.sh": bundle.applyScript, "rollback.sh": bundle.rollbackScript, "audit-plan.md": bundle.auditPlanMarkdown
  };
  for (const [name, content] of Object.entries(files)) {
    await writeUtf8(join(dir, name), content, name.endsWith(".sh") ? 0o700 : 0o600);
  }
  return Object.keys(files);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Keep unexpected credential fields out of reports, including nested snapshots.
export function publicJson(value: unknown, indent?: number, secrets: readonly string[] = []): string {
  return JSON.stringify(value, (key, item: unknown) => {
    if (key.toLowerCase() === "password") return undefined;
    if (typeof item !== "string" || !secrets.length) return item;
    return secrets.reduce((text, secret) => text.replaceAll(secret, "[REDACTED]"), item);
  }, indent);
}

// Never carry unrelated fields from an imported file into the workbench or generated output.
function fields(value: unknown, strings: string[], numbers: string[], booleans: string[] = []) {
  if (!isRecord(value)) throw new Error("Invalid report section");
  const result: Record<string, unknown> = {};
  for (const [type, keys] of [["string", strings], ["number", numbers], ["boolean", booleans]] as const) {
    for (const key of keys) {
      const item = value[key];
      if (item === undefined) continue;
      if (typeof item !== type || (type === "number" && !Number.isFinite(item))) {
        throw new Error("Invalid report field " + key);
      }
      result[key] = item;
    }
  }
  return result;
}

function stack(value: unknown, family: 4 | 6): StackStats {
  if (!isRecord(value) || value.family !== family || !Array.isArray(value.samples)) {
    throw new Error("Invalid stack statistics");
  }
  const { sent, received, lossRate } = value;
  if (typeof sent !== "number" || !Number.isInteger(sent) || sent < 0 ||
      typeof received !== "number" || !Number.isInteger(received) || received < 0 || received > sent ||
      typeof lossRate !== "number" || !(lossRate >= 0 && lossRate <= 1)) {
    throw new Error("Invalid stack counters");
  }
  const timings = fields(value, ["address"], ["p50Ms", "p95Ms", "minMs", "maxMs", "meanMs", "jitterMs"]);
  const samples = value.samples.map(sample => {
    const data = fields(sample, ["error", "detail"], ["seq", "rttMs"], ["ok"]);
    if (typeof data.seq !== "number" || typeof data.ok !== "boolean") throw new Error("Invalid TCP sample");
    return { ...data, seq: data.seq, ok: data.ok };
  });
  return { ...timings, family, sent, received, lossRate, samples };
}

function asReport(value: unknown): HostProbeReport {
  // Accept a plain report, an API envelope or a previously saved optimization plan.
  if (isRecord(value)) value = value.report ?? value.probe ?? value;
  if (!isRecord(value) || typeof value.version !== "string" || typeof value.timestamp !== "string" ||
      typeof value.host !== "string" || typeof value.port !== "number" ||
      (value.label !== undefined && typeof value.label !== "string") ||
      (value.preferredFamily !== 4 && value.preferredFamily !== 6 && value.preferredFamily !== "none")) {
    throw new Error("Expected a HostProbeReport");
  }
  const report: HostProbeReport = {
    version: value.version, timestamp: value.timestamp, host: validateHost(value.host), port: validatePort(value.port),
    label: value.label, preferredFamily: value.preferredFamily
  };
  if (value.ipv4 !== undefined) report.ipv4 = stack(value.ipv4, 4);
  if (value.ipv6 !== undefined) report.ipv6 = stack(value.ipv6, 6);
  if (value.sshBanner !== undefined) {
    const banner = fields(value.sshBanner, ["banner", "protocolVersion", "software", "error"],
      ["tcpConnectMs", "bannerMs", "totalMs"], ["reachable"]);
    if (typeof banner.reachable !== "boolean") throw new Error("Invalid SSH banner measurement");
    report.sshBanner = { ...banner, reachable: banner.reachable };
  }
  if (value.pmtu !== undefined) {
    const mtu = fields(value.pmtu, ["status", "bottleneckRisk", "detail"], ["mtu", "mss"]);
    const { status, bottleneckRisk } = mtu;
    if ((status !== "measured" && status !== "icmp-blocked" && status !== "skipped" && status !== "error") ||
        (bottleneckRisk !== "none" && bottleneckRisk !== "pppoe" && bottleneckRisk !== "tunnel" && bottleneckRisk !== "severe")) {
      throw new Error("Invalid PMTU measurement");
    }
    report.pmtu = { ...mtu, status, bottleneckRisk };
  }
  if (value.remote !== undefined) {
    const remote = fields(value.remote, ["arch", "kernel", "congestionControl", "defaultQdisc", "rootLoginPolicy"],
      ["kernelMajor", "kernelMinor", "ramMb", "swapMb", "diskTotalGb", "diskUsedPct", "mtuProbing", "sshPort", "journalUsedMb"],
      ["hasIptablesReject", "passwordAuthEnabled", "isOci"]);
    const available = isRecord(value.remote) ? value.remote.availableCongestion : undefined;
    if (available !== undefined) {
      if (!Array.isArray(available) || !available.every(item => typeof item === "string")) {
        throw new Error("Invalid available congestion controls");
      }
      remote.availableCongestion = available;
    }
    report.remote = remote;
  }
  return report;
}

export function parseReports(text: string, firstOnly = false): HostProbeReport[] {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    // Native parse errors may quote arbitrary input, including private configuration.
    throw new Error("Invalid probe JSON");
  }
  if (isRecord(value) && Array.isArray(value.reports)) value = value.reports;
  const items = Array.isArray(value) ? value : [value];
  if (!items.length) throw new Error("Empty report array");
  return (firstOnly ? items.slice(0, 1) : items).map(asReport);
}

export async function readReportIfPresent(input: string): Promise<HostProbeReport | undefined> {
  if (!/\.json$/i.test(input)) return;
  try {
    return parseReports(await readFile(input, "utf8"), true)[0];
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return;
    throw error;
  }
}
