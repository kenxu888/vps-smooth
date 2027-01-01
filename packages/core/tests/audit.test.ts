import { describe, expect, it } from "vitest";
import {
  analyzeLinkAndPlan, auditSshConfigText, auditSysctlText, createSimulatedProbe, RULE_CATALOG, VPS_PROFILES,
  type AnalyzePlanOptions, type AuditFinding, type SimulatedProbeParams
} from "../src/index.js";

function analyze(params: SimulatedProbeParams = {}, options: AnalyzePlanOptions = {}) {
  return analyzeLinkAndPlan(createSimulatedProbe(params), { profileId: "generic-4g", ...options });
}

const ids = (findings: AuditFinding[]) => findings.map(item => item.ruleId);
const severity = (params: SimulatedProbeParams, id: string) => analyze(params).findings.find(f => f.ruleId === id)?.severity;

describe("bilingual audit catalog", () => {
  it("exercises every rule by ID, severity and category", () => {
    const bad = analyze({
      rttMs: 330, jitterMs: 64, lossRate: 0.1, ipv6: { rttMs: 440 }, mtu: 1360, bannerDelayMs: 801,
      remote: {
        isOci: true, ramMb: 1024, swapMb: 0, diskTotalGb: 47, diskUsedPct: 80,
        hasIptablesReject: true, congestionControl: "cubic", passwordAuthEnabled: true, rootLoginPolicy: "yes", mtuProbing: 0
      }
    }, { profileId: "oci-amd-micro", clientOs: "windows" });
    const failed = analyze({ lossRate: 1, ipv6: { lossRate: 1 } });
    const blocked = analyze({ pmtu: { status: "icmp-blocked", bottleneckRisk: "none" } });
    const findings = [...bad.findings, ...failed.findings, ...blocked.findings];
    const expected = {
      "VS-NET-001": "error/latency", "VS-NET-002": "error/stability", "VS-NET-003": "error/stability",
      "VS-NET-004": "error/stability", "VS-NET-005": "info/latency", "VS-MTU-001": "error/mtu",
      "VS-MTU-002": "info/mtu", "VS-SSH-001": "warning/ssh", "VS-SSH-002": "info/ssh", "VS-SSH-003": "warning/ssh",
      "VS-OCI-001": "warning/oci", "VS-OCI-002": "warning/oci", "VS-OCI-003": "warning/oci",
      "VS-OCI-004": "warning/oci", "VS-OCI-005": "warning/oci", "VS-SEC-001": "error/security",
      "VS-SEC-002": "warning/security", "VS-SEC-003": "warning/security"
    };
    const vpsRules = RULE_CATALOG.filter(rule => rule.category !== "router");
    expect(vpsRules).toHaveLength(18);
    expect(vpsRules.map(f => f.ruleId).sort()).toEqual(Object.keys(expected).sort());
    expect(Object.fromEntries(findings.map(f => [f.ruleId, f.severity + "/" + f.category]))).toEqual(expected);
    for (const rule of [...RULE_CATALOG, ...findings]) {
      for (const key of ["title", "message", "recommendation"] as const) {
        expect(rule[key]).toMatch(/[a-z]/i);
        expect(rule[`${key}Zh` as const]).toMatch(/[\u4e00-\u9fff]/);
      }
    }
    expect(bad.summary).toMatchObject({ errorCount: 5, warningCount: 9, infoCount: 2, score: 0, grade: "F" });
    expect(failed.summary).toMatchObject({ preferredFamily: "none", score: 0, grade: "F", lossRate: 1, bdpBytes: 0 });
    expect(failed.summary.effectiveRttMs).toBeUndefined();
    expect(ids(blocked.findings)).toEqual(["VS-MTU-002"]);
  });

  it.each([
    ["VS-NET-001", { rttMs: 180 }, { rttMs: 300 }, { rttMs: 301 }],
    ["VS-NET-002", { jitterMs: 20 }, { jitterMs: 50 }, { jitterMs: 51 }],
    ["VS-NET-003", { lossRate: 0 }, { lossRate: 0.09 }, { lossRate: 0.1 }],
    ["VS-MTU-001", { mtu: 1500 }, { mtu: 1400 }, { mtu: 1399 }]
  ] as const)("checks both severity boundaries for %s", (id, clean, warning, error) => {
    expect(severity(clean, id)).toBeUndefined();
    expect(severity(warning, id)).toBe("warning");
    expect(severity(error, id)).toBe("error");
  });

  it("reports the MTU class and requires measured constraints before warning about disabled probing", () => {
    for (const [mtu, risk] of [[1492, "PPPoE"], [1450, "tunnel"], [1300, "severe"]] as const) {
      const plan = analyze({ mtu, remote: { mtuProbing: 0 } });
      expect(plan.findings[0]?.evidence).toContain(risk);
      expect(ids(plan.findings)).toContain("VS-SEC-003");
    }
    const skipped = analyze({ pmtu: { status: "skipped", mtu: 1400, bottleneckRisk: "none" }, remote: { mtuProbing: 0 } });
    expect(skipped.findings).toEqual([]);
    expect(skipped.summary.effectiveMtu).toBe(1500);
  });

  it("uses only the preferred stack for the link score and pins either direction of asymmetry", () => {
    for (const [v4, v6, af] of [[45, 160, "inet"], [160, 45, "inet6"]] as const) {
      const plan = analyze({ rttMs: v4, ipv6: { rttMs: v6 } });
      expect(ids(plan.findings)).toEqual(["VS-NET-005"]);
      expect(plan.sshClient.addressFamily).toBe(af);
      expect(plan.summary.score).toBe(100);
    }
    const partial = analyze({ lossRate: 1, ipv6: { lossRate: 0 } });
    expect(partial.findings).toEqual([]);
    expect(partial.summary.preferredFamily).toBe(6);
    expect(analyze({ ipv6: { rttMs: 59 } }).findings).toEqual([]);
  });

  it("measures banner delay from TCP connect and warns about NAT on unstable paths", () => {
    expect(analyze({ bannerDelayMs: 800 }).findings).toEqual([]);
    const slow = analyze({ bannerDelayMs: 801 }).findings[0];
    expect(slow?.recommendation).toContain("UseDNS no");
    expect(slow?.recommendation).toContain("GSSAPIAuthentication no");
    expect(severity({ lossRate: 0.049, sampleCount: 1000 }, "VS-SSH-003")).toBeUndefined();
    expect(severity({ lossRate: 0.05 }, "VS-SSH-003")).toBe("warning");
  });

  it("distinguishes absent observations, actual thresholds and an explicit negative firewall check", () => {
    expect(analyze({ remote: {
      ramMb: 2049, swapMb: 0, diskTotalGb: 47, journalUsedMb: 499, diskUsedPct: 79,
      congestionControl: "bbr", rootLoginPolicy: "prohibit-password", passwordAuthEnabled: false
    } }).findings).toEqual([]);
    expect(ids(analyze({ remote: { ramMb: 2048, swapMb: 0 } }).findings)).toEqual(["VS-OCI-002"]);
    expect(severity({ remote: { diskTotalGb: 47, journalUsedMb: 500 } }, "VS-OCI-005")).toBe("warning");
    expect(severity({ remote: { diskTotalGb: 200, journalUsedMb: 500 } }, "VS-OCI-005")).toBeUndefined();
    expect(analyze({ remote: { hasIptablesReject: false } }, { profileId: "oci-arm-a1-max" }).findings).toEqual([]);
  });

  it("uses measured RAM for memory advice between profile sizes", () => {
    const plan = analyzeLinkAndPlan(createSimulatedProbe({ remote: { ramMb: 2048, swapMb: 0 } }));
    expect(ids(plan.findings)).toEqual(["VS-OCI-002"]);
    expect(plan.memory.zramMb).toBe(1024);
  });
});

describe("score and planning integration", () => {
  it.each([
    [{}, 100, "A"],
    [{ rttMs: 200, mtu: 1492 }, 80, "B"],
    [{ rttMs: 301 }, 75, "C"],
    [{ rttMs: 301, mtu: 1450 }, 65, "D"],
    [{ rttMs: 301, lossRate: 0.1 }, 40, "F"]
  ] as const)("grades %o as %s points", (params, score, grade) => {
    expect(analyze(params).summary).toMatchObject({ score, grade });
  });

  it("filters ignored findings before computing counts and dimension scores", () => {
    const plan = analyze({ rttMs: 250, mtu: 1492 }, { ignoreRules: ["VS-NET-001"], bandwidthMbps: 100 });
    expect(plan.summary).toMatchObject({ score: 90, warningCount: 1, bdpBytes: 3125000 });
    expect(plan.summary.dimensionScores).toHaveLength(6);
    expect(plan.summary.dimensionScores).toContainEqual({ category: "latency", score: 100, findingCount: 0 });
    expect(plan.summary.dimensionScores).toContainEqual({ category: "mtu", score: 90, findingCount: 1 });
    expect(analyze({ lossRate: 1 }, { ignoreRules: ["VS-NET-003", "VS-NET-004"] }).summary.score).toBe(0);
  });

  it("preserves the active SSH port and filters invalid or repeated requested ports without mutating input", () => {
    const probe = createSimulatedProbe({ port: 2222, remote: { isOci: true, ramMb: 1024, sshPort: 22 } });
    const before = JSON.stringify(probe);
    const plan = analyzeLinkAndPlan(probe, { openPorts: [443, 22, 443, -1, 0, 65536, 22.4, 80] });
    expect(plan.profile.id).toBe("oci-amd-micro");
    expect(plan.sshClient.port).toBe(2222);
    expect(plan.firewall).toMatchObject({
      sshPort: 22, preserveActiveSsh: true, openPorts: [22, 443, 80], useSafeIptablesRule: true, isOciUbuntuQuirk: true
    });
    expect(plan.firewall.neverFlushWarning).toMatch(/never flush/i);
    expect(JSON.stringify(probe)).toBe(before);
  });
});

describe("static configuration audits", () => {
  it("flags oversized and malformed limits, follows final assignments and accepts generated plans", () => {
    const source = [
      "# net.core.rmem_max = 100000000", "net.core.rmem_max = 33554432",
      "net/core/wmem_max=16777216", "net.core.wmem_max = 8388608 # last value wins",
      "net.ipv4.tcp_wmem = 4096 2048 1000000", "net.ipv4.tcp_congestion_control = cubic",
      "net.ipv4.tcp_mtu_probing = 0"
    ].join("\r\n");
    const result = auditSysctlText(source, "generic-1g");
    expect(ids(result)).toEqual(["VS-OCI-001", "VS-OCI-001", "VS-OCI-004", "VS-SEC-003"]);
    expect(result[0]?.evidence).toContain("net.core.rmem_max");
    expect(auditSysctlText("net.core.rmem_max = 16777216", "generic-4g")).toEqual([]);
    expect(auditSysctlText("net.core.rmem_max=2097152\nnet.ipv4.tcp_rmem=4096 16384 4194304", "generic-4g"))
      .toHaveLength(1);
    for (const { id } of VPS_PROFILES) {
      const plan = analyze({ rttMs: 350 }, { profileId: id, bandwidthMbps: 5000 });
      const generated = plan.sysctl.map(item => item.key + " = " + item.value).join("\n");
      expect(auditSysctlText(generated, id)).toEqual([]);
    }
  });

  it.each(["iptables -F", "sudo iptables -t filter --flush INPUT", "true && /sbin/ip6tables -F"])(
    "detects dangerous flush in %s", script => {
      expect(auditSysctlText(script, "oci-amd-micro")).toMatchObject([{ severity: "error", ruleId: "VS-OCI-003" }]);
    });
  it("ignores comments and safe allow rules", () => {
    expect(auditSysctlText("# iptables -F\niptables -I INPUT -p tcp --dport 22 -j ACCEPT", "oci-amd-micro")).toEqual([]);
  });

  it("audits missing or ineffective keepalives per SSH block and flags Windows multiplexing", () => {
    const ssh = "Host seoul\n  ControlMaster auto\n  ControlPersist 10m\n  ServerAliveInterval 15\nHost tokyo\n  Port 22";
    expect(ids(auditSshConfigText(ssh, "windows"))).toEqual(["VS-SSH-002", "VS-SSH-003"]);
    expect(ids(auditSshConfigText(ssh, "macos"))).toEqual(["VS-SSH-003"]);
    expect(auditSshConfigText("serveraliveinterval=30\n" + ssh, "linux")).toEqual([]);
    expect(auditSshConfigText("Host *\n ControlMaster no\n ServerAliveInterval = 15", "windows")).toEqual([]);
    for (const content of ["", "# ServerAliveInterval 30", "ServerAliveInterval 0", "ServerAliveInterval 120"]) {
      expect(ids(auditSshConfigText(content, "linux"))).toEqual(["VS-SSH-003"]);
    }
  });

  it("respects first-value semantics for wildcard defaults and OpenSSH time units", () => {
    const host = "Host seoul\n Port 22\n";
    const defaults = "Host *\n ServerAliveInterval 30s\n";
    expect(auditSshConfigText(host + defaults, "linux")).toEqual([]);
    expect(auditSshConfigText(defaults + host + " ServerAliveInterval 0", "linux")).toEqual([]);
    expect(auditSshConfigText(host + " ServerAliveInterval 0\n" + defaults, "linux")).toHaveLength(1);
    expect(auditSshConfigText("ServerAliveInterval 1m", "linux")).toEqual([]);
    expect(auditSshConfigText("ServerAliveInterval 1m1s", "linux")).toHaveLength(1);
  });
});
