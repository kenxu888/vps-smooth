import type {
  AuditCategory, AuditFinding, ClientOs, HostProbeReport, RuleDefinition, Severity, VpsProfile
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
    "Enable net.ipv4.tcp_mtu_probing on constrained routes.", "在受限路由上启用 net.ipv4.tcp_mtu_probing。")
];

export function finding(ruleId: string, evidence?: string, severity?: Severity): AuditFinding {
  const definition = RULE_CATALOG.find(item => item.ruleId === ruleId);
  if (!definition) throw new RangeError("Unknown audit rule");
  return { ...definition, severity: severity ?? definition.severity, evidence };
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
