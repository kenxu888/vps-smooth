import { describe, expect, it } from "vitest";
import {
  analyzeDualSyncPlan, analyzeLinkAndPlan, analyzeRouterAndPlan, auditRouterScriptText,
  buildTuningComparison, CORE_VERSION, createSimulatedProbe, detectDefaultLocale, diffPlans,
  getRouterProfile, inferRouterProfile, PACKAGE_VERSION, PRESET_SCENARIOS, ROUTER_PRESETS,
  ROUTER_PROFILES, RULE_CATALOG, type RouterSystemSnapshot, type SysctlParam, type TuningMode
} from "../src/index.js";

const n1Before = ROUTER_PRESETS.find(item => item.id === "openwrt-n1-before")!.snapshot;
const n1After = ROUTER_PRESETS.find(item => item.id === "openwrt-n1-after")!.snapshot;
const seoul = PRESET_SCENARIOS.find(item => item.id === "oci-before-after")!;
const main: RouterSystemSnapshot = {
  distro: "ImmortalWrt 24.10", arch: "x86_64", ramMb: 4096, cpuCores: 4, isSideRouter: false,
  rpFilter: 1, acceptRedirects: 1, availableQdiscs: ["fq_codel", "cake"], flowOffloading: 1
};

function settings(plan: { sysctl: SysctlParam[] }) {
  expect(new Set(plan.sysctl.map(p => p.key)).size).toBe(plan.sysctl.length);
  return Object.fromEntries(plan.sysctl.map(p => [p.key, p.value]));
}

describe("core v1 and locale selection", () => {
  it("publishes the same version for both names", () => {
    expect(CORE_VERSION).toBe("1.0.2");
    expect(PACKAGE_VERSION).toBe(CORE_VERSION);
  });

  it("selects Chinese anywhere in an ordered list of hints", () => {
    for (const hint of ["zh", "zh-CN", "zh-TW", "ZH_CN.UTF-8", ["en-US", "Zh-Hans"]] as const) {
      expect(detectDefaultLocale(hint)).toBe("zh");
    }
    expect(detectDefaultLocale()).toBe("en");
    for (const hint of ["", "en-US", "ja-JP", "en-zh", [], ["ja", "en"]] as const) {
      expect(detectDefaultLocale(hint)).toBe("en");
    }
  });
});

describe("router profiles and snapshot audit", () => {
  it("identifies ARM side routers, x86 main routers and generic Linux hosts", () => {
    expect(ROUTER_PROFILES.map(p => p.id)).toEqual(["openwrt-arm-side", "openwrt-x86-main", "linux-gateway"]);
    expect(inferRouterProfile(n1Before)).toBe(getRouterProfile("openwrt-arm-side"));
    expect(inferRouterProfile({ distro: "OpenWrt", arch: "arm64" }).role).toBe("side-router");
    expect(inferRouterProfile(main)).toBe(getRouterProfile("openwrt-x86-main"));
    expect(inferRouterProfile({ osFamily: "openwrt", arch: "amd64" }).role).toBe("main-router");
    expect(inferRouterProfile({ osFamily: "linux", isSideRouter: true })).toBe(getRouterProfile("linux-gateway"));
    expect(inferRouterProfile().osFamily).toBe("linux");
    expect(() => getRouterProfile("unknown" as never)).toThrow(RangeError);
    for (const profile of ROUTER_PROFILES) {
      expect(profile.labelZh).toMatch(/[\u4e00-\u9fff]/);
      expect(profile.descriptionZh).toMatch(/[\u4e00-\u9fff]/);
      expect(profile.description).toBeTruthy();
    }
  });

  it("audits all eight router rules in order and keeps them separate from VPS scoring", () => {
    const plan = analyzeRouterAndPlan(n1Before);
    const ids = Array.from({ length: 8 }, (_, i) => `VS-RTR-00${i + 1}`);
    expect(RULE_CATALOG).toHaveLength(26);
    expect(new Set(RULE_CATALOG.map(rule => rule.ruleId)).size).toBe(26);
    expect(RULE_CATALOG.filter(rule => rule.category === "router").map(rule => rule.ruleId)).toEqual(ids);
    expect(plan.findings.map(f => f.ruleId)).toEqual(ids);
    for (const item of plan.findings) {
      expect(item.severity).toBe(["VS-RTR-006", "VS-RTR-007"].includes(item.ruleId) ? "info" : "warning");
      expect(item.evidence).toBeTruthy();
    }
    expect(plan.summary).toEqual({ score: 40, grade: "F", errorCount: 0, warningCount: 6, infoCount: 2 });
    const filtered = analyzeRouterAndPlan(n1Before, { ignoreRules: ids.slice(0, 5) });
    expect(filtered.findings.map(f => f.ruleId)).toEqual(ids.slice(5));
    expect(filtered.summary).toMatchObject({ score: 90, grade: "A", warningCount: 1, infoCount: 2 });
    expect(analyzeRouterAndPlan(n1After).findings).toEqual([]);
  });

  it("respects exact thresholds, unknown values, explicit roles and supported queues", () => {
    const audit = (s: RouterSystemSnapshot) => analyzeRouterAndPlan(s).findings.map(f => f.ruleId);
    const atLimit = { conntrackMax: 32768, conntrackCount: 24576, conntrackTcpEstablished: 600 };
    expect(audit(atLimit)).toEqual([]);
    expect(audit({ ...atLimit, conntrackCount: 24577 })).toEqual(["VS-RTR-003"]);
    expect(audit({ conntrackMax: 32767 })).toEqual(["VS-RTR-003"]);
    expect(audit({ conntrackTcpEstablished: 599 })).toEqual(["VS-RTR-004"]);
    expect(audit({ isSideRouter: true, rpFilter: 2 })).toEqual([]);
    expect(audit({ ...n1After, isSideRouter: false, rpFilter: 1, acceptRedirects: 1 })).toEqual([]);
    expect(audit({ cpuCores: 1, packetSteering: false, availableCongestion: ["cubic"] })).toEqual([]);
    expect(audit({ cpuCores: 2, packetSteering: false })).toEqual(["VS-RTR-007"]);
    for (const defaultQdisc of ["fq", "fq_codel", "cake"]) expect(audit({ defaultQdisc })).toEqual([]);
  });
});

describe("router changes and safety boundaries", () => {
  it("plans only scoped side-router sysctl and UCI changes without mutating the N1 snapshot", () => {
    const original = JSON.stringify(n1Before);
    const plan = analyzeRouterAndPlan(n1Before);
    expect(plan.version).toBe(CORE_VERSION);
    expect(settings(plan)).toEqual({
      "net.ipv4.conf.all.rp_filter": "0", "net.ipv4.conf.default.rp_filter": "0",
      "net.ipv4.conf.all.accept_redirects": "0", "net.ipv4.conf.default.accept_redirects": "0",
      "net.netfilter.nf_conntrack_max": "65536", "net.netfilter.nf_conntrack_tcp_timeout_established": "7200",
      "net.core.default_qdisc": "fq_codel", "net.ipv4.tcp_congestion_control": "bbr", "net.ipv4.tcp_mtu_probing": "1"
    });
    expect(plan.uciChanges.map(c => `${c.section}.${c.option}=${c.value}`)).toEqual([
      "firewall.@defaults[0].mtu_fix=1", "network.globals.packet_steering=1"
    ]);
    for (const p of [...plan.sysctl, ...plan.uciChanges]) {
      expect(p.reason).toBeTruthy();
      expect(p.reasonZh).toMatch(/[\u4e00-\u9fff]/);
    }
    for (const term of ["LAN IP", "gateway", "Dropbear", "password", "proxy", "routing"]) {
      expect(plan.safeBoundaries.join(" ")).toContain(term);
    }
    expect(plan.safeBoundariesZh.join(" ")).toMatch(/网关.*密码.*代理.*路由/);
    expect(JSON.stringify(n1Before)).toBe(original);
  });

  it("budgets the main router for RAM and warns about offload without modifying it", () => {
    const plan = analyzeRouterAndPlan(main);
    const sysctl = settings(plan);
    expect(sysctl["net.netfilter.nf_conntrack_max"]).toBe("131072");
    expect(sysctl["net.core.default_qdisc"]).toBe("cake");
    expect(sysctl["net.ipv4.conf.all.rp_filter"]).toBeUndefined();
    expect(sysctl["net.ipv4.conf.default.accept_redirects"]).toBeUndefined();
    expect(sysctl["net.ipv4.tcp_congestion_control"]).toBeUndefined();
    expect(plan.sysctl.some(param => param.reason.includes("offloading"))).toBe(true);
    expect(plan.uciChanges.map(item => item.option)).toEqual(["mtu_fix", "packet_steering"]);
    const small = analyzeRouterAndPlan({ ...main, ramMb: 1024, cpuCores: 1 });
    expect(settings(small)["net.netfilter.nf_conntrack_max"]).toBe("65536");
    expect(small.uciChanges.map(c => c.option)).toEqual(["mtu_fix"]);
  });

  it("avoids UCI, unsupported algorithms and lowering live conntrack limits on Linux", () => {
    const plan = analyzeRouterAndPlan({
      osFamily: "linux", cpuCores: 4, conntrackMax: 262144, availableCongestion: ["reno"],
      availableQdiscs: ["pfifo_fast"], mtuFixEnabled: false
    });
    expect(plan.profile.id).toBe("linux-gateway");
    expect(plan.uciChanges).toEqual([]);
    expect(Object.keys(settings(plan))).toEqual(["net.netfilter.nf_conntrack_tcp_timeout_established", "net.ipv4.tcp_mtu_probing"]);
    const manual = analyzeRouterAndPlan({ rpFilter: 1, availableQdiscs: ["cake"] }, { profileId: "openwrt-arm-side" });
    expect(manual.findings.map(item => item.ruleId)).toEqual(["VS-RTR-001"]);
    expect(settings(manual)["net.core.default_qdisc"]).toBe("cake");
    expect(analyzeRouterAndPlan({ conntrackTcpEstablished: 7440 }).conntrackTimeoutSec).toBe(7440);
    expect(settings(analyzeRouterAndPlan({ conntrackTcpEstablished: 7440 }))["net.netfilter.nf_conntrack_tcp_timeout_established"]).toBe("7440");
    expect(analyzeRouterAndPlan({ conntrackTcpEstablished: 432000 }).conntrackTimeoutSec).toBe(86400);
    expect(analyzeRouterAndPlan({ conntrackTcpEstablished: 300 }).conntrackTimeoutSec).toBe(7200);
  });
});

function demo(mode: TuningMode, tuned = false) {
  return analyzeDualSyncPlan({
    mode, probe: seoul.reports[tuned ? 1 : 0], vpsOptions: seoul.options,
    routerSnapshot: tuned ? n1After : n1Before
  });
}

describe("dual-sync coordinator", () => {
  it("uses only the selected input and preserves the single-device plans and grades", () => {
    const vps = analyzeLinkAndPlan(seoul.reports[0]!, seoul.options);
    const router = analyzeRouterAndPlan(n1Before);
    expect(demo("vps-only")).toEqual({
      mode: "vps-only", version: CORE_VERSION, vps, combinedScore: vps.summary.score, combinedGrade: vps.summary.grade
    });
    expect(demo("router-only")).toEqual({
      mode: "router-only", version: CORE_VERSION, router,
      combinedScore: router.summary.score, combinedGrade: router.summary.grade
    });
  });

  it.each([false, true])("aligns MTU, queues, congestion and actual SSH/TCP timers (tuned %s)", tuned => {
    const plan = demo("dual-sync", tuned);
    const alignment = plan.alignment!;
    expect(alignment).toMatchObject({
      effectiveMtu: tuned ? 1492 : 1450, routerMtuFix: true, vpsMtuProbing: 1,
      routerConntrackTimeoutSec: 7200, sshServerAliveSec: tuned ? 30 : 15, vpsKeepaliveSec: tuned ? 300 : 60
    });
    expect(alignment.congestionPair).toMatch(/bbr.*bbr/);
    expect(alignment.qdiscPair).toMatch(/fq.*fq_codel/);
    expect(plan.router!.uciChanges.find(c => c.option === "mtu_fix")!.reason).toContain(String(alignment.effectiveMtu));
    expect(plan.vps!.sshClient.serverAliveInterval).toBe(alignment.sshServerAliveSec);
    expect(settings(plan.vps!)["net.ipv4.tcp_keepalive_time"]).toBe(String(alignment.vpsKeepaliveSec));
    expect(plan.router!.conntrackTimeoutSec).toBe(alignment.routerConntrackTimeoutSec);
    expect(alignment.sshServerAliveSec).toBeLessThan(alignment.vpsKeepaliveSec);
    expect(alignment.vpsKeepaliveSec).toBeLessThan(alignment.routerConntrackTimeoutSec);
    expect(alignment.rationale).toContain("MSS");
    expect(alignment.rationaleZh).toContain("保活");
    expect(plan.combinedScore).toBe(Math.round((plan.vps!.summary.score + plan.router!.summary.score) / 2));
  });

  it("feeds a lower WAN MTU back into VPS probing and honors missing kernel support", () => {
    const probe = createSimulatedProbe({ mtu: 1500, remote: { availableCongestion: ["cubic"], congestionControl: "cubic" } });
    const plan = analyzeDualSyncPlan({
      mode: "dual-sync", probe, routerSnapshot: { osFamily: "linux", wanMtu: 1360, mtuFixEnabled: false }
    });
    expect(plan.alignment).toMatchObject({ effectiveMtu: 1360, vpsMtuProbing: 2, routerMtuFix: false });
    expect(plan.alignment!.congestionPair).not.toContain("bbr");
    expect(settings(plan.vps!)["net.ipv4.tcp_mtu_probing"]).toBe("2");
    expect(settings(plan.vps!)["net.ipv4.tcp_congestion_control"]).toBeUndefined();
    expect(probe.pmtu!.mtu).toBe(1500);
    expect(settings(analyzeLinkAndPlan(probe))["net.ipv4.tcp_mtu_probing"]).toBe("1");
  });

  it("requires data for the selected devices instead of inventing measurements", () => {
    expect(() => analyzeDualSyncPlan({ mode: "dual-sync", routerSnapshot: n1Before })).toThrow(TypeError);
    expect(() => analyzeDualSyncPlan({ mode: "router-only" })).toThrow(TypeError);
    expect(() => buildTuningComparison({ mode: "vps-only", beforeVps: demo("vps-only").vps })).toThrow(TypeError);
  });
});

describe("before/after modal payloads", () => {
  const before = demo("dual-sync"), after = demo("dual-sync", true);
  const timestamp = "2026-01-01T01:05:00.000Z";
  const backups = { sshConfigBackup: "example/config.bak", vpsBackupDir: "example/vps", routerBackupDir: "example/n1" };
  function report(mode: TuningMode, a = before, b = after) {
    return buildTuningComparison({
      mode, beforeVps: a.vps, afterVps: b.vps, beforeRouter: a.router, afterRouter: b.router, backups, timestamp
    });
  }

  it("reports signed VPS deltas, packet loss in percentage points and observed BBR and swap", () => {
    const result = report("vps-only");
    expect(result.vpsDiff).toEqual(diffPlans(before.vps!, after.vps!));
    expect(result.vpsResolvedCount).toBe(result.vpsDiff!.resolvedFindings.length);
    expect(result.routerResolvedCount).toBe(0);
    expect(result.remainingFindings).toEqual(after.vps!.findings);
    expect(Object.fromEntries(result.metrics.map(row => [row.key, row.deltaText]))).toEqual({
      score: "+80", p50: "-148 ms", p95: "-183 ms", jitter: "-35 ms", loss: "-8 pp", mtu: "+42",
      vpsBbr: "cubic → bbr", vpsSwap: "+2048 MiB"
    });
    expect(result.metrics.every(row => row.improved === "better")).toBe(true);
  });

  it("shows only measured router values and never mistakes proposed UCI changes for applied changes", () => {
    const result = report("router-only");
    expect(result.vpsDiff).toBeUndefined();
    expect(result).toMatchObject({ routerResolvedCount: 8, vpsResolvedCount: 0, beforeScore: 40, afterScore: 100 });
    expect(result.resolvedFindings).toEqual(before.router!.findings);
    expect(result.remainingFindings).toEqual([]);
    expect(result.metrics.some(row => row.key === "p50")).toBe(false);
    expect(result.metrics).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "routerMtuFix", before: "0", after: "1", improved: "better" }),
      expect.objectContaining({ key: "routerRpFilter", before: "1", after: "0", improved: "better" }),
      expect.objectContaining({ key: "routerConntrack", after: "13200 / 65536", improved: "better" }),
      expect.objectContaining({ key: "routerQdisc", after: "fq_codel", improved: "better" }),
      expect.objectContaining({ key: "mtu", improved: "unchanged" })
    ]));
  });

  it("uses coordinator scores, distinct metric keys and bilingual summaries for both endpoints", () => {
    const result = report("dual-sync");
    expect(result).toMatchObject({
      mode: "dual-sync", timestamp, backups, beforeScore: before.combinedScore, afterScore: after.combinedScore,
      beforeGrade: before.combinedGrade, afterGrade: after.combinedGrade, scoreDelta: 70,
      routerResolvedCount: 8, vpsResolvedCount: 8
    });
    expect(result.resolvedFindings).toHaveLength(16);
    expect(result.remainingFindings.map(f => f.ruleId)).toEqual(["VS-MTU-001", "VS-OCI-001"]);
    expect(new Set(result.metrics.map(m => m.key)).size).toBe(result.metrics.length);
    for (const row of result.metrics) {
      expect(row.label).toBeTruthy();
      expect(row.labelZh).toMatch(/[\u4e00-\u9fff]/);
    }
    expect(result.summaryText).toContain("16 resolved");
    expect(result.summaryTextZh).toContain("已解决 16 项");
  });

  it("distinguishes regressions, unchanged settings and unknown measurements", () => {
    const reverse = report("dual-sync", after, before);
    expect(reverse.resolvedFindings).toEqual([]);
    expect(reverse.remainingFindings).toEqual([...before.vps!.findings, ...before.router!.findings]);
    expect(reverse.metrics.every(row => row.improved === "worse")).toBe(true);
    expect(report("dual-sync", before, before).metrics.every(row => row.improved === "unchanged")).toBe(true);
    const down = analyzeLinkAndPlan(createSimulatedProbe({ lossRate: 1 }));
    const result = buildTuningComparison({ mode: "vps-only", beforeVps: before.vps, afterVps: down });
    expect(result.backups).toEqual({});
    expect(Number.isFinite(Date.parse(result.timestamp))).toBe(true);
    expect(result.metrics.find(m => m.key === "p50")).toMatchObject({ after: "—", deltaText: "—", improved: "unchanged" });
    expect(JSON.stringify(result.metrics)).not.toMatch(/NaN|undefined|Infinity/);
  });

  it("does not report the fallback MTU as an improvement when probing is skipped", () => {
    const afterVps = analyzeLinkAndPlan(createSimulatedProbe({ pmtu: { status: "skipped", bottleneckRisk: "none" } }));
    const result = buildTuningComparison({ mode: "vps-only", beforeVps: before.vps, afterVps });
    expect(result.metrics.find(row => row.key === "mtu")).toMatchObject({
      before: "1450", after: "—", deltaText: "—", improved: "unchanged"
    });
  });

  it("keeps main-router filter changes and switches between fair queues neutral", () => {
    const result = buildTuningComparison({
      mode: "router-only",
      beforeRouter: analyzeRouterAndPlan({ ...main, defaultQdisc: "fq_codel" }),
      afterRouter: analyzeRouterAndPlan({ ...main, rpFilter: 0, defaultQdisc: "cake" })
    });
    expect(result.metrics.every(row => row.improved === "unchanged")).toBe(true);
  });
});

describe("router script safety", () => {
  it.each([
    "iptables -F", "true && /sbin/iptables -t nat --flush", "uci set network.lan.ipaddr=192.168.100.2",
    "uci -q set 'network.lan.ipaddr=192.168.100.2'", "uci delete network.lan", "passwd", "sudo /usr/bin/passwd"
  ])("rejects %s and reports the line without copying arguments", command => {
    expect(auditRouterScriptText("# generated\n" + command)).toMatchObject([
      { severity: "error", category: "router", evidence: "#2" }
    ]);
  });

  it("accepts the scoped plan, ignores comments, and checks every command in a chain", () => {
    const plan = analyzeRouterAndPlan(n1Before);
    const safe = plan.uciChanges.map(c => `uci set ${c.section}.${c.option}=${c.value}`).join("\n");
    expect(auditRouterScriptText(safe + "\n# iptables -F\nuci get network.lan.ipaddr")).toEqual([]);
    expect(auditRouterScriptText("uci delete network.lan && iptables -F; passwd")).toHaveLength(3);
  });

  it("tracks physical lines through continued commands and UCI options", () => {
    const script = ["# example", "iptables \\", " -F", "uci -q -c /etc/config set \\", " network.lan.ipaddr=192.168.100.2"];
    expect(auditRouterScriptText(script.join("\r\n")).map(item => item.evidence)).toEqual(["#2", "#4"]);
    const comments = ["true # comment \\", "passwd", "echo ' # label' && iptables -F"];
    expect(auditRouterScriptText(comments.join("\n")).map(item => item.evidence)).toEqual(["#2", "#3"]);
  });
});
