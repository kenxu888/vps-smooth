import type {
  AuditCategory, AuditFinding, ClientOs, HostProbeReport, RouterSystemSnapshot, RuleDefinition, Severity, VpsProfile
} from "./types.js";
import { ramCapacityMb, windowsNote } from "./bdp.js";
import { linkMetrics } from "./scoring.js";

function rule(
  ruleId: string, severity: Severity, category: AuditCategory,
  title: string, titleZh: string, message: string, messageZh: string,
  recommendation: string, recommendationZh: string
): RuleDefinition {
  return { ruleId, severity, category, title, titleZh, message, messageZh, recommendation, recommendationZh };
}

export const RULE_CATALOG: readonly RuleDefinition[] = [
  rule("VS-NET-001", "warning", "latency", "High round-trip time", "往返时延高",
    "Median TCP latency can delay each interactive exchange.", "TCP 中位时延偏高，交互操作可能出现延迟。",
    "Compare closer regions and alternate routes.", "比较更近的区域和其他路由。"),
  rule("VS-NET-002", "warning", "stability", "High jitter", "时延抖动大",
    "Consecutive connection times vary widely.", "相邻连接的耗时波动较大。",
    "Retest off peak and check for queueing under load.", "在低峰期复测，并检查高负载下的排队延迟。"),
  rule("VS-NET-003", "warning", "stability", "TCP connection loss", "TCP 连接失败",
    "Some TCP attempts failed. Timeouts may indicate packet loss or filtering.", "部分 TCP 连接失败，超时可能源于丢包或过滤。",
    "Compare both address families and check network filters.", "对比两种地址族并检查网络过滤规则。"),
  rule("VS-NET-004", "error", "stability", "SSH port unreachable", "SSH 端口不可达",
    "No successful SSH port connection was recorded on either stack.", "两个地址族均未记录到成功的 SSH 端口连接。",
    "Verify DNS, the SSH listener, cloud ingress and the host firewall.", "核对 DNS、SSH 监听端口、云入站规则和主机防火墙。"),
  rule("VS-NET-005", "info", "latency", "Dual-stack asymmetry", "双栈时延差异",
    "IPv4 and IPv6 follow paths with different latency.", "IPv4 与 IPv6 路径时延差异明显。",
    "Pin AddressFamily to the recommended stack after checking loss.", "核对丢包率后用 AddressFamily 固定推荐地址族。"),
  rule("VS-MTU-001", "warning", "mtu", "Reduced path MTU", "路径 MTU 偏小",
    "PPPoE or tunnel overhead can cause large packets to stall.", "PPPoE 或隧道开销可能导致大包传输停滞。",
    "Verify the path MTU and enable TCP MTU probing.", "核实路径 MTU 并启用 TCP MTU 探测。"),
  rule("VS-MTU-002", "info", "mtu", "ICMP probing blocked", "ICMP 探测受阻",
    "Strict OCI security lists can prevent PMTU measurement.", "严格的 OCI 安全列表可能阻止 PMTU 测量。",
    "Use tcp_mtu_probing=1 for on-demand recovery.", "使用 tcp_mtu_probing=1 按需恢复。"),
  rule("VS-SSH-001", "warning", "ssh", "Slow SSH banner", "SSH 标识返回缓慢",
    "The SSH banner arrived over 800 ms after TCP connected.", "TCP 建连后等待 SSH 标识超过 800 毫秒。",
    "Check reverse DNS and consider UseDNS no and GSSAPIAuthentication no where appropriate.",
    "检查反向 DNS，按需设置 UseDNS no 和 GSSAPIAuthentication no。"),
  rule("VS-SSH-002", "info", "ssh", "Windows multiplexing limit", "Windows 连接复用限制",
    windowsNote.message, windowsNote.messageZh,
    "Omit ControlMaster and ControlPersist on Windows.", "在 Windows 上省略 ControlMaster 和 ControlPersist。"),
  rule("VS-SSH-003", "warning", "ssh", "Idle SSH disconnect risk", "SSH 空闲断连风险",
    "Infrequent keepalives can let idle NAT mappings expire.", "保活间隔过长可能导致空闲 NAT 映射失效。",
    "Set ServerAliveInterval 15 and ServerAliveCountMax 4 on unstable routes.",
    "不稳定链路建议设置 ServerAliveInterval 15 和 ServerAliveCountMax 4。"),
  rule("VS-OCI-001", "warning", "oci", "Limited RAM", "内存紧张",
    "Large per-socket buffers can exhaust RAM under concurrency.", "并发连接下过大的套接字缓冲区可能耗尽内存。",
    "Cap TCP buffers at 8 MiB on 1 GB hosts and provide zram and swap.",
    "1 GB 主机的 TCP 缓冲区上限应为 8 MiB，并配置 zram 和交换空间。"),
  rule("VS-OCI-002", "warning", "oci", "No swap space", "缺少交换空间",
    "A small host has no swap for memory spikes.", "小内存主机没有交换空间来应对内存峰值。",
    "Check free disk space before adding a 2048 MiB swap file.", "添加 2048 MiB 交换文件前先检查磁盘剩余空间。"),
  rule("VS-OCI-003", "warning", "oci", "Firewall rule ordering", "防火墙规则顺序",
    "An OCI Ubuntu iptables REJECT can precede appended allow rules.", "OCI Ubuntu 的 iptables REJECT 可能先于追加的放行规则生效。",
    "Insert explicit allows before REJECT, preserve active SSH and never flush the firewall.",
    "在 REJECT 前插入明确的放行规则，保留当前 SSH 会话，切勿清空防火墙。"),
  rule("VS-OCI-004", "warning", "oci", "BBR inactive", "未启用 BBR",
    "The host uses another TCP congestion controller.", "主机正在使用其他 TCP 拥塞控制算法。",
    "Check kernel support for BBR and fq before switching.", "切换前确认内核支持 BBR 和 fq。"),
  rule("VS-OCI-005", "warning", "oci", "Boot volume pressure", "启动卷空间紧张",
    "Disk or journal usage is high for this volume.", "磁盘使用率或系统日志占用过高。",
    "Check disk consumers and set journald SystemMaxUse.", "排查磁盘占用，并设置 journald 的 SystemMaxUse。"),
  rule("VS-SEC-001", "error", "security", "SSH password authentication", "SSH 密码认证已开启",
    "The server accepts password authentication.", "服务器允许密码认证。",
    "Verify key access in a second session before disabling password authentication.",
    "先在第二个会话验证密钥登录，再关闭密码认证。"),
  rule("VS-SEC-002", "warning", "security", "Unrestricted root login", "允许 root 直接登录",
    "The root login policy permits password login.", "root 登录策略允许使用密码。",
    "Verify another administrator account before restricting PermitRootLogin.",
    "限制 PermitRootLogin 之前先验证其他管理员账号可用。"),
  rule("VS-SEC-003", "warning", "security", "TCP MTU probing disabled", "TCP MTU 探测已禁用",
    "TCP cannot use MTU probing to recover from black holes.", "TCP 无法借助 MTU 探测从黑洞中恢复。",
    "Enable net.ipv4.tcp_mtu_probing on constrained routes.", "在受限路由上启用 net.ipv4.tcp_mtu_probing。"),
  rule("VS-RTR-001", "warning", "router", "Strict reverse path filtering", "旁路由反向路径检查过严",
    "Strict rp_filter can drop asymmetric return traffic and stall SSH.", "严格的 rp_filter 可能丢弃非对称回程流量，导致 SSH 卡顿。",
    "Set rp_filter to 0 on the side router and verify the forwarding interfaces.",
    "将旁路由的 rp_filter 设为 0 并检查转发接口。"),
  rule("VS-RTR-002", "warning", "router", "TCP MSS clamping disabled", "未启用 TCP MSS 钳制",
    "Large TCP segments may stall on PPPoE or tunnel paths.", "PPPoE 或隧道路径上的 TCP 大包可能因 MTU 黑洞而停滞。",
    "Enable mtu_fix on OpenWrt or verify MSS clamping on the Linux forwarding path.",
    "在 OpenWrt 上启用 mtu_fix，或检查 Linux 转发路径的 MSS 钳制。"),
  rule("VS-RTR-003", "warning", "router", "Limited conntrack capacity", "连接跟踪容量不足",
    "The connection table is small or over 75% full. New sessions may fail.", "连接跟踪表过小或使用率超过 75%，新连接可能失败。",
    "Size nf_conntrack_max for RAM and check peak usage.", "按内存配置 nf_conntrack_max 并检查峰值使用率。"),
  rule("VS-RTR-004", "warning", "router", "Short TCP conntrack timeout", "TCP 连接跟踪超时过短",
    "An idle SSH session may lose its NAT mapping.", "空闲 SSH 会话的 NAT 映射可能提前失效。",
    "Allow 7200 seconds for established connections and send SSH keepalives more often.",
    "将已建立连接的超时设为 7200 秒，并在超时前定期发送 SSH 保活消息。"),
  rule("VS-RTR-005", "warning", "router", "Router BBR inactive", "路由器未启用 BBR",
    "The kernel offers BBR but another controller is selected.", "内核支持 BBR，但当前未选用。",
    "Use BBR for TCP connections originating on the router.", "为路由器本机发起的 TCP 连接启用 BBR。"),
  rule("VS-RTR-006", "info", "router", "Queueing delay under load", "高负载下可能出现排队延迟",
    "The default queue may allow bufferbloat on a busy link.", "链路繁忙时默认队列可能造成缓冲膨胀。",
    "Check support for fq_codel, CAKE or fq and test latency under load.",
    "检查内核对 fq_codel、CAKE 或 fq 的支持，并测试负载下的时延。"),
  rule("VS-RTR-007", "info", "router", "Packet steering disabled", "未启用多核数据包调度",
    "Packet processing can concentrate on one CPU core.", "数据包处理可能集中在单个 CPU 核心上。",
    "Enable packet steering on multi-core OpenWrt routers.", "在多核 OpenWrt 路由器上启用数据包调度。"),
  rule("VS-RTR-008", "warning", "router", "Side router accepts ICMP redirects", "旁路由接受 ICMP 重定向",
    "Redirects can change the return path of an active session.", "重定向可能改变现有会话的回程路径。",
    "Set accept_redirects to 0 on the side router.", "将旁路由的 accept_redirects 设为 0。")
];

export function finding(ruleId: string, evidence?: string, severity?: Severity): AuditFinding {
  const definition = RULE_CATALOG.find(item => item.ruleId === ruleId);
  if (!definition) throw new RangeError("Unknown audit rule");
  return { ...definition, severity: severity ?? definition.severity, evidence };
}

export function isFairQueue(qdisc: string): boolean {
  return ["fq_codel", "cake", "fq"].includes(qdisc);
}

export function hasConntrackPressure({ conntrackMax: max, conntrackCount: count }: RouterSystemSnapshot): boolean {
  return max !== undefined && (max < 32768 || (count !== undefined && count / max > 0.75));
}

export function evaluateRouterRules(snapshot: RouterSystemSnapshot, side: boolean): AuditFinding[] {
  const results: AuditFinding[] = [];
  const { rpFilter, mtuFixEnabled, conntrackMax, conntrackCount, conntrackTcpEstablished,
    availableCongestion, congestionControl, defaultQdisc, cpuCores, packetSteering, acceptRedirects } = snapshot;
  if (side && rpFilter === 1) results.push(finding("VS-RTR-001", "rp_filter = 1"));
  if (mtuFixEnabled === false) results.push(finding("VS-RTR-002", "mtu_fix = 0"));
  if (hasConntrackPressure(snapshot)) {
    results.push(finding("VS-RTR-003", `nf_conntrack_count/max = ${conntrackCount ?? "?"}/${conntrackMax}`));
  }
  if (conntrackTcpEstablished !== undefined && conntrackTcpEstablished < 600) {
    results.push(finding("VS-RTR-004", `nf_conntrack_tcp_timeout_established = ${conntrackTcpEstablished} s`));
  }
  if (availableCongestion?.includes("bbr") && congestionControl !== "bbr") {
    results.push(finding("VS-RTR-005", `tcp_congestion_control = ${congestionControl ?? "?"}`));
  }
  if (defaultQdisc && !isFairQueue(defaultQdisc)) results.push(finding("VS-RTR-006", defaultQdisc));
  if ((cpuCores ?? 0) >= 2 && packetSteering === false) results.push(finding("VS-RTR-007", "packet_steering = 0"));
  if (side && acceptRedirects !== undefined && acceptRedirects !== 0) {
    results.push(finding("VS-RTR-008", `accept_redirects = ${acceptRedirects}`));
  }
  return results;
}

export function hasFirewallQuirk(probe: HostProbeReport, profile: VpsProfile): boolean {
  return probe.remote?.hasIptablesReject ?? (probe.remote?.isOci ?? profile.hasOciIptablesQuirk);
}

export function evaluateRules(probe: HostProbeReport, profile: VpsProfile, clientOs: ClientOs): AuditFinding[] {
  const results: AuditFinding[] = [];
  const { ipv4, ipv6, sshBanner, pmtu, remote } = probe;
  const { effectiveRttMs: rtt, jitterMs: jitter, lossRate, effectiveMtu: mtu, unstable, reachable, preferredFamily } = linkMetrics(probe);
  if (rtt !== undefined && rtt > 180) {
    results.push(finding("VS-NET-001", `p50 = ${rtt} ms`, rtt > 300 ? "error" : "warning"));
  }
  if (jitter !== undefined && jitter > 20) {
    results.push(finding("VS-NET-002", `jitter = ${jitter} ms`, jitter > 50 ? "error" : "warning"));
  }
  if (lossRate > 0) {
    results.push(finding("VS-NET-003", `${(lossRate * 100).toFixed(2)}%`, lossRate >= 0.1 ? "error" : "warning"));
  }
  if (!reachable) results.push(finding("VS-NET-004", `TCP ${probe.port}`));
  if (ipv4?.received && ipv6?.received) {
    for (const key of ["p50Ms", "p95Ms"] as const) {
      const a = ipv4[key], b = ipv6[key];
      if (a !== undefined && b !== undefined && Math.abs(a - b) >= Math.max(20, 0.2 * Math.min(a, b))) {
        const family = preferredFamily === 6 ? "inet6" : "inet";
        results.push(finding("VS-NET-005", `${key} IPv4 = ${a}, IPv6 = ${b}, AddressFamily ${family}`));
        break;
      }
    }
  }
  if (mtu < 1500) {
    const risk = mtu < 1400 ? "severe" : mtu <= 1450 ? "tunnel" : mtu <= 1492 ? "PPPoE" : "reduced";
    results.push(finding("VS-MTU-001", `MTU = ${mtu} (${risk})`, mtu < 1400 ? "error" : "warning"));
  }
  if (pmtu?.status === "icmp-blocked") results.push(finding("VS-MTU-002"));
  if (sshBanner?.bannerMs !== undefined && sshBanner.tcpConnectMs !== undefined) {
    const wait = sshBanner.bannerMs - sshBanner.tcpConnectMs;
    if (wait > 800) results.push(finding("VS-SSH-001", `${wait} ms`));
  }
  if (clientOs === "windows") results.push(finding("VS-SSH-002"));
  if (unstable && reachable) results.push(finding("VS-SSH-003"));

  const ram = ramCapacityMb(profile, remote);
  if (ram <= 1024) results.push(finding("VS-OCI-001", `${ram} MiB`));
  if (remote?.swapMb === 0 && ram <= 2048) results.push(finding("VS-OCI-002", "swap = 0 MiB"));
  if (hasFirewallQuirk(probe, profile)) {
    results.push(finding("VS-OCI-003", remote?.hasIptablesReject ? "iptables REJECT" : profile.id));
  }
  if (remote?.congestionControl && remote.congestionControl !== "bbr") {
    results.push(finding("VS-OCI-004", remote.congestionControl));
  }
  const disk = remote?.diskUsedPct, journal = remote?.journalUsedMb;
  if ((disk ?? 0) >= 80 || ((journal ?? 0) >= 500 && (remote?.diskTotalGb ?? profile.diskGb) <= 50)) {
    results.push(finding("VS-OCI-005", `disk = ${disk ?? "?"}%, journal = ${journal ?? "?"} MiB`));
  }
  if (remote?.passwordAuthEnabled === true) results.push(finding("VS-SEC-001", "PasswordAuthentication yes"));
  if (remote?.rootLoginPolicy === "yes") results.push(finding("VS-SEC-002", "PermitRootLogin yes"));
  if (remote?.mtuProbing === 0 && mtu < 1500) results.push(finding("VS-SEC-003", "tcp_mtu_probing = 0"));
  return results;
}
