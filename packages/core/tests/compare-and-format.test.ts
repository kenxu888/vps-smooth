import { describe, expect, it } from "vitest";
import {
  analyzeLinkAndPlan, CORE_VERSION, createSimulatedProbe, diffPlans, formatComparisonMarkdown,
  formatComparisonText, formatDiffMarkdown, formatDiffText, formatPlanJson, formatPlanMarkdown,
  formatPlanText, PRESET_SCENARIOS, rankNodes, type PresetScenario, type SimulatedProbeParams
} from "../src/index.js";

function preset(id: PresetScenario["id"]) {
  return PRESET_SCENARIOS.find(s => s.id === id)!;
}

function node(name: string, params: SimulatedProbeParams = {}) {
  return createSimulatedProbe({ host: name + ".example.invalid", ...params });
}

describe("offline simulator", () => {
  it("provides four scenarios with reproducible documentation-only probes", () => {
    expect(CORE_VERSION).toBe("1.0.2");
    expect(PRESET_SCENARIOS.map(s => s.id)).toEqual([
      "oci-seoul-amd-pppoe", "oci-sanjose-arm-dualstack", "oci-multi-region", "oci-before-after"
    ]);
    for (const s of PRESET_SCENARIOS) {
      expect(s.labelZh).toBeTruthy();
      expect(s.description).toBeTruthy();
      for (const report of s.reports) {
        expect(report.host).toMatch(/\.example\.invalid$/);
        expect(report.ipv4?.address).toMatch(/^198\.51\.100\./);
        if (report.ipv6) expect(report.ipv6.address).toMatch(/^2001:db8:/);
        expect(analyzeLinkAndPlan(report, s.options).version).toBe(CORE_VERSION);
      }
    }
    expect(preset("oci-seoul-amd-pppoe").reports[0]?.pmtu?.bottleneckRisk).toBe("pppoe");
    expect(preset("oci-sanjose-arm-dualstack").reports[0]?.preferredFamily).toBe(6);
    const params = { ipv4: false, ipv6: { rttMs: 100, jitterMs: 12, lossRate: 0.1 }, mtu: 1400 } as const;
    const first = createSimulatedProbe(params);
    expect(first).toEqual(createSimulatedProbe(params));
    expect(first).toMatchObject({
      preferredFamily: 6, ipv6: { p50Ms: 100, jitterMs: 12, lossRate: 0.1 }, pmtu: { mss: 1340 }
    });
  });

  it("rejects invalid inputs and bounds simulation sizes", () => {
    for (const p of [{ sampleCount: 0 }, { sampleCount: 1001 }, { lossRate: 2 }, { rttMs: NaN }, { jitterMs: -1 }]) {
      expect(() => createSimulatedProbe(p)).toThrow(RangeError);
    }
  });
});

describe("ranking and changes", () => {
  it("ranks regions without changing input order and returns both verdicts", () => {
    const { reports, options } = preset("oci-multi-region");
    const before = reports.slice();
    const result = rankNodes(reports, options);
    expect(reports).toEqual(before);
    expect(result.rankings.map(n => n.rank)).toEqual([1, 2, 3]);
    expect(result.best).toBe(result.rankings[0]);
    expect(result.best?.host).toBe("seoul-arm.example.invalid");
    expect(result.verdict).toContain(result.best!.host);
    expect(result.verdictZh).toContain(result.best!.host);
    expect(result.rankings[2]?.host).toBe("phoenix-arm.example.invalid");
  });

  it("breaks score ties by loss, median, tail and jitter, with stable ordering for exact ties", () => {
    const a = node("a");
    const b = node("b");
    const jitter = node("jitter");
    jitter.ipv4!.jitterMs = 10;
    const slowTail = node("tail", { jitterMs: 12 });
    const slowMedian = node("median", { rttMs: 80 });
    const loss = node("loss", { rttMs: 10, lossRate: 0.01 });
    const result = rankNodes([loss, slowMedian, slowTail, jitter, b, a], { ignoreRules: ["VS-NET-003"] });
    expect(result.rankings.map(r => r.host)).toEqual([b, a, jitter, slowTail, slowMedian, loss].map(p => p.host));
  });

  it("never recommends an unreachable node, even if the reachable score is zero", () => {
    const down = node("down", { lossRate: 1 });
    const up = node("up", { rttMs: 401, jitterMs: 80, lossRate: 0.3, mtu: 1300 });
    expect(rankNodes([]).best).toBeUndefined();
    expect(rankNodes([down]).best).toBeUndefined();
    expect(rankNodes([down, up]).best?.host).toBe(up.host);
  });

  it("computes signed deltas and tracks findings by rule ID", () => {
    const { reports, options } = preset("oci-before-after");
    const before = analyzeLinkAndPlan(reports[0]!, options);
    const after = analyzeLinkAndPlan(reports[1]!, options);
    const change = diffPlans(before, after);
    expect(change.scoreDelta).toBeGreaterThan(0);
    expect(change.rttDeltaMs).toBe(-148);
    expect(change.jitterDeltaMs).toBe(-35);
    expect(change.lossDelta).toBeCloseTo(-0.08);
    expect(change.resolvedFindings.map(f => f.ruleId)).toContain("VS-NET-003");
    expect(change.resolvedFindings.map(f => f.ruleId)).not.toContain("VS-MTU-001");
    expect(change.newFindings).toEqual([]);
    expect(diffPlans(after, before).newFindings).toEqual(change.resolvedFindings);
    const unknown = diffPlans(before, analyzeLinkAndPlan(node("down", { lossRate: 1 })));
    expect(unknown.rttDeltaMs).toBeUndefined();
    expect(unknown.jitterDeltaMs).toBeUndefined();
  });
});

describe("portable reports", () => {
  it.each(["en", "zh"] as const)("renders all report types in %s", locale => {
    const zh = locale === "zh";
    const { reports, options } = preset("oci-before-after");
    const before = analyzeLinkAndPlan(reports[0]!, options);
    const after = analyzeLinkAndPlan(reports[1]!, options);
    const diff = diffPlans(before, after);
    const ranked = rankNodes(preset("oci-multi-region").reports);
    for (const format of [formatPlanText, formatPlanMarkdown]) {
      const output = format(before, locale);
      for (const text of ["VPS Smooth", "VS-NET-001", "BDP", "net.core.default_qdisc = fq", "bbr", "ServerAliveInterval", "zram", "journald"]) {
        expect(output).toContain(text);
      }
      expect(output).toContain(zh ? "审计结果" : "Audit findings");
      expect(output).toContain(zh ? "往返时延高" : "High round-trip time");
      expect(output).toContain(zh ? "切勿清空" : "Never flush");
      expect(output).not.toMatch(/undefined|NaN/);
    }
    expect(formatPlanMarkdown(before, locale)).toContain("```mermaid");
    expect(formatPlanMarkdown(before, locale)).toMatch(/Client --> .*Dual-Stack.* --> .*OCI VPS/);
    expect(formatPlanText(before, locale)).not.toContain("mermaid");
    for (const format of [formatComparisonMarkdown, formatComparisonText]) {
      const output = format(ranked, locale);
      expect(output).toContain(zh ? ranked.verdictZh : ranked.verdict);
      expect(output).toContain(zh ? "节点排名" : "Node ranking");
      expect(output).toContain("P95");
    }
    for (const format of [formatDiffMarkdown, formatDiffText]) {
      const output = format(diff, locale);
      expect(output).toContain(zh ? "已解决问题" : "Resolved findings");
      expect(output).toContain(zh ? "新增问题" : "New findings");
      expect(output).toContain("-148 ms");
      expect(output).toContain(zh ? "-8 个百分点" : "-8 pp");
      expect(output).toContain("VS-NET-003");
    }
  });

  it("round-trips bilingual JSON without mutating the source plan", () => {
    const { reports, options } = preset("oci-seoul-amd-pppoe");
    const plan = analyzeLinkAndPlan(reports[0]!, options);
    const json = formatPlanJson(plan);
    expect(JSON.parse(json)).toEqual(plan);
    expect(json).toContain("recommendationZh");
    expect(json).toContain("recommendation");
    expect(formatPlanJson(plan)).toBe(json);
  });

  it("keeps missing measurements legible and user labels outside Markdown structure", () => {
    const report = node("edge", { label: "a|b\n# <section>", lossRate: 1 });
    const comparison = formatComparisonMarkdown(rankNodes([report]));
    expect(comparison).toContain("a\\|b # &lt;section&gt;");
    expect(comparison).not.toContain("\n# <section>");
    const plan = analyzeLinkAndPlan(report);
    expect(formatDiffText(diffPlans(plan, plan))).toContain("—");
    expect(formatPlanText(plan)).not.toMatch(/undefined|NaN/);
    expect(formatComparisonText(rankNodes([]))).toContain("No reachable node");
  });
});
