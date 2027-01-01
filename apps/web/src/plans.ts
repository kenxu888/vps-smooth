import {
  PRESET_SCENARIOS, ROUTER_PRESETS, analyzeDualSyncPlan, buildTuningComparison, evaluateConnectivityVerification,
  getRouterProfile, type ConnectivityCheckItem, type RouterSystemSnapshot, type TuningMode
} from "@vps-smooth/core";
import { active, dualFile, extraPorts, files, routerFiles, type Device, type State } from "./state.js";

export function devices(mode: TuningMode): Device[] {
  return mode === "dual-sync" ? ["vps", "router"] : [mode === "vps-only" ? "vps" : "router"];
}

export function fileTabs(mode: TuningMode): Record<string, string> {
  if (mode === "vps-only") return files;
  if (mode === "router-only") return routerFiles;
  const { applyScript, rollbackScript, sysctlConf } = files;
  return { applyScript, rollbackScript, sysctlConf, ...routerFiles, ...dualFile };
}

// Adapt the paired N1 measurements to each demo profile without inventing UCI support on Linux.
function demoRouter(s: State, tuned: boolean): RouterSystemSnapshot {
  const preset = ROUTER_PRESETS[tuned ? 1 : 0]!.snapshot;
  const profile = getRouterProfile(s.routerProfile);
  if (profile.role === "side-router") return preset;
  const linux = profile.osFamily === "linux";
  return {
    ...preset, osFamily: profile.osFamily, isSideRouter: false, arch: "x86_64",
    distro: linux ? "Linux" : "ImmortalWrt", ramMb: profile.defaultRamMb,
    sshDaemon: linux ? "openssh" : "dropbear", rpFilter: 1, acceptRedirects: 0,
    mtuFixEnabled: linux ? undefined : tuned, packetSteering: linux ? undefined : tuned,
    conntrackMax: tuned ? profile.defaultConntrackMax : preset.conntrackMax,
    availableQdiscs: ["pfifo_fast", "fq_codel", "cake"], defaultQdisc: tuned && !linux ? "cake" : preset.defaultQdisc
  };
}

export function routerState(s: State): RouterSystemSnapshot {
  return s.local ? s.snapshot ?? {} : demoRouter(s, false);
}

export function tuningPlan(s: State, probe = active(s), router = routerState(s)) {
  return analyzeDualSyncPlan({
    mode: s.mode, probe, routerSnapshot: router, routerProfileId: s.routerProfile,
    vpsOptions: {
      profileId: s.profile, bandwidthMbps: s.bandwidth, clientOs: s.os,
      openPorts: s.mode !== "router-only" && s.view === "server" ? extraPorts(s) : []
    }
  });
}

function demoConnectivity(mode: TuningMode) {
  const checks: ConnectivityCheckItem[] = [];
  if (mode !== "router-only") checks.push({
    id: "vps-gateway", scope: "intranet", target: "VPS gateway", passed: true, latencyMs: 1.2,
    labelZh: "VPS 内网网关", label: "VPS private gateway",
    detailZh: "默认网关可达", detail: "Default gateway reachable"
  });
  if (mode !== "vps-only") checks.push({
    id: "router-ssh", scope: "intranet", target: "192.168.1.1", passed: true, latencyMs: 1.2,
    labelZh: "路由器 SSH", label: "Router SSH",
    detailZh: "局域网管理端口可连接", detail: "LAN management port reachable"
  });
  checks.push({
    id: "dns", scope: "internet", target: "example.com", passed: true, latencyMs: 14,
    labelZh: "公网 DNS 解析", label: "Public DNS lookup",
    detailZh: "已解析公网地址", detail: "Public address resolved"
  });
  checks.push(mode === "router-only" ? {
    id: "https", scope: "internet", target: "example.com", passed: true, latencyMs: 42,
    labelZh: "路由器 HTTPS 出站", label: "Outbound HTTPS via router",
    detailZh: "握手成功", detail: "Handshake succeeded"
  } : {
    id: "vps-ssh", scope: "internet", target: "VPS", passed: true, latencyMs: 42,
    labelZh: "VPS 公网 SSH", label: "Public VPS SSH",
    detailZh: "已收到 SSH 服务响应", detail: "SSH server responded"
  });
  return evaluateConnectivityVerification(checks);
}

export function simulateTuning(s: State) {
  if (s.local) throw Error("Simulation is offline only");
  const pair = PRESET_SCENARIOS.find(p => p.id === "oci-before-after")!.reports;
  const before = tuningPlan(s, pair[0], demoRouter(s, false));
  const after = tuningPlan(s, pair[1], demoRouter(s, true));
  s.result = buildTuningComparison({
    mode: s.mode, beforeVps: before.vps, afterVps: after.vps, beforeRouter: before.router, afterRouter: after.router,
    connectivity: demoConnectivity(s.mode), deliveryStatus: "offline-demo",
    backups: {
      ...(before.vps && { vpsBackupDir: "/var/backups/vps-smooth/demo" }),
      ...(before.router && { routerBackupDir: "/etc/vps-smooth-backup/demo" })
    }
  });
  s.showHelp = false;
  s.showResult = true;
}
