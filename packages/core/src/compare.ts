import type {
  AnalyzePlanOptions, HostProbeReport, MultiNodeComparison, NodeRankingEntry, OptimizationPlan, PlanDiffReport
} from "./types.js";
import { analyzeLinkAndPlan } from "./audit.js";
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

export function diffPlans(before: OptimizationPlan, after: OptimizationPlan): PlanDiffReport {
  const a = before.summary, b = after.summary;
  const previous = new Set(before.findings.map(item => item.ruleId));
  const current = new Set(after.findings.map(item => item.ruleId));
  return {
    before, after, scoreDelta: b.score - a.score,
    rttDeltaMs: delta(a.effectiveRttMs, b.effectiveRttMs),
    jitterDeltaMs: delta(a.jitterMs, b.jitterMs),
    lossDelta: b.lossRate - a.lossRate,
    resolvedFindings: before.findings.filter(item => !current.has(item.ruleId)),
    newFindings: after.findings.filter(item => !previous.has(item.ruleId))
  };
}
