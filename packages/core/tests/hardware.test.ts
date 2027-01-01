import { describe, expect, expectTypeOf, it } from "vitest";
import {
  analyzeDualSyncPlan, analyzeLinkAndPlan, analyzeRouterAndPlan, formatLinkSpeed, formatUptime,
  PRESET_SCENARIOS, ROUTER_PRESETS, type LinkDuplex, type LinkState,
  type RemoteSystemSnapshot, type RouterSystemSnapshot
} from "../src/index.js";

describe("formatUptime", () => {
  it.each([
    [0, "0 秒", "0s"],
    [59.9, "59 秒", "59s"],
    [60, "1 分钟", "1m"],
    [18 * 60 + 59, "18 分钟", "18m"],
    [3600, "1 小时", "1h"],
    [5 * 3600 + 12 * 60 + 5, "5 小时 12 分钟", "5h 12m"],
    [86400, "1 天", "1d"],
    [14 * 86400 + 6 * 3600 + 120, "14 天 6 小时", "14d 6h"]
  ] as const)("formats %s seconds in both locales", (seconds, zh, en) => {
    expect(formatUptime(seconds)).toBe(zh);
    expect(formatUptime(seconds, "zh")).toBe(zh);
    expect(formatUptime(seconds, "en")).toBe(en);
  });

  it.each([undefined, -1, NaN, Infinity, -Infinity])("shows a dash for %s", seconds => {
    expect(formatUptime(seconds, "zh")).toBe("—");
    expect(formatUptime(seconds, "en")).toBe("—");
  });
});

describe("formatLinkSpeed", () => {
  it.each([
    [100, "half", "100 Mbps · 半双工", "100 Mbps · Half duplex"],
    [1000, "full", "1 Gbps (1000 Mbps) · 全双工", "1 Gbps (1000 Mbps) · Full duplex"],
    [2500, "unknown", "2.5 Gbps (2500 Mbps)", "2.5 Gbps (2500 Mbps)"],
    [10000, undefined, "10 Gbps", "10 Gbps"]
  ] as const)("prefers a reported %s Mbps link over the driver fallback", (speed, duplex, zh, en) => {
    expect(formatLinkSpeed(speed, duplex, "virtio_net")).toBe(zh);
    expect(formatLinkSpeed(speed, duplex, "virtio_net", "zh")).toBe(zh);
    expect(formatLinkSpeed(speed, duplex, "virtio_net", "en")).toBe(en);
  });

  it.each(["virtio_net", "vif", "veth", "hv_netvsc", "vmxnet3", "ena", "gve"])(
    "identifies %s when speed is unavailable", driver => {
      expect(formatLinkSpeed(undefined, "full", driver, "zh")).toBe("虚拟网卡（云平台动态分配）");
      expect(formatLinkSpeed(undefined, "full", driver, "en")).toBe("Virtual NIC (hypervisor-managed)");
    }
  );

  it.each([
    [undefined, undefined], [undefined, "igb"], [0, "ena"], [-1, "virtio_net"], [NaN, "igb"], [Infinity, "igb"]
  ] as const)("marks speed %s on %s as unreported", (speed, driver) => {
    expect(formatLinkSpeed(speed, "half", driver, "zh")).toBe("未上报");
    expect(formatLinkSpeed(speed, "half", driver, "en")).toBe("Not reported");
  });
});

describe("read-only hardware snapshots", () => {
  const baseProbe = PRESET_SCENARIOS.find(item => item.id === "oci-seoul-amd-pppoe")!.reports[0]!;
  const baseRouter = ROUTER_PRESETS.find(item => item.id === "openwrt-n1-before")!.snapshot;
  const remote: RemoteSystemSnapshot = {
    ...baseProbe.remote, distro: "Ubuntu", hostname: "vps", cpuModel: "AMD EPYC", cpuCores: 2,
    loadAvg: "0.42 0.34 0.21", uptimeSec: 12345, ramUsedMb: 512, swapUsedMb: 0,
    diskUsedGb: 17, diskAvailGb: 30, netIface: "ens3", linkSpeedMbps: 10000, linkDuplex: "full",
    linkState: "up", nicDriver: "virtio_net", netMtu: 9000, ipv4Addr: "198.51.100.24",
    ipv6Addr: "2001:db8::24", gatewayIp: "198.51.100.1", firewallBackend: "ufw", sshDaemon: "openssh"
  };
  const probe = { ...baseProbe, remote };
  const routerSnapshot: RouterSystemSnapshot = {
    ...baseRouter, hostname: "router", cpuModel: "Cortex-A53", loadAvg: "0.10 0.15 0.12", uptimeSec: 3600,
    ramUsedMb: 768, swapMb: 256, swapUsedMb: 16, diskTotalMb: 128, diskUsedMb: 96, diskAvailMb: 32,
    diskUsedPct: 75, overlayAvailMb: 24, netIface: "eth0", linkSpeedMbps: 1000, linkDuplex: "half",
    linkState: "down", nicDriver: "stmmac", lanIp: "192.0.2.2", wanIp: "203.0.113.2",
    gatewayIp: "203.0.113.1", firewallBackend: "fw4-nftables"
  };

  it("uses the same optional link types on both devices", () => {
    expectTypeOf<LinkDuplex>().toEqualTypeOf<"full" | "half" | "unknown">();
    expectTypeOf<LinkState>().toEqualTypeOf<"up" | "down" | "unknown">();
    expectTypeOf(remote.linkDuplex).toEqualTypeOf<LinkDuplex | undefined>();
    expectTypeOf(remote.linkState).toEqualTypeOf<LinkState | undefined>();
    expectTypeOf(routerSnapshot.linkDuplex).toEqualTypeOf<LinkDuplex | undefined>();
    expectTypeOf(routerSnapshot.linkState).toEqualTypeOf<LinkState | undefined>();
  });

  it("preserves the VPS snapshot without changing findings, scores or settings", () => {
    expect(analyzeLinkAndPlan(probe)).toEqual({ ...analyzeLinkAndPlan(baseProbe), probe });
  });

  it("preserves the router snapshot without changing findings, scores or settings", () => {
    expect(analyzeRouterAndPlan(routerSnapshot)).toEqual({ ...analyzeRouterAndPlan(baseRouter), snapshot: routerSnapshot });
  });

  it("keeps both snapshots without changing dual-sync scoring or alignment", () => {
    const baseline = analyzeDualSyncPlan({ mode: "dual-sync", probe: baseProbe, routerSnapshot: baseRouter });
    expect(analyzeDualSyncPlan({ mode: "dual-sync", probe, routerSnapshot })).toEqual({
      ...baseline, vps: { ...baseline.vps, probe }, router: { ...baseline.router, snapshot: routerSnapshot }
    });
  });
});
