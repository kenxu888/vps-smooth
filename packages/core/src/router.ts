import type {
  AnalyzePlanOptions, DualSyncAlignment, DualSyncPlan, HostProbeReport, OptimizationPlan, RouterPlan,
  RouterProfileId, RouterSystemSnapshot, RouterUciChange, SysctlParam, TuningMode
} from "./types.js";
import { analyzeLinkAndPlan, grade, summarizeFindings } from "./audit.js";
import { getRouterProfile, inferRouterProfile } from "./router-profiles.js";
import { evaluateRouterRules, isFairQueue } from "./rules.js";
import { CORE_VERSION } from "./version.js";

function routerQueue(snapshot: RouterSystemSnapshot, main: boolean): string | undefined {
  const { availableQdiscs, defaultQdisc } = snapshot;
  if (!availableQdiscs) return defaultQdisc && isFairQueue(defaultQdisc) ? defaultQdisc : "fq_codel";
  const preference = main ? ["cake", "fq_codel", "fq"] : ["fq_codel", "cake", "fq"];
  return preference.find(queue => availableQdiscs.includes(queue));
}

function openWrtChanges(snapshot: RouterSystemSnapshot, vps?: OptimizationPlan): RouterUciChange[] {
  const mtu = measuredPathMtu(vps, snapshot);
  const changes: RouterUciChange[] = [{
    section: "firewall.@defaults[0]", option: "mtu_fix", value: "1",
    reason: `Clamp TCP MSS to the forwarding path MTU${mtu ? " (" + mtu + ")" : ""} on PPPoE and tunnels.`,
    reasonZh: `按 PPPoE 或隧道转发路径的 MTU${mtu ? "（" + mtu + "）" : ""} 钳制 TCP MSS。`
  }];
  if ((snapshot.cpuCores ?? 0) >= 2) changes.push({
    section: "network.globals", option: "packet_steering", value: "1",
    reason: "Distribute packet processing across CPU cores.", reasonZh: "将数据包处理分配到多个 CPU 核心。"
  });
  return changes;
}

function setting(plan: OptimizationPlan | RouterPlan, key: string): string | undefined {
  return plan.sysctl.find(param => param.key === key)?.value;
}

/** Audit the observed router state and return proposed settings without applying them. */
export function analyzeRouterAndPlan(snapshot: RouterSystemSnapshot, options: {
  profileId?: RouterProfileId;
  vpsPlan?: OptimizationPlan;
  ignoreRules?: string[];
} = {}): RouterPlan {
  const profile = options.profileId ? getRouterProfile(options.profileId) : inferRouterProfile(snapshot);
  const side = snapshot.isSideRouter ?? profile.role === "side-router";
  const openwrt = (snapshot.osFamily ?? profile.osFamily) === "openwrt";
  const ignored = new Set(options.ignoreRules);
  const findings = evaluateRouterRules(snapshot, side).filter(item => !ignored.has(item.ruleId));
  const sysctl: SysctlParam[] = [];
  function set(category: SysctlParam["category"], key: string, value: string | number, reason: string, reasonZh: string) {
    sysctl.push({ category, key, value: String(value), reason, reasonZh });
  }

  if (side) {
    for (const scope of ["all", "default"]) {
      set("queue", `net.ipv4.conf.${scope}.rp_filter`, 0,
        "Allow asymmetric return traffic on the side router.", "允许旁路由上的非对称回程流量。");
      set("queue", `net.ipv4.conf.${scope}.accept_redirects`, 0,
        "Keep ICMP redirects from changing the return path.", "防止 ICMP 重定向改变回程路径。");
    }
  }

  const ram = snapshot.ramMb;
  const target = ram && Number.isFinite(ram) && ram > 0
    ? (ram >= 4096 ? 131072 : 65536) : profile.defaultConntrackMax;
  // Do not shrink a live table or scale memory use with a transient traffic spike.
  if ((snapshot.conntrackCount ?? 0) <= target && (snapshot.conntrackMax ?? 0) <= target) {
    set("memory", "net.netfilter.nf_conntrack_max", target,
      "Budget connection tracking entries according to RAM.", "按可用内存分配连接跟踪表容量。");
  }
  const vps = options.vpsPlan;
  const sshWindow = vps ? vps.sshClient.serverAliveInterval * vps.sshClient.serverAliveCountMax : 0;
  const tcpIdle = vps ? Number(setting(vps, "net.ipv4.tcp_keepalive_time") ?? 0) : 0;
  const observedTimeout = snapshot.conntrackTcpEstablished;
  const preservedTimeout = observedTimeout !== undefined && Number.isFinite(observedTimeout) && observedTimeout > 0
    ? Math.min(Math.floor(observedTimeout), 86400) : 0;
  const conntrackTimeoutSec = Math.max(7200, preservedTimeout, 2 * sshWindow, 2 * tcpIdle);
  set("keepalive", "net.netfilter.nf_conntrack_tcp_timeout_established", conntrackTimeoutSec,
    "Keep established NAT mappings alive beyond both the SSH retry window and the VPS TCP idle timer.",
    "让已建立连接的 NAT 映射超时长于 SSH 重试周期和 VPS TCP 空闲计时。");
  const queue = routerQueue(snapshot, profile.role === "main-router");
  if (queue) {
    const offload = (snapshot.flowOffloading ?? 0) > 0;
    set("queue", "net.core.default_qdisc", queue,
      "Verify kernel support and limit queueing delay under load." + (offload ? " Check whether flow offloading bypasses the queue." : ""),
      "确认内核支持，减少负载下的排队延迟。" + (offload ? "检查流量分载是否绕过队列。" : ""));
  }
  if (snapshot.availableCongestion?.includes("bbr") || snapshot.congestionControl === "bbr") {
    set("congestion", "net.ipv4.tcp_congestion_control", "bbr",
      "Use the supported BBR controller for local TCP sockets.", "为本机 TCP 套接字使用内核支持的 BBR。");
  }
  set("mtu", "net.ipv4.tcp_mtu_probing", 1,
    "Probe for MTU black holes on local TCP connections.", "为本机 TCP 连接按需探测 MTU 黑洞。");

  return {
    version: CORE_VERSION, profile, snapshot, summary: summarizeFindings(findings), findings, sysctl,
    uciChanges: openwrt ? openWrtChanges(snapshot, vps) : [], conntrackTimeoutSec,
    safeBoundaries: [
      "Never change the LAN IP address or gateway.",
      "Never change Dropbear settings or the administrator password.",
      "Never change user proxy or routing rules or flush the firewall."
    ],
    safeBoundariesZh: [
      "不修改 LAN IP 地址或网关。", "不修改 Dropbear 设置或管理员密码。",
      "不修改用户代理或路由规则，不清空防火墙。"
    ]
  };
}

/** Keep scores identical across the planner and the comparison dialog. */
export function tuningScore(mode: TuningMode, vps?: OptimizationPlan, router?: RouterPlan): number {
  if (mode === "vps-only" && vps) return vps.summary.score;
  if (mode === "router-only" && router) return router.summary.score;
  if (mode === "dual-sync" && vps && router) return Math.round((vps.summary.score + router.summary.score) / 2);
  throw new TypeError(`Missing required VPS or router data for ${mode}`);
}

/** An assumed 1500-byte MTU is a planning fallback, never a measured improvement. */
export function measuredPathMtu(vps?: OptimizationPlan, router?: RouterSystemSnapshot): number | undefined {
  const wan = router?.wanMtu;
  const pmtu = vps?.probe.pmtu;
  const mtu = pmtu?.status === "measured" && pmtu.mtu && Number.isFinite(pmtu.mtu) && pmtu.mtu > 0 ? pmtu.mtu : undefined;
  if (wan === undefined || !Number.isInteger(wan) || wan < 68 || wan > 65535) return mtu;
  return mtu === undefined ? wan : Math.min(mtu, wan);
}

// Only adjust the newly built plan. Keep the original measurements for the comparison report.
function align(vps: OptimizationPlan, router: RouterPlan): DualSyncAlignment {
  const effectiveMtu = measuredPathMtu(vps, router.snapshot) ?? vps.summary.effectiveMtu;
  const probing = vps.sysctl.find(param => param.key === "net.ipv4.tcp_mtu_probing")!;
  if (effectiveMtu < 1400 && probing.value !== "2") {
    probing.value = "2";
    probing.reason = "The router WAN MTU is below 1400. Start with a small MSS and probe continuously.";
    probing.reasonZh = "路由器 WAN MTU 低于 1400，从较小的 MSS 开始主动探测。";
  }
  const remote = vps.probe.remote;
  const cc = "net.ipv4.tcp_congestion_control";
  const qdisc = "net.core.default_qdisc";
  if (remote?.availableCongestion && !remote.availableCongestion.includes("bbr") && remote.congestionControl !== "bbr") {
    vps.sysctl = vps.sysctl.filter(param => param.key !== cc);
  }
  function pair(key: string, vpsValue?: string, routerValue?: string) {
    return `VPS ${setting(vps, key) ?? vpsValue ?? "—"} / Router ${setting(router, key) ?? routerValue ?? "—"}`;
  }
  const routerMtuFix = router.snapshot.mtuFixEnabled === true ||
    router.uciChanges.some(change => change.option === "mtu_fix" && change.value === "1");
  const sshServerAliveSec = vps.sshClient.serverAliveInterval;
  const vpsKeepaliveSec = Number(setting(vps, "net.ipv4.tcp_keepalive_time"));
  const routerConntrackTimeoutSec = router.conntrackTimeoutSec;
  return {
    effectiveMtu, routerMtuFix, vpsMtuProbing: probing.value === "2" ? 2 : 1,
    congestionPair: pair(cc, remote?.congestionControl, router.snapshot.congestionControl),
    qdiscPair: pair(qdisc, remote?.defaultQdisc, router.snapshot.defaultQdisc),
    sshServerAliveSec, routerConntrackTimeoutSec, vpsKeepaliveSec,
    rationale: `${routerMtuFix ? "Clamp" : "Verify clamping of"} MSS for MTU ${effectiveMtu} and use VPS probing. ` +
      "Pair supported congestion control with fair queues. " +
      `SSH (${sshServerAliveSec}s) and TCP (${vpsKeepaliveSec}s) refresh idle sessions before conntrack expires (${routerConntrackTimeoutSec}s).`,
    rationaleZh: `按 MTU ${effectiveMtu} ${routerMtuFix ? "钳制 MSS" : "检查 MSS 钳制"}，并启用 VPS 探测，配合受支持的拥塞控制与公平队列。` +
      `SSH（${sshServerAliveSec} 秒）和 TCP（${vpsKeepaliveSec} 秒）均在连接跟踪超时（${routerConntrackTimeoutSec} 秒）前保活。`
  };
}

/**
 * Dual-sync scores are the rounded mean of the two device scores.
 * @throws TypeError if the selected mode lacks its probe or router snapshot.
 */
export function analyzeDualSyncPlan(options: {
  mode: TuningMode;
  probe?: HostProbeReport;
  vpsOptions?: AnalyzePlanOptions;
  routerSnapshot?: RouterSystemSnapshot;
  routerProfileId?: RouterProfileId;
}): DualSyncPlan {
  const { mode, probe, vpsOptions, routerSnapshot, routerProfileId } = options;
  const vps = mode !== "router-only" && probe ? analyzeLinkAndPlan(probe, vpsOptions) : undefined;
  const router = mode !== "vps-only" && routerSnapshot
    ? analyzeRouterAndPlan(routerSnapshot, { profileId: routerProfileId, vpsPlan: vps }) : undefined;
  const combinedScore = tuningScore(mode, vps, router);
  return {
    version: CORE_VERSION, mode, combinedScore, combinedGrade: grade(combinedScore),
    ...(vps && { vps }), ...(router && { router }),
    ...(vps && router && { alignment: align(vps, router) })
  };
}
