import type {
  AnalyzePlanOptions, AuditCategory, AuditFinding, AuditSummary, FirewallPlan, Grade, HostProbeReport,
  LinkSummary, OptimizationPlan, VpsProfile
} from "./types.js";
import { CORE_VERSION } from "./version.js";
import { computeBdpBytes, linkMetrics } from "./scoring.js";
import { computeMemoryPlan, computeSshClientPlan, computeSysctlPlan, resolveTarget } from "./bdp.js";
import { evaluateRules, hasFirewallQuirk } from "./rules.js";

const categories: AuditCategory[] = ["latency", "stability", "mtu", "oci", "ssh", "security"];

export function grade(score: number): Grade {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}

// Informational findings (including platform notes) never penalize a host.
function scoreFindings(findings: AuditFinding[]): number {
  const penalty = { error: 25, warning: 10, info: 0 };
  return Math.max(0, 100 - findings.reduce((sum, item) => sum + penalty[item.severity], 0));
}

export function summarizeFindings(findings: AuditFinding[], reachable = true): AuditSummary {
  const score = reachable ? scoreFindings(findings) : 0;
  return {
    score, grade: grade(score),
    errorCount: findings.filter(item => item.severity === "error").length,
    warningCount: findings.filter(item => item.severity === "warning").length,
    infoCount: findings.filter(item => item.severity === "info").length
  };
}

function summarize(probe: HostProbeReport, bandwidth: number, findings: AuditFinding[]): LinkSummary {
  const { reachable, preferredFamily, effectiveRttMs, p95RttMs, jitterMs, lossRate, effectiveMtu } = linkMetrics(probe);
  const bdpBytes = computeBdpBytes(bandwidth, effectiveRttMs ?? 0);
  return {
    ...summarizeFindings(findings, reachable), preferredFamily, effectiveRttMs, p95RttMs, jitterMs, lossRate, effectiveMtu,
    bdpBytes, bdpMb: bdpBytes / (1024 * 1024),
    dimensionScores: categories.map(category => {
      const matching = findings.filter(item => item.category === category);
      return { category, score: scoreFindings(matching), findingCount: matching.length };
    })
  };
}

function firewallPlan(probe: HostProbeReport, profile: VpsProfile, ports: number[]): FirewallPlan {
  const isOciUbuntuQuirk = hasFirewallQuirk(probe, profile);
  const valid = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;
  const inspected = probe.remote?.sshPort;
  const sshPort = inspected !== undefined && valid(inspected) ? inspected : probe.port;
  if (!valid(sshPort)) throw new RangeError("Invalid SSH port");
  return {
    isOciUbuntuQuirk, sshPort, preserveActiveSsh: true, useSafeIptablesRule: isOciUbuntuQuirk,
    openPorts: [...new Set([sshPort, ...ports.filter(valid)])],
    neverFlushWarning: "Never flush firewall rules. Keep this SSH session open and test a second connection.",
    neverFlushWarningZh: "切勿清空防火墙规则。保持当前 SSH 会话并测试第二个连接。"
  };
}

export function analyzeLinkAndPlan(probe: HostProbeReport, options: AnalyzePlanOptions = {}): OptimizationPlan {
  const { profile, bandwidthMbps } = resolveTarget(probe, options);
  const sshClient = computeSshClientPlan(probe, options);
  const ignored = new Set(options.ignoreRules);
  const findings = evaluateRules(probe, profile, sshClient.clientOs).filter(item => !ignored.has(item.ruleId));
  const summary = summarize(probe, bandwidthMbps, findings);
  return {
    version: CORE_VERSION, profile, bandwidthMbps, probe, summary, findings,
    sysctl: computeSysctlPlan(probe, profile, bandwidthMbps),
    memory: computeMemoryPlan(profile, probe.remote),
    firewall: firewallPlan(probe, profile, options.openPorts ?? []),
    sshClient
  };
}
