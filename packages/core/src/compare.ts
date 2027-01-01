import type {
  AnalyzePlanOptions, AuditFinding, BeforeIssueEntry, ComparisonMetricDelta, ConnectivityCheckItem,
  ConnectivityScope, ConnectivityVerificationReport, HostProbeReport, MultiNodeComparison, NodeRankingEntry,
  OptimizationPlan, PlanDiffReport, RouterPlan, RouterSystemSnapshot, TuningComparisonReport, TuningDeliveryStatus, TuningMode
} from "./types.js";
import { analyzeLinkAndPlan, grade } from "./audit.js";
import { formatNumber } from "./formatter.js";
import { measuredPathMtu, tuningScore } from "./router.js";
import { hasConntrackPressure, isFairQueue } from "./rules.js";
import { linkMetrics } from "./scoring.js";

function compareNodes(a: NodeRankingEntry, b: NodeRankingEntry): number {
  const reach = Number(linkMetrics(b.plan.probe).reachable) - Number(linkMetrics(a.plan.probe).reachable);
  if (reach) return reach;
  if (a.summary.score !== b.summary.score) return b.summary.score - a.summary.score;
  for (const key of ["lossRate", "effectiveRttMs", "p95RttMs", "jitterMs"] as const) {
    const left = a.summary[key] ?? Infinity;
    const right = b.summary[key] ?? Infinity;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

export function rankNodes(reports: readonly HostProbeReport[], options: AnalyzePlanOptions = {}): MultiNodeComparison {
  const rankings = reports.map(probe => {
    const plan = analyzeLinkAndPlan(probe, options);
    return { rank: 0, host: probe.host, label: probe.label, summary: plan.summary, plan };
  }).sort(compareNodes);
  rankings.forEach((entry, i) => { entry.rank = i + 1; });
  const best = rankings.find(entry => linkMetrics(entry.plan.probe).reachable);
  if (!best) {
    return { rankings, verdict: "No reachable node to recommend.", verdictZh: "没有可推荐的可达节点。" };
  }
  const name = best.label ?? best.host;
  const { score, grade } = best.summary;
  return {
    rankings, best,
    verdict: `${name} ranks first with ${score}/100 (grade ${grade}).`,
    verdictZh: `推荐节点 ${name}（${score}/100，等级 ${grade}）。`
  };
}

function delta(before?: number, after?: number): number | undefined {
  return before === undefined || after === undefined ? undefined : after - before;
}

function absentFrom(items: AuditFinding[], other: AuditFinding[]): AuditFinding[] {
  const ids = new Set(other.map(item => item.ruleId));
  return items.filter(item => !ids.has(item.ruleId));
}

export function diffPlans(before: OptimizationPlan, after: OptimizationPlan): PlanDiffReport {
  const a = before.summary, b = after.summary;
  return {
    before, after, scoreDelta: b.score - a.score,
    rttDeltaMs: delta(a.effectiveRttMs, b.effectiveRttMs),
    jitterDeltaMs: delta(a.jitterMs, b.jitterMs),
    lossDelta: b.lossRate - a.lossRate,
    resolvedFindings: absentFrom(before.findings, after.findings),
    newFindings: absentFrom(after.findings, before.findings)
  };
}

function direction(change: number): ComparisonMetricDelta["improved"] {
  return change > 0 ? "better" : change < 0 ? "worse" : "unchanged";
}

function measurement(
  key: string, label: string, labelZh: string, before?: number, after?: number,
  unit = "", higherIsBetter = true, deltaUnit = unit
): ComparisonMetricDelta {
  const change = delta(before, after);
  return {
    key, label, labelZh, before: formatNumber(before, unit), after: formatNumber(after, unit),
    deltaText: formatNumber(change, deltaUnit, true),
    improved: direction((change ?? 0) * (higherIsBetter ? 1 : -1))
  };
}

// A change between two valid configurations (e.g. fq_codel and cake) is neutral.
function configuration<T>(
  key: string, label: string, labelZh: string, before: T | undefined, after: T | undefined,
  good: (value: T) => boolean, display: (value: T) => string = String
): ComparisonMetricDelta {
  const a = before === undefined ? "—" : display(before);
  const b = after === undefined ? "—" : display(after);
  const known = before !== undefined && after !== undefined;
  return {
    key, label, labelZh, before: a, after: b, deltaText: known && a !== b ? `${a} → ${b}` : "—",
    improved: known ? direction(Number(good(after)) - Number(good(before))) : "unchanged"
  };
}

function lossPercent(plan: OptimizationPlan): number | undefined {
  return plan.probe.ipv4?.sent || plan.probe.ipv6?.sent ? plan.summary.lossRate * 100 : undefined;
}

function routerMetrics(before: RouterPlan, after: RouterPlan): ComparisonMetricDelta[] {
  const a = before.snapshot, b = after.snapshot;
  const side = (plan: RouterPlan) => plan.snapshot.isSideRouter ?? plan.profile.role === "side-router";
  const bothSide = side(before) && side(after);
  const table = (s: RouterSystemSnapshot) => s.conntrackMax === undefined ? undefined : s;
  return [
    configuration("routerMtuFix", "Router mtu_fix", "路由器 MSS 钳制", a.mtuFixEnabled, b.mtuFixEnabled,
      enabled => enabled, enabled => enabled ? "1" : "0"),
    configuration("routerRpFilter", "Router rp_filter", "路由器反向路径检查", a.rpFilter, b.rpFilter,
      value => !bothSide || value !== 1),
    configuration("routerConntrack", "Router conntrack (used / max)", "路由器连接跟踪（已用 / 上限）", table(a), table(b),
      value => !hasConntrackPressure(value), value => `${value.conntrackCount ?? "—"} / ${value.conntrackMax}`),
    configuration("routerConntrackTimeout", "Established TCP timeout", "已建立 TCP 连接超时",
      a.conntrackTcpEstablished, b.conntrackTcpEstablished, seconds => seconds >= 600, seconds => seconds + " s"),
    configuration("routerQdisc", "Router qdisc", "路由器队列", a.defaultQdisc, b.defaultQdisc, isFairQueue)
  ];
}

export function evaluateConnectivityVerification(
  checks: readonly ConnectivityCheckItem[],
  options?: { autoRolledBack?: boolean; rollbackSucceeded?: boolean; checkedAt?: string }
): ConnectivityVerificationReport {
  function scopePassed(scope: ConnectivityScope): boolean {
    const items = checks.filter(check => check.scope === scope);
    return items.length > 0 && items.every(check => check.passed === true);
  }
  const intranetPassed = scopePassed("intranet");
  const internetPassed = scopePassed("internet");
  const autoRolledBack = Boolean(options?.autoRolledBack);
  const rollbackSucceeded = options?.rollbackSucceeded;
  let summaryText = `Intranet ${intranetPassed ? "passed" : "failed"} · Internet ${internetPassed ? "passed" : "failed"}`;
  let summaryTextZh = `内网${intranetPassed ? "通过" : "未通过"} · 外网${internetPassed ? "通过" : "未通过"}`;
  if (autoRolledBack) {
    const [outcome, outcomeZh] = rollbackSucceeded === undefined ? ["outcome unknown", "结果未知"]
      : rollbackSucceeded ? ["succeeded", "成功"] : ["failed", "失败"];
    summaryText += " · Automatic rollback " + outcome;
    summaryTextZh += " · 自动回滚" + outcomeZh;
  }
  return {
    checkedAt: options?.checkedAt ?? new Date().toISOString(),
    intranetPassed, internetPassed, allPassed: intranetPassed && internetPassed,
    autoRolledBack, rollbackSucceeded, checks: [...checks], summaryText, summaryTextZh
  };
}

function deriveDeliveryStatus(connectivity?: ConnectivityVerificationReport): TuningDeliveryStatus {
  if (!connectivity || connectivity.allPassed) return "verified-delivered";
  if (connectivity.autoRolledBack && connectivity.rollbackSucceeded === false) return "rollback-failed";
  return "rolled-back-on-check-failure";
}

// Reuse each device's rule-ID diff before combining findings across devices.
function issueEntries(
  source: BeforeIssueEntry["source"], before: AuditFinding[], resolved: AuditFinding[]
): BeforeIssueEntry[] {
  const resolvedIds = new Set(resolved.map(finding => finding.ruleId));
  return before.map(finding => ({
    source, finding, status: resolvedIds.has(finding.ruleId) ? "resolved" : "remaining"
  }));
}

const severityOrder = { error: 0, warning: 1, info: 2 };

/**
 * Compare observed state, keeping proposed changes out of the measured values.
 * @throws TypeError if a selected device lacks a before or after plan.
 */
export function buildTuningComparison(params: {
  mode: TuningMode;
  beforeVps?: OptimizationPlan;
  afterVps?: OptimizationPlan;
  beforeRouter?: RouterPlan;
  afterRouter?: RouterPlan;
  backups?: TuningComparisonReport["backups"];
  timestamp?: string;
  connectivity?: ConnectivityVerificationReport;
  deliveryStatus?: TuningDeliveryStatus;
}): TuningComparisonReport {
  const { mode, connectivity } = params;
  const beforeVps = mode === "router-only" ? undefined : params.beforeVps;
  const afterVps = mode === "router-only" ? undefined : params.afterVps;
  const beforeRouter = mode === "vps-only" ? undefined : params.beforeRouter;
  const afterRouter = mode === "vps-only" ? undefined : params.afterRouter;
  const beforeScore = tuningScore(mode, beforeVps, beforeRouter);
  const afterScore = tuningScore(mode, afterVps, afterRouter);
  const scoreDelta = afterScore - beforeScore;
  const vpsDiff = beforeVps && afterVps ? diffPlans(beforeVps, afterVps) : undefined;
  const routerResolved = absentFrom(beforeRouter?.findings ?? [], afterRouter?.findings ?? []);
  const resolvedFindings = [...(vpsDiff?.resolvedFindings ?? []), ...routerResolved];
  const remainingFindings = [...(afterVps?.findings ?? []), ...(afterRouter?.findings ?? [])];
  const beforeIssues = [
    ...issueEntries("vps", beforeVps?.findings ?? [], vpsDiff?.resolvedFindings ?? []),
    ...issueEntries("router", beforeRouter?.findings ?? [], routerResolved)
  ].sort((a, b) => severityOrder[a.finding.severity] - severityOrder[b.finding.severity]);
  const metrics = [measurement("score", "Score", "评分", beforeScore, afterScore)];
  if (beforeVps && afterVps) {
    const a = beforeVps.summary, b = afterVps.summary;
    metrics.push(
      measurement("p50", "P50 RTT", "P50 往返时延", a.effectiveRttMs, b.effectiveRttMs, " ms", false),
      measurement("p95", "P95 RTT", "P95 往返时延", a.p95RttMs, b.p95RttMs, " ms", false),
      measurement("jitter", "Jitter", "抖动", a.jitterMs, b.jitterMs, " ms", false),
      measurement("loss", "Packet loss", "丢包率", lossPercent(beforeVps), lossPercent(afterVps), "%", false, " pp")
    );
  }
  metrics.push(measurement("mtu", "Effective MTU", "有效 MTU",
    measuredPathMtu(beforeVps, beforeRouter?.snapshot), measuredPathMtu(afterVps, afterRouter?.snapshot)));
  if (beforeVps && afterVps) {
    const a = beforeVps.probe.remote, b = afterVps.probe.remote;
    metrics.push(
      configuration("vpsBbr", "VPS BBR", "VPS 拥塞控制", a?.congestionControl, b?.congestionControl, cc => cc === "bbr"),
      measurement("vpsSwap", "VPS swap", "VPS 交换空间", a?.swapMb, b?.swapMb, " MiB")
    );
  }
  if (beforeRouter && afterRouter) metrics.push(...routerMetrics(beforeRouter, afterRouter));
  const scores = `${beforeScore} → ${afterScore} (${formatNumber(scoreDelta, "", true)})`;
  return {
    mode, timestamp: params.timestamp ?? new Date().toISOString(),
    beforeScore, afterScore, scoreDelta, beforeGrade: grade(beforeScore), afterGrade: grade(afterScore),
    metrics, ...(vpsDiff && { vpsDiff }), routerResolvedCount: routerResolved.length,
    vpsResolvedCount: vpsDiff?.resolvedFindings.length ?? 0, resolvedFindings, remainingFindings,
    beforeIssues, ...(connectivity && { connectivity }),
    deliveryStatus: params.deliveryStatus ?? deriveDeliveryStatus(connectivity),
    backups: { ...params.backups },
    summaryText: `Score ${scores}, with ${resolvedFindings.length} resolved and ${remainingFindings.length} remaining.`,
    summaryTextZh: `评分 ${scores}，已解决 ${resolvedFindings.length} 项，仍有 ${remainingFindings.length} 项待处理。`
  };
}
