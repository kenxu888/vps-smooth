import { describe, expect, it } from "vitest";
import {
  computeMemoryPlan, computeSshClientPlan, computeSysctlPlan, createSimulatedProbe, getVpsProfile,
  type SimulatedProbeParams, type VpsProfileId
} from "../src/index.js";

const mib = 1024 ** 2;

function sysctl(id: VpsProfileId, bandwidth: number, params: SimulatedProbeParams) {
  const plan = computeSysctlPlan(createSimulatedProbe(params), getVpsProfile(id), bandwidth);
  expect(new Set(plan.map(p => p.key)).size).toBe(plan.length);
  for (const p of plan) {
    expect(p.reason).toBeTruthy();
    expect(p.reasonZh).toMatch(/[\u4e00-\u9fff]/);
  }
  return Object.fromEntries(plan.map(p => [p.key, p.value]));
}

describe("adaptive kernel settings", () => {
  it.each([
    ["oci-amd-micro", 8], ["generic-1g", 8], ["generic-4g", 16],
    ["generic-8g-plus", 32], ["oci-arm-a1-small", 32], ["oci-arm-a1-max", 64]
  ] as const)("caps both directions and TCP triples on %s", (id, limit) => {
    const config = sysctl(id, 10000, { rttMs: 500 });
    for (const direction of ["rmem", "wmem"]) {
      const max = Number(config["net.core." + direction + "_max"]);
      expect(max).toBe(limit * mib);
      const triple = config["net.ipv4.tcp_" + direction]!.split(" ").map(Number);
      expect(triple).toHaveLength(3);
      expect(triple[0]).toBeGreaterThan(0);
      expect(triple[0]).toBeLessThanOrEqual(triple[1]!);
      expect(triple[1]).toBeLessThanOrEqual(triple[2]!);
      expect(triple[2]).toBe(max);
    }
  });

  it("uses a 2 MiB floor and rounds twice the measured BDP up to a power of two", () => {
    expect(sysctl("oci-amd-micro", 50, { rttMs: 45 })["net.core.rmem_max"]).toBe(String(2 * mib));
    expect(sysctl("generic-4g", 100, { rttMs: 120 })["net.core.rmem_max"]).toBe(String(4 * mib));
    expect(sysctl("oci-arm-a1-max", 1000, { rttMs: 168 })["net.core.wmem_max"]).toBe(String(64 * mib));
    expect(sysctl("oci-arm-a1-max", 1000, { rttMs: 240, ipv6: { rttMs: 60 } })["net.core.wmem_max"])
      .toBe(String(16 * mib));
    expect(sysctl("oci-amd-micro", 1000, { lossRate: 1 })["net.core.wmem_max"]).toBe(String(4 * mib));
  });

  it("respects smaller measured RAM even when given an oversized profile", () => {
    const config = sysctl("oci-arm-a1-max", 4000, { rttMs: 200, remote: { ramMb: 1000 } });
    expect(config).toMatchObject({
      "net.core.rmem_max": "8388608", "net.core.wmem_max": "8388608",
      "net.core.somaxconn": "1024", "net.ipv4.tcp_max_syn_backlog": "1024", "vm.swappiness": "30"
    });
  });

  it("recommends fq, BBR, warm connections and safe probing even when ICMP is blocked", () => {
    const config = sysctl("oci-arm-a1-max", 4000, { pmtu: { status: "icmp-blocked", bottleneckRisk: "none" } });
    expect(config).toMatchObject({
      "net.core.default_qdisc": "fq", "net.ipv4.tcp_congestion_control": "bbr",
      "net.ipv4.tcp_slow_start_after_idle": "0", "net.ipv4.tcp_fastopen": "3",
      "net.ipv4.tcp_mtu_probing": "1", "vm.swappiness": "10", "net.core.somaxconn": "4096"
    });
    for (const mtu of [1500, 1492, 1450, 1400, 1399, 1280]) {
      expect(sysctl("generic-4g", 200, { mtu })["net.ipv4.tcp_mtu_probing"]).toBe(mtu < 1400 ? "2" : "1");
    }
    expect(sysctl("generic-4g", 200, { pmtu: { status: "error", bottleneckRisk: "severe" } })
      ["net.ipv4.tcp_mtu_probing"]).toBe("2");
  });

  it.each([{ jitterMs: 25 }, { lossRate: 0.05 }])("tightens all keepalive settings at %o", params => {
    const normal = sysctl("generic-4g", 100, { jitterMs: 24, lossRate: 0.04 });
    const unstable = sysctl("generic-4g", 100, params);
    for (const suffix of ["time", "intvl", "probes"]) {
      const key = "net.ipv4.tcp_keepalive_" + suffix;
      expect(Number(unstable[key])).toBeLessThan(Number(normal[key]));
    }
  });
});

describe("memory and SSH client planning", () => {
  it("budgets zram, swap and journald for small hosts without duplicating sufficient swap", () => {
    const micro = getVpsProfile("oci-amd-micro");
    expect(computeMemoryPlan(micro)).toMatchObject({
      enableZram: true, zramMb: 512, enableSwapfile: true, swapfileMb: 2048,
      swappiness: 30, journalMaxUseMb: 128
    });
    expect(computeMemoryPlan(micro, { swapMb: 2048 }).enableSwapfile).toBe(false);
    expect(computeMemoryPlan(getVpsProfile("generic-4g"), { ramMb: 2048, swapMb: 0 }))
      .toMatchObject({ zramMb: 1024, enableSwapfile: true, journalMaxUseMb: 128 });
    for (const id of ["oci-arm-a1-small", "oci-arm-a1-max"] as const) {
      expect(computeMemoryPlan(getVpsProfile(id))).toMatchObject({
        enableZram: false, zramMb: 0, enableSwapfile: false, swapfileMb: 0, swappiness: 10, journalMaxUseMb: 256
      });
    }
  });

  it("explains Windows limitations and preserves explicit client settings", () => {
    const probe = createSimulatedProbe({ port: 2222, lossRate: 0.05 });
    const client = computeSshClientPlan(probe, {
      clientOs: "windows", sshAlias: "seoul", sshUser: "ubuntu", proxyJump: "relay.example.invalid"
    });
    expect(client).toMatchObject({
      port: 2222, hostAlias: "seoul", user: "ubuntu", proxyJump: "relay.example.invalid",
      controlMaster: false, addressFamily: "inet", ipQos: "cs0", compression: false,
      tcpKeepAlive: true, serverAliveInterval: 15, serverAliveCountMax: 4
    });
    expect(client.notes.some(note => note.message.includes("Unix socket") && note.messageZh.includes("套接字"))).toBe(true);
  });

  it.each(["macos", "linux"] as const)("uses multiplexing on %s and adapts to the preferred route", clientOs => {
    const stable = computeSshClientPlan(createSimulatedProbe({ rttMs: 200, ipv6: { rttMs: 70 } }), { clientOs });
    expect(stable).toMatchObject({
      controlMaster: true, addressFamily: "inet6", serverAliveInterval: 30, serverAliveCountMax: 3
    });
    const slow = createSimulatedProbe({ rttMs: 350, jitterMs: 40 });
    const plan = computeSshClientPlan(slow, { clientOs, bandwidthMbps: 10 });
    expect(plan.connectTimeout).toBeGreaterThan(stable.connectTimeout);
    expect(plan.compression).toBe(true);
    expect(computeSshClientPlan(slow, { bandwidthMbps: 100 }).compression).toBe(false);
    expect(computeSshClientPlan(createSimulatedProbe(), { bandwidthMbps: 10 }).compression).toBe(false);
    expect(computeSshClientPlan(createSimulatedProbe({ lossRate: 1 })).addressFamily).toBe("any");
  });
});
