import { describe, expect, it } from "vitest";
import {
  analyzeLinkAndPlan, analyzeRouterAndPlan, buildTuningComparison, evaluateConnectivityVerification,
  formatTuningComparisonMarkdown, PRESET_SCENARIOS, ROUTER_PRESETS, type BeforeIssueEntry,
  type ConnectivityCheckItem, type ConnectivityVerificationReport, type TuningDeliveryStatus
} from "../src/index.js";

const timestamp = "2026-01-01T01:00:00.000Z";
const gateway: ConnectivityCheckItem = {
  id: "gateway", scope: "intranet", target: "gateway.example.invalid", label: "Gateway", labelZh: "网关",
  passed: true, latencyMs: 0, detail: "Reachable", detailZh: "可达"
};
const publicHost: ConnectivityCheckItem = {
  id: "web", scope: "internet", target: "web.example.invalid", label: "Public host", labelZh: "公网主机",
  passed: true, latencyMs: 31.25
};
const timeout: ConnectivityCheckItem = {
  id: "dns", scope: "internet", target: "dns.example.invalid", label: "DNS lookup", labelZh: "域名解析",
  passed: false, detail: "Timed out", detailZh: "超时"
};

describe("connectivity verification", () => {
  it("requires successful checks in both scopes and keeps the caller's check order", () => {
    const checks = [publicHost, gateway] as const;
    const result = evaluateConnectivityVerification(checks, { checkedAt: timestamp });
    expect(result).toMatchObject({
      checkedAt: timestamp, intranetPassed: true, internetPassed: true, allPassed: true,
      autoRolledBack: false, checks, summaryText: "Intranet passed · Internet passed", summaryTextZh: "内网通过 · 外网通过"
    });
    expect(result.rollbackSucceeded).toBeUndefined();
    expect(result.checks).not.toBe(checks);
  });

  it.each([
    { name: "one failed intranet check", checks: [gateway, { ...gateway, id: "lan", passed: false }, publicHost], lan: false, wan: true },
    { name: "one failed internet check", checks: [gateway, publicHost, timeout], lan: true, wan: false },
    { name: "no intranet checks", checks: [publicHost], lan: false, wan: true },
    { name: "no internet checks", checks: [gateway], lan: true, wan: false },
    { name: "no checks", checks: [], lan: false, wan: false }
  ])("fails verification with $name", ({ checks, lan, wan }) => {
    const result = evaluateConnectivityVerification(checks);
    expect(result).toMatchObject({ intranetPassed: lan, internetPassed: wan, allPassed: false });
    expect(new Date(result.checkedAt).toISOString()).toBe(result.checkedAt);
    expect(result.summaryText).toContain(lan ? "Intranet passed" : "Intranet failed");
    expect(result.summaryText).toContain(wan ? "Internet passed" : "Internet failed");
    expect(result.summaryTextZh).toContain(lan ? "内网通过" : "内网未通过");
    expect(result.summaryTextZh).toContain(wan ? "外网通过" : "外网未通过");
  });

  it.each([
    { rollbackSucceeded: true, en: "succeeded", zh: "成功" },
    { rollbackSucceeded: false, en: "failed", zh: "失败" },
    { rollbackSucceeded: undefined, en: "outcome unknown", zh: "结果未知" }
  ])("reports automatic rollback with outcome $en in both languages", ({ rollbackSucceeded, en, zh }) => {
    const result = evaluateConnectivityVerification([gateway, timeout], { autoRolledBack: true, rollbackSucceeded });
    expect(result.autoRolledBack).toBe(true);
    expect(result.rollbackSucceeded).toBe(rollbackSucceeded);
    expect(result.summaryText).toContain("Automatic rollback " + en);
    expect(result.summaryTextZh).toContain("自动回滚" + zh);
  });
});

const scenario = PRESET_SCENARIOS.find(s => s.id === "oci-before-after")!;
const dual = {
  mode: "dual-sync" as const, timestamp,
  beforeVps: analyzeLinkAndPlan(scenario.reports[0]!, scenario.options),
  afterVps: analyzeLinkAndPlan(scenario.reports[1]!, scenario.options),
  beforeRouter: analyzeRouterAndPlan(ROUTER_PRESETS.find(p => p.id === "openwrt-n1-before")!.snapshot),
  afterRouter: analyzeRouterAndPlan(ROUTER_PRESETS.find(p => p.id === "openwrt-n1-after")!.snapshot)
};
const passed = evaluateConnectivityVerification([gateway, publicHost]);
const rolledBack = evaluateConnectivityVerification([gateway, publicHost, timeout], {
  autoRolledBack: true, rollbackSucceeded: true
});
const rollbackFailed = evaluateConnectivityVerification([gateway, timeout], {
  autoRolledBack: true, rollbackSucceeded: false
});

describe("tuning issue history and delivery", () => {
  it("matches rule IDs per device, sorts stably and keeps new findings out of the history", () => {
    const warning = dual.beforeVps.findings[0]!;
    const error = { ...warning, severity: "error" as const, ruleId: "shared" };
    const info = { ...warning, severity: "info" as const, ruleId: "note" };
    const otherWarning = { ...warning, ruleId: "other" };
    const routerError = { ...error, title: "Router issue" };
    const routerWarning = dual.beforeRouter.findings[0]!;
    const stillPresent = { ...routerError, severity: "warning" as const, title: "Changed after tuning" };
    const newIssue = { ...warning, ruleId: "new" };
    const result = buildTuningComparison({
      ...dual,
      beforeVps: { ...dual.beforeVps, findings: [info, warning, error, otherWarning] },
      afterVps: { ...dual.afterVps, findings: [otherWarning, newIssue] },
      beforeRouter: { ...dual.beforeRouter, findings: [routerWarning, routerError] },
      afterRouter: { ...dual.afterRouter, findings: [stillPresent] }
    });
    const expected: BeforeIssueEntry[] = [
      { source: "vps", finding: error, status: "resolved" },
      { source: "router", finding: routerError, status: "remaining" },
      { source: "vps", finding: warning, status: "resolved" },
      { source: "vps", finding: otherWarning, status: "remaining" },
      { source: "router", finding: routerWarning, status: "resolved" },
      { source: "vps", finding: info, status: "resolved" }
    ];
    expect(result.beforeIssues).toEqual(expected);
    expect(result.resolvedFindings).toEqual([info, warning, error, routerWarning]);
    expect(result.remainingFindings).toEqual([otherWarning, newIssue, stillPresent]);
    expect(result.summaryText).toContain("4 resolved and 3 remaining");
  });

  it.each(["vps-only", "router-only"] as const)("only tracks the selected device in %s mode", mode => {
    const { beforeIssues } = buildTuningComparison({ ...dual, mode });
    const vps = mode === "vps-only";
    expect(beforeIssues).toHaveLength((vps ? dual.beforeVps : dual.beforeRouter).findings.length);
    expect(beforeIssues.every(entry => entry.source === (vps ? "vps" : "router"))).toBe(true);
  });

  it("retains separate observations of the same rule on one device", () => {
    const first = dual.beforeRouter.findings[0]!;
    const second = { ...first, evidence: "Second interface" };
    const result = buildTuningComparison({
      mode: "router-only",
      beforeRouter: { ...dual.beforeRouter, findings: [first, second] },
      afterRouter: { ...dual.afterRouter, findings: [second] }
    });
    expect(result.beforeIssues).toEqual([
      { source: "router", finding: first, status: "remaining" },
      { source: "router", finding: second, status: "remaining" }
    ]);
  });

  it("defaults to verified delivery for legacy calls and respects explicit overrides", () => {
    const legacy = buildTuningComparison(dual);
    expect(legacy.deliveryStatus).toBe("verified-delivered");
    expect(legacy.connectivity).toBeUndefined();
    expect(buildTuningComparison({ ...dual, connectivity: rollbackFailed, deliveryStatus: "offline-demo" }).deliveryStatus)
      .toBe("offline-demo");
  });

  const cases: { connectivity: ConnectivityVerificationReport; status: TuningDeliveryStatus }[] = [
    { connectivity: passed, status: "verified-delivered" },
    { connectivity: rolledBack, status: "rolled-back-on-check-failure" },
    { connectivity: rollbackFailed, status: "rollback-failed" },
    { connectivity: evaluateConnectivityVerification([], { rollbackSucceeded: false }), status: "rolled-back-on-check-failure" },
    { connectivity: evaluateConnectivityVerification([], { autoRolledBack: true }), status: "rolled-back-on-check-failure" }
  ];
  it.each(cases)("derives $status from the supplied verification", ({ connectivity, status }) => {
    const result = buildTuningComparison({ ...dual, connectivity });
    expect(result.deliveryStatus).toBe(status);
    expect(result.connectivity).toEqual(connectivity);
  });
});

describe("tuning comparison Markdown", () => {
  const backups = { sshConfigBackup: "example/config.bak", vpsBackupDir: "example/vps", routerBackupDir: "example/router" };

  it.each(["zh", "en"] as const)("renders both scopes, every issue and all measured metrics in %s", locale => {
    const result = buildTuningComparison({ ...dual, connectivity: rolledBack, backups });
    const output = formatTuningComparisonMarkdown(result, locale);
    const zh = locale === "zh";
    expect(output.split("\n")[0]).toContain(zh ? "VPS + 旁软路由双向优调" : "VPS + Router sync");
    expect(output.split("\n")[0]).toContain(timestamp);
    expect(output).toContain(zh ? "内/外网验收未通过 · 已自动回滚保护" : "Connectivity check failed · Automatically rolled back");
    expect(output).toContain("20/100 (F) → 90/100 (A) (+70)");
    expect(output).toContain(zh ? "已修复 16 项 · 仍需关注 2 项" : "16 resolved · 2 remaining");
    expect(output).toContain(zh ? "内网通过 · 外网未通过" : "Intranet passed · Internet failed");
    expect(output).toContain(zh ? "| 内网 | 网关 (gateway.example.invalid) | 通过 | 0 | 可达 |"
      : "| Intranet | Gateway (gateway.example.invalid) | PASS | 0 | Reachable |");
    expect(output).toContain(zh ? "| 外网 | 公网主机 (web.example.invalid) | 通过 | 31.25 | — |"
      : "| Internet | Public host (web.example.invalid) | PASS | 31.25 | — |");
    expect(output).toContain(zh ? "| 外网 | 域名解析 (dns.example.invalid) | 失败 | — | 超时 |"
      : "| Internet | DNS lookup (dns.example.invalid) | FAIL | — | Timed out |");

    expect(output).toContain(zh ? "优调前发现的问题清单" : "Issues Detected Before Tuning");
    expect(result.beforeIssues).toHaveLength(18);
    const severity = zh ? { error: "严重", warning: "警告", info: "提示" } : { error: "Error", warning: "Warning", info: "Info" };
    for (const { source, finding: f, status } of result.beforeIssues) {
      const device = source === "vps" ? "VPS" : zh ? "旁软路由" : "Router";
      const resolution = status === "resolved" ? (zh ? "已修复" : "Resolved") : (zh ? "仍需关注" : "Remaining");
      const description = zh ? [f.titleZh, f.messageZh, f.recommendationZh] : [f.title, f.message, f.recommendation];
      const row = [device, severity[f.severity], f.ruleId, ...description, resolution];
      expect(output).toContain(`| ${row.join(" | ")} |`);
    }

    expect(output).toContain(zh ? "| 指标 | 优调前 | 优调后 | 变化 |" : "| Metric | Before | After | Delta |");
    for (const metric of result.metrics) {
      expect(output).toContain(`| ${zh ? metric.labelZh : metric.label} | ${metric.before} | ${metric.after} | ${metric.deltaText} |`);
    }
    expect(output).toContain(zh ? "备份路径" : "Backup Paths");
    for (const path of Object.values(backups)) expect(output).toContain(path);
    expect(output).not.toMatch(/undefined|NaN/);
  });

  it.each([
    ["verified-delivered", "内/外网双检通过 · 已安全交付", "Intranet & Internet verified · Delivered safely"],
    ["rollback-failed", "内/外网验收未通过 · 自动回滚失败（请手动检查备份）", "Connectivity check failed · Automatic rollback failed"],
    ["offline-demo", "离线演练示例报告", "Offline simulation report"]
  ] as const)("defaults to Chinese and localizes the %s badge", (deliveryStatus, zh, en) => {
    const result = buildTuningComparison({ ...dual, deliveryStatus });
    expect(formatTuningComparisonMarkdown(result)).toContain("交付状态 · " + zh);
    expect(formatTuningComparisonMarkdown(result, "en")).toContain("Delivery Status · " + en);
  });

  it("explains a clean initial audit and omits absent verification and backups", () => {
    const clean = dual.afterRouter;
    const result = buildTuningComparison({ mode: "router-only", beforeRouter: clean, afterRouter: clean });
    expect(result.beforeIssues).toEqual([]);
    const zh = formatTuningComparisonMarkdown(result), en = formatTuningComparisonMarkdown(result, "en");
    expect(zh).toContain("优调前未发现问题");
    expect(en).toContain("No issues were detected before tuning.");
    expect(zh).not.toMatch(/连通性验收|备份路径/);
    expect(en).not.toMatch(/Connectivity Verification|Backup Paths/);
  });

  it("escapes Markdown in supplied values, falls back to available detail and shows a single backup", () => {
    const check = { ...publicHost, target: "web|test", detail: "line\n# <detail>" };
    const connectivity = evaluateConnectivityVerification([gateway, check]);
    const output = formatTuningComparisonMarkdown(buildTuningComparison({
      ...dual, mode: "vps-only", connectivity, backups: { vpsBackupDir: "example/vps|backup" }
    }));
    expect(output).toContain("web\\|test");
    expect(output).toContain("line # &lt;detail&gt;");
    expect(output).toContain("VPS · example/vps\\|backup");
    expect(output).not.toContain("undefined");
  });
});
