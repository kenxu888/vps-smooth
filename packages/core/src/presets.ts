import type {
  AnalyzePlanOptions, HostProbeReport, PmtuProbe, RemoteSystemSnapshot, RouterProfileId, RouterSystemSnapshot,
  StackStats, TcpProbeSample
} from "./types.js";
import { choosePreferredFamily, computeStackStats } from "./scoring.js";
import { CORE_VERSION } from "./version.js";

export interface SimulatedStack {
  rttMs?: number;
  jitterMs?: number;
  lossRate?: number;
  sampleCount?: number;
}

export interface SimulatedProbeParams extends SimulatedStack {
  host?: string;
  port?: number;
  label?: string;
  timestamp?: string;
  /** Top-level timing options supply defaults for both stacks. */
  ipv4?: SimulatedStack | false;
  ipv6?: SimulatedStack;
  mtu?: number;
  pmtu?: PmtuProbe;
  bannerDelayMs?: number;
  remote?: RemoteSystemSnapshot;
}

export interface PresetScenario {
  id: "oci-seoul-amd-pppoe" | "oci-sanjose-arm-dualstack" | "oci-multi-region" | "oci-before-after";
  label: string;
  labelZh: string;
  description: string;
  descriptionZh: string;
  reports: HostProbeReport[];
  options: AnalyzePlanOptions;
}

function simulateStack(family: 4 | 6, params: SimulatedStack): StackStats {
  const { rttMs = 60, jitterMs = 4, lossRate = 0, sampleCount = 100 } = params;
  if (![rttMs, jitterMs, lossRate].every(Number.isFinite) || rttMs < 0 || jitterMs < 0 ||
      lossRate < 0 || lossRate > 1 || !Number.isInteger(sampleCount) || sampleCount < 1 || sampleCount > 1000) {
    throw new RangeError("Expected nonnegative timings, loss in [0, 1] and 1–1000 samples");
  }
  const failed = Math.round(sampleCount * lossRate);
  const samples: TcpProbeSample[] = [];
  // A repeating cycle preserves the requested median and consecutive deltas.
  const cycle = [rttMs, rttMs + jitterMs, rttMs, Math.max(0, rttMs - jitterMs)];
  let successes = 0;
  for (let seq = 1; seq <= sampleCount; seq++) {
    if (Math.floor(seq * failed / sampleCount) > Math.floor((seq - 1) * failed / sampleCount)) {
      samples.push({ seq, ok: false, error: "timeout" });
    } else {
      samples.push({ seq, ok: true, rttMs: cycle[successes++ % cycle.length] });
    }
  }
  return computeStackStats(family, samples, family === 4 ? "198.51.100.24" : "2001:db8::24");
}

export function createSimulatedProbe(params: SimulatedProbeParams = {}): HostProbeReport {
  const ipv4 = params.ipv4 === false ? undefined : simulateStack(4, { ...params, ...params.ipv4 });
  const ipv6 = params.ipv6 ? simulateStack(6, { ...params, ...params.ipv6 }) : undefined;
  const preferredFamily = choosePreferredFamily(ipv4, ipv6);
  const tcpConnectMs = (preferredFamily === 6 ? ipv6 : ipv4)?.p50Ms;
  const bannerMs = (tcpConnectMs ?? 0) + (params.bannerDelayMs ?? 80);
  const mtu = params.mtu ?? 1500;
  const pmtu: PmtuProbe = params.pmtu ?? {
    status: "measured", mtu, mss: mtu - (preferredFamily === 6 ? 60 : 40),
    bottleneckRisk: mtu < 1400 ? "severe" : mtu <= 1450 ? "tunnel" : mtu <= 1492 ? "pppoe" : "none"
  };
  return {
    version: CORE_VERSION, timestamp: params.timestamp ?? "2026-01-01T00:00:00.000Z",
    host: params.host ?? "simulated.example.invalid", label: params.label, port: params.port ?? 22,
    ipv4, ipv6, preferredFamily, pmtu, remote: params.remote,
    sshBanner: preferredFamily === "none" ? { reachable: false, error: "timeout" } : {
      reachable: true, tcpConnectMs, bannerMs, totalMs: bannerMs, protocolVersion: "2.0", software: "OpenSSH"
    }
  };
}

const micro: RemoteSystemSnapshot = {
  arch: "x86_64", isOci: true, ramMb: 1024, diskTotalGb: 47, swapMb: 0,
  congestionControl: "cubic", hasIptablesReject: true, mtuProbing: 0
};
const arm: RemoteSystemSnapshot = {
  arch: "aarch64", isOci: true, ramMb: 24576, diskTotalGb: 47,
  congestionControl: "bbr", hasIptablesReject: false, mtuProbing: 1
};
const seoul = "seoul-amd.example.invalid";

export const PRESET_SCENARIOS: readonly PresetScenario[] = [
  {
    id: "oci-seoul-amd-pppoe", label: "Seoul AMD Micro", labelZh: "首尔 AMD 微型实例",
    description: "A 1 GB host behind a PPPoE path with occasional loss.",
    descriptionZh: "1 GB 主机经过 PPPoE 链路，偶有丢包。",
    reports: [createSimulatedProbe({
      host: seoul, rttMs: 52, jitterMs: 12, lossRate: 0.02, mtu: 1492, remote: { ...micro }
    })],
    options: { profileId: "oci-amd-micro", clientOs: "windows" }
  },
  {
    id: "oci-sanjose-arm-dualstack", label: "San Jose A1 dual stack", labelZh: "圣何塞 A1 双栈",
    description: "An A1 instance with a faster transpacific IPv6 path.",
    descriptionZh: "A1 实例的跨太平洋 IPv6 路径时延更低。",
    reports: [createSimulatedProbe({
      host: "sanjose-arm.example.invalid", rttMs: 235, jitterMs: 28,
      ipv6: { rttMs: 158, jitterMs: 6 }, remote: { ...arm }
    })],
    options: { profileId: "oci-arm-a1-max", clientOs: "macos", bandwidthMbps: 2000 }
  },
  {
    id: "oci-multi-region", label: "OCI region comparison", labelZh: "OCI 跨区域比较",
    description: "Compare equivalent A1 hosts in three regions.",
    descriptionZh: "对比三个区域配置一致的 A1 主机。",
    reports: [
      createSimulatedProbe({ host: "tokyo-arm.example.invalid", rttMs: 72, jitterMs: 9, remote: { ...arm } }),
      createSimulatedProbe({ host: "seoul-arm.example.invalid", rttMs: 48, jitterMs: 4, remote: { ...arm } }),
      createSimulatedProbe({ host: "phoenix-arm.example.invalid", rttMs: 196, lossRate: 0.05, remote: { ...arm } })
    ],
    options: { profileId: "oci-arm-a1-max" }
  },
  {
    id: "oci-before-after", label: "Before and after", labelZh: "优化前后",
    description: "Compare two measurements after a route change and host tuning.",
    descriptionZh: "比较更换路由和调整主机参数前后的两次测量。",
    reports: [
      createSimulatedProbe({ host: seoul, rttMs: 214, jitterMs: 40, lossRate: 0.08, mtu: 1450, remote: { ...micro } }),
      createSimulatedProbe({
        host: seoul, rttMs: 66, jitterMs: 5, mtu: 1492, timestamp: "2026-01-01T01:00:00.000Z",
        remote: { ...micro, swapMb: 2048, congestionControl: "bbr", mtuProbing: 1, hasIptablesReject: false }
      })
    ],
    options: { profileId: "oci-amd-micro" }
  }
];

export interface RouterPreset {
  id: string;
  label: string;
  labelZh: string;
  profileId: RouterProfileId;
  snapshot: RouterSystemSnapshot;
}

// Pair these measurements with the corresponding reports in oci-before-after (Seoul AMD Micro).
function n1(tuned: boolean): RouterSystemSnapshot {
  return {
    osFamily: "openwrt", distro: "OpenWrt 23.05", arch: "aarch64", kernel: "6.1",
    ramMb: 2048, cpuCores: 4, sshDaemon: "dropbear", isSideRouter: true, lanIface: "br-lan", wanMtu: 1492,
    availableCongestion: ["reno", "cubic", "bbr"], congestionControl: tuned ? "bbr" : "cubic",
    availableQdiscs: ["pfifo_fast", "fq_codel", "fq"], defaultQdisc: tuned ? "fq_codel" : "pfifo_fast",
    rpFilter: tuned ? 0 : 1, acceptRedirects: tuned ? 0 : 1, mtuFixEnabled: tuned,
    conntrackMax: tuned ? 65536 : 16384, conntrackCount: 13200, conntrackTcpEstablished: tuned ? 7200 : 300,
    flowOffloading: 0, packetSteering: tuned
  };
}

export const ROUTER_PRESETS: readonly RouterPreset[] = [
  {
    id: "openwrt-n1-before", label: "Phicomm N1 · Before tuning", labelZh: "斐讯 N1 旁路由 · 优化前",
    profileId: "openwrt-arm-side", snapshot: n1(false)
  },
  {
    id: "openwrt-n1-after", label: "Phicomm N1 · After tuning", labelZh: "斐讯 N1 旁路由 · 优化后",
    profileId: "openwrt-arm-side", snapshot: n1(true)
  }
];
