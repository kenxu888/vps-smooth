"use strict";

// dist/action.js
var import_node_fs3 = require("node:fs");
var import_node_path2 = require("node:path");

// dist/files.js
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");

// ../core/dist/version.js
var CORE_VERSION = "1.0.0";

// ../core/dist/profiles.js
var VPS_PROFILES = [
  {
    id: "oci-amd-micro",
    vendor: "oci",
    arch: "amd64",
    label: "OCI AMD Micro 1C1G",
    labelZh: "OCI AMD 微型 1 核 1 GB",
    vcpus: 1,
    ramMb: 1024,
    diskGb: 47,
    defaultBandwidthMbps: 50,
    hasOciIptablesQuirk: true,
    description: "Small boot volume and limited memory. Bound TCP buffers and log growth.",
    descriptionZh: "启动卷和内存有限，需限制 TCP 缓冲区和日志占用。"
  },
  {
    id: "oci-arm-a1-small",
    vendor: "oci",
    arch: "arm64",
    label: "OCI ARM A1 2C12G",
    labelZh: "OCI ARM A1 2 核 12 GB",
    vcpus: 2,
    ramMb: 12288,
    diskGb: 47,
    defaultBandwidthMbps: 2e3,
    hasOciIptablesQuirk: true,
    description: "Two-core Ampere A1 for high-throughput links.",
    descriptionZh: "双核 Ampere A1，适用于高吞吐量链路。"
  },
  {
    id: "oci-arm-a1-max",
    vendor: "oci",
    arch: "arm64",
    label: "OCI ARM A1 4C24G",
    labelZh: "OCI ARM A1 4 核 24 GB",
    vcpus: 4,
    ramMb: 24576,
    diskGb: 47,
    defaultBandwidthMbps: 4e3,
    hasOciIptablesQuirk: true,
    description: "Four-core Ampere A1 with room for large windows on long routes.",
    descriptionZh: "四核 Ampere A1，内存充足，可为长距离链路配置大窗口。"
  },
  {
    id: "generic-1g",
    vendor: "generic",
    arch: "auto",
    label: "Generic 1 GB VPS",
    labelZh: "通用 1 GB VPS",
    vcpus: 1,
    ramMb: 1024,
    diskGb: 25,
    defaultBandwidthMbps: 100,
    hasOciIptablesQuirk: false,
    description: "Conservative limits for memory-constrained Linux hosts.",
    descriptionZh: "适用于内存紧张的 Linux 主机，采用保守上限。"
  },
  {
    id: "generic-4g",
    vendor: "generic",
    arch: "auto",
    label: "Generic 4 GB VPS",
    labelZh: "通用 4 GB VPS",
    vcpus: 2,
    ramMb: 4096,
    diskGb: 60,
    defaultBandwidthMbps: 500,
    hasOciIptablesQuirk: false,
    description: "Balanced Linux host for mixed workloads.",
    descriptionZh: "资源均衡的 Linux 主机，适合混合负载。"
  },
  {
    id: "generic-8g-plus",
    vendor: "generic",
    arch: "auto",
    label: "Generic 8+ GB VPS",
    labelZh: "通用 8 GB 及以上 VPS",
    vcpus: 4,
    ramMb: 8192,
    diskGb: 100,
    defaultBandwidthMbps: 1e3,
    hasOciIptablesQuirk: false,
    description: "Larger Linux host for busy services and fast uplinks.",
    descriptionZh: "适合繁忙服务和高速上行链路的大内存 Linux 主机。"
  }
];
function region(id, label, labelZh, typicalRttFromCnMs) {
  return { id, label, labelZh, typicalRttFromCnMs, defaultHost: id + ".example.invalid" };
}
var OCI_REGIONS = [
  region("ap-seoul-1", "Seoul", "首尔", 45),
  region("ap-chuncheon-1", "Chuncheon", "春川", 55),
  region("ap-tokyo-1", "Tokyo", "东京", 65),
  region("ap-osaka-1", "Osaka", "大阪", 70),
  region("ap-singapore-1", "Singapore", "新加坡", 95),
  region("us-sanjose-1", "San Jose", "圣何塞", 165),
  region("us-phoenix-1", "Phoenix", "菲尼克斯", 185),
  region("eu-frankfurt-1", "Frankfurt", "法兰克福", 230)
];
function getVpsProfile(id) {
  const profile = VPS_PROFILES.find((item) => item.id === id);
  if (!profile)
    throw new RangeError("Unknown VPS profile");
  return profile;
}
function inferProfileFromRemote(remote = {}) {
  const arm2 = /^(arm64|aarch64)$/i.test(remote.arch ?? "");
  const ram = remote.ramMb;
  const likelyA1 = arm2 && ram !== void 0 && (ram >= 11e3 && ram <= 12288 || ram >= 22e3 && ram <= 24576);
  if (remote.isOci ?? likelyA1) {
    if (arm2 || !remote.arch && (ram ?? 0) >= 8192) {
      return getVpsProfile((ram ?? 0) >= 18432 ? "oci-arm-a1-max" : "oci-arm-a1-small");
    }
    if (!ram || ram <= 2048)
      return getVpsProfile("oci-amd-micro");
  }
  if (!ram || ram <= 2560)
    return getVpsProfile("generic-1g");
  return getVpsProfile(ram >= 6144 ? "generic-8g-plus" : "generic-4g");
}

// ../core/dist/scoring.js
function percentile(sorted, fraction) {
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}
function computeStackStats(family, samples, address) {
  const times = [];
  let delta = 0;
  let total = 0;
  let received = 0;
  for (const { ok, rttMs } of samples) {
    if (!ok)
      continue;
    received++;
    if (rttMs === void 0 || !Number.isFinite(rttMs) || rttMs < 0)
      continue;
    const last = times.at(-1);
    if (last !== void 0)
      delta += Math.abs(rttMs - last);
    total += rttMs;
    times.push(rttMs);
  }
  const sent = samples.length;
  const stats = {
    family,
    address,
    sent,
    received,
    samples: [...samples],
    lossRate: sent ? (sent - received) / sent : 0
  };
  if (!times.length)
    return stats;
  times.sort((a, b) => a - b);
  return {
    ...stats,
    minMs: times[0],
    maxMs: times.at(-1),
    p50Ms: percentile(times, 0.5),
    p95Ms: percentile(times, 0.95),
    meanMs: total / times.length,
    jitterMs: times.length === 1 ? 0 : delta / (times.length - 1)
  };
}
function choosePreferredFamily(ipv4, ipv6) {
  if (!ipv4?.received)
    return ipv6?.received ? 6 : "none";
  if (!ipv6?.received)
    return 4;
  for (const key of ["lossRate", "p95Ms", "p50Ms"]) {
    const a = ipv4[key] ?? Infinity;
    const b = ipv6[key] ?? Infinity;
    if (a !== b)
      return b < a ? 6 : 4;
  }
  return 4;
}
function computeBdpBytes(bandwidthMbps, rttMs) {
  const bytes = bandwidthMbps * rttMs * 125;
  return bandwidthMbps > 0 && rttMs > 0 && Number.isFinite(bytes) ? bytes : 0;
}
function linkMetrics(probe) {
  const { ipv4, ipv6, sshBanner, pmtu } = probe;
  const preferredFamily = choosePreferredFamily(ipv4, ipv6);
  const stack2 = preferredFamily === 4 ? ipv4 : preferredFamily === 6 ? ipv6 : void 0;
  const attempted = (ipv4?.sent ?? 0) + (ipv6?.sent ?? 0);
  const lossRate = stack2?.lossRate ?? (attempted ? 1 : 0);
  const jitterMs = stack2?.jitterMs;
  const effectiveRttMs = stack2?.p50Ms ?? (sshBanner?.reachable ? sshBanner.tcpConnectMs : void 0);
  const effectiveMtu = pmtu?.status === "measured" && pmtu.mtu && pmtu.mtu > 0 ? pmtu.mtu : 1500;
  return {
    preferredFamily,
    effectiveRttMs,
    p95RttMs: stack2?.p95Ms,
    jitterMs,
    lossRate,
    effectiveMtu,
    reachable: !!stack2 || sshBanner?.reachable === true,
    unstable: lossRate >= 0.05 || (jitterMs ?? 0) >= 25
  };
}

// ../core/dist/bdp.js
var MIB = 1024 * 1024;
function ramCapacityMb(profile, remote) {
  const observed = remote?.ramMb;
  return observed && Number.isFinite(observed) && observed > 0 ? observed : profile.ramMb;
}
function bufferCapBytes(ramMb) {
  if (ramMb >= 22 * 1024)
    return 64 * MIB;
  if (ramMb >= 8 * 1024)
    return 32 * MIB;
  return (ramMb <= 2048 ? 8 : 16) * MIB;
}
function computeMemoryPlan(profile, remote) {
  const ram = ramCapacityMb(profile, remote);
  const small = ram <= 2048;
  const enableSwapfile = small && (remote?.swapMb ?? 0) < 2048;
  return {
    enableZram: small,
    zramMb: small ? Math.floor(ram / 2) : 0,
    enableSwapfile,
    swapfileMb: enableSwapfile ? 2048 : 0,
    swappiness: small ? 30 : 10,
    vfsCachePressure: small ? 100 : 50,
    journalMaxUseMb: small ? 128 : 256,
    reason: small ? "Use half of RAM as the zram size limit, add disk swap if needed and limit journal growth." : "Keep existing swap, avoid additional swap files and bound journal usage.",
    reasonZh: small ? "将 zram 容量上限设为内存的一半，按需添加磁盘交换文件并限制日志增长。" : "保留已有交换空间，无需新增交换文件，限制日志占用。"
  };
}
function computeSysctlPlan(probe, profile, bandwidthMbps) {
  const link = linkMetrics(probe);
  const ram = Math.min(profile.ramMb, ramCapacityMb(profile, probe.remote));
  const memory = computeMemoryPlan(profile, probe.remote);
  const cap = bufferCapBytes(ram);
  const bdp = computeBdpBytes(bandwidthMbps, link.effectiveRttMs ?? 0);
  const target = link.effectiveRttMs === void 0 ? 4 * MIB : 2 ** Math.ceil(Math.log2(2 * bdp));
  const window = Math.min(cap, Math.max(2 * MIB, target));
  const backlog = 1024 * Math.max(1, Math.min(4, profile.vcpus, Math.floor(ram / 1024)));
  const risk = probe.pmtu?.bottleneckRisk ?? "none";
  const severe = risk === "severe" || link.effectiveMtu < 1400;
  const constrained = link.effectiveMtu < 1500 || risk !== "none" || link.unstable;
  const params = [];
  function set(category, key, value, reason, reasonZh) {
    params.push({ key, value: String(value), category, reason, reasonZh });
  }
  set("congestion", "net.core.default_qdisc", "fq", "Pace competing flows with fair queuing.", "通过公平队列为不同连接分配发送机会。");
  set("congestion", "net.ipv4.tcp_congestion_control", "bbr", "Use BBR to estimate delivery rate and RTT. Check kernel support before applying.", "使用 BBR 估计交付速率和往返时延，应用前请确认内核支持。");
  for (const direction of ["rmem", "wmem"]) {
    set("buffers", "net.core." + direction + "_max", window, link.effectiveRttMs === void 0 ? "No RTT measurement. Start with a 4 MiB limit." : `Round twice the BDP up to a power of two, bounded by 2 and ${cap / MIB} MiB for this host.`, link.effectiveRttMs === void 0 ? "尚无 RTT 测量值，先使用 4 MiB 上限。" : `将两倍带宽时延积向上取为 2 的幂，根据内存将窗口限制在 2 至 ${cap / MIB} MiB。`);
    const initial = direction === "rmem" ? 131072 : 16384;
    set("buffers", "net.ipv4.tcp_" + direction, `4096 ${initial} ${window}`, "Start small and let TCP grow the buffer up to the socket limit.", "从较小的初始值开始，允许 TCP 自动调节至套接字缓冲区上限。");
  }
  set("mtu", "net.ipv4.tcp_mtu_probing", severe ? 2 : 1, severe ? "Severe PMTU restriction. Start with a small MSS and probe continuously." : constrained ? "Reduced MTU or instability warrants probing on black hole detection." : "Probe on demand if a path change causes an MTU black hole.", severe ? "路径 MTU 受限严重，从较小的 MSS 开始主动探测。" : constrained ? "路径 MTU 偏小或链路不稳定，检测到黑洞时启用探测。" : "在路由变化导致 MTU 黑洞时按需探测。");
  set("congestion", "net.ipv4.tcp_slow_start_after_idle", 0, "Retain the congestion window after interactive pauses.", "交互暂停后保留拥塞窗口。");
  set("congestion", "net.ipv4.tcp_fastopen", 3, "Allow TCP Fast Open for clients and supporting listeners.", "为客户端和支持的监听端启用 TCP 快速打开。");
  set("queue", "net.core.somaxconn", backlog, "Bound the accept queue by RAM and CPU count.", "按内存和处理器数量限制等待接收的连接数。");
  set("queue", "net.ipv4.tcp_max_syn_backlog", backlog, "Limit half-open requests during connection bursts.", "限制突发连接时的半连接队列长度。");
  const timing = link.unstable ? { time: 60, intvl: 10, probes: 3 } : { time: 300, intvl: 30, probes: 5 };
  for (const [key, value] of Object.entries(timing)) {
    set("keepalive", "net.ipv4.tcp_keepalive_" + key, value, link.unstable ? "Check idle sockets sooner on unstable NAT paths." : "Expire stale idle sockets with moderate traffic.", link.unstable ? "链路不稳定时更早检查空闲连接，降低 NAT 超时风险。" : "适度探测空闲连接，及时回收失效套接字。");
  }
  set("memory", "vm.swappiness", memory.swappiness, memory.reason, memory.reasonZh);
  set("memory", "vm.vfs_cache_pressure", memory.vfsCachePressure, "Balance file metadata caching against application memory.", "平衡文件元数据缓存与应用内存需求。");
  return params;
}
var windowsNote = {
  severity: "info",
  message: "Windows OpenSSH lacks Unix socket ControlMaster multiplexing. Use separate connections.",
  messageZh: "Windows OpenSSH 不支持基于 Unix 套接字的 ControlMaster 复用，请使用独立连接。"
};
function resolveTarget(probe, options) {
  const profile = options.profileId ? getVpsProfile(options.profileId) : inferProfileFromRemote(probe.remote);
  const bandwidth = options.bandwidthMbps;
  const bandwidthMbps = bandwidth && Number.isFinite(bandwidth) && bandwidth > 0 ? bandwidth : profile.defaultBandwidthMbps;
  return { profile, bandwidthMbps };
}
function computeSshClientPlan(probe, options = {}) {
  const { preferredFamily, effectiveRttMs, p95RttMs, unstable } = linkMetrics(probe);
  const { profile, bandwidthMbps } = resolveTarget(probe, options);
  const clientOs = options.clientOs ?? "linux";
  const controlMaster = clientOs !== "windows";
  const notes = [];
  if (!controlMaster)
    notes.push({ ...windowsNote });
  if (unstable)
    notes.push({
      severity: "warning",
      message: "Send SSH keepalives every 15 seconds to refresh idle NAT mappings.",
      messageZh: "每 15 秒发送 SSH 保活消息，刷新空闲的 NAT 映射。"
    });
  notes.push({
    severity: "info",
    message: "IPQoS cs0 uses best effort to avoid throttling of marked interactive traffic.",
    messageZh: "IPQoS cs0 使用普通流量标记，降低运营商对交互流量限速的风险。"
  });
  const tail = p95RttMs ?? effectiveRttMs ?? 0;
  return {
    hostAlias: options.sshAlias ?? (probe.label || probe.host).replace(/[^a-zA-Z0-9._-]+/g, "-"),
    hostName: probe.host,
    port: probe.port,
    user: options.sshUser ?? (profile.vendor === "oci" ? "ubuntu" : "root"),
    clientOs,
    addressFamily: preferredFamily === 6 ? "inet6" : preferredFamily === 4 ? "inet" : "any",
    serverAliveInterval: unstable ? 15 : 30,
    serverAliveCountMax: unstable ? 4 : 3,
    connectTimeout: Math.min(60, Math.max(unstable ? 20 : 10, Math.ceil(tail * 0.05))),
    tcpKeepAlive: true,
    controlMaster,
    controlPersist: controlMaster ? "10m" : "no",
    ipQos: "cs0",
    compression: (effectiveRttMs ?? 0) > 200 && bandwidthMbps <= 20,
    proxyJump: options.proxyJump,
    notes
  };
}

// ../core/dist/rules.js
function rule(ruleId, severity, category, title, titleZh, message, messageZh, recommendation, recommendationZh) {
  return { ruleId, severity, category, title, titleZh, message, messageZh, recommendation, recommendationZh };
}
var RULE_CATALOG = [
  rule("VS-NET-001", "warning", "latency", "High round-trip time", "往返时延高", "Median TCP latency can delay each interactive exchange.", "TCP 中位时延偏高，交互操作可能出现延迟。", "Compare closer regions and alternate routes.", "比较更近的区域和其他路由。"),
  rule("VS-NET-002", "warning", "stability", "High jitter", "时延抖动大", "Consecutive connection times vary widely.", "相邻连接的耗时波动较大。", "Retest off peak and check for queueing under load.", "在低峰期复测，并检查高负载下的排队延迟。"),
  rule("VS-NET-003", "warning", "stability", "TCP connection loss", "TCP 连接失败", "Some TCP attempts failed. Timeouts may indicate packet loss or filtering.", "部分 TCP 连接失败，超时可能源于丢包或过滤。", "Compare both address families and check network filters.", "对比两种地址族并检查网络过滤规则。"),
  rule("VS-NET-004", "error", "stability", "SSH port unreachable", "SSH 端口不可达", "No successful SSH port connection was recorded on either stack.", "两个地址族均未记录到成功的 SSH 端口连接。", "Verify DNS, the SSH listener, cloud ingress and the host firewall.", "核对 DNS、SSH 监听端口、云入站规则和主机防火墙。"),
  rule("VS-NET-005", "info", "latency", "Dual-stack asymmetry", "双栈时延差异", "IPv4 and IPv6 follow paths with different latency.", "IPv4 与 IPv6 路径时延差异明显。", "Pin AddressFamily to the recommended stack after checking loss.", "核对丢包率后用 AddressFamily 固定推荐地址族。"),
  rule("VS-MTU-001", "warning", "mtu", "Reduced path MTU", "路径 MTU 偏小", "PPPoE or tunnel overhead can cause large packets to stall.", "PPPoE 或隧道开销可能导致大包传输停滞。", "Verify the path MTU and enable TCP MTU probing.", "核实路径 MTU 并启用 TCP MTU 探测。"),
  rule("VS-MTU-002", "info", "mtu", "ICMP probing blocked", "ICMP 探测受阻", "Strict OCI security lists can prevent PMTU measurement.", "严格的 OCI 安全列表可能阻止 PMTU 测量。", "Use tcp_mtu_probing=1 for on-demand recovery.", "使用 tcp_mtu_probing=1 按需恢复。"),
  rule("VS-SSH-001", "warning", "ssh", "Slow SSH banner", "SSH 标识返回缓慢", "The SSH banner arrived over 800 ms after TCP connected.", "TCP 建连后等待 SSH 标识超过 800 毫秒。", "Check reverse DNS and consider UseDNS no and GSSAPIAuthentication no where appropriate.", "检查反向 DNS，按需设置 UseDNS no 和 GSSAPIAuthentication no。"),
  rule("VS-SSH-002", "info", "ssh", "Windows multiplexing limit", "Windows 连接复用限制", windowsNote.message, windowsNote.messageZh, "Omit ControlMaster and ControlPersist on Windows.", "在 Windows 上省略 ControlMaster 和 ControlPersist。"),
  rule("VS-SSH-003", "warning", "ssh", "Idle SSH disconnect risk", "SSH 空闲断连风险", "Infrequent keepalives can let idle NAT mappings expire.", "保活间隔过长可能导致空闲 NAT 映射失效。", "Set ServerAliveInterval 15 and ServerAliveCountMax 4 on unstable routes.", "不稳定链路建议设置 ServerAliveInterval 15 和 ServerAliveCountMax 4。"),
  rule("VS-OCI-001", "warning", "oci", "Limited RAM", "内存紧张", "Large per-socket buffers can exhaust RAM under concurrency.", "并发连接下过大的套接字缓冲区可能耗尽内存。", "Cap TCP buffers at 8 MiB on 1 GB hosts and provide zram and swap.", "1 GB 主机的 TCP 缓冲区上限应为 8 MiB，并配置 zram 和交换空间。"),
  rule("VS-OCI-002", "warning", "oci", "No swap space", "缺少交换空间", "A small host has no swap for memory spikes.", "小内存主机没有交换空间来应对内存峰值。", "Check free disk space before adding a 2048 MiB swap file.", "添加 2048 MiB 交换文件前先检查磁盘剩余空间。"),
  rule("VS-OCI-003", "warning", "oci", "Firewall rule ordering", "防火墙规则顺序", "An OCI Ubuntu iptables REJECT can precede appended allow rules.", "OCI Ubuntu 的 iptables REJECT 可能先于追加的放行规则生效。", "Insert explicit allows before REJECT, preserve active SSH and never flush the firewall.", "在 REJECT 前插入明确的放行规则，保留当前 SSH 会话，切勿清空防火墙。"),
  rule("VS-OCI-004", "warning", "oci", "BBR inactive", "未启用 BBR", "The host uses another TCP congestion controller.", "主机正在使用其他 TCP 拥塞控制算法。", "Check kernel support for BBR and fq before switching.", "切换前确认内核支持 BBR 和 fq。"),
  rule("VS-OCI-005", "warning", "oci", "Boot volume pressure", "启动卷空间紧张", "Disk or journal usage is high for this volume.", "磁盘使用率或系统日志占用过高。", "Check disk consumers and set journald SystemMaxUse.", "排查磁盘占用，并设置 journald 的 SystemMaxUse。"),
  rule("VS-SEC-001", "error", "security", "SSH password authentication", "SSH 密码认证已开启", "The server accepts password authentication.", "服务器允许密码认证。", "Verify key access in a second session before disabling password authentication.", "先在第二个会话验证密钥登录，再关闭密码认证。"),
  rule("VS-SEC-002", "warning", "security", "Unrestricted root login", "允许 root 直接登录", "The root login policy permits password login.", "root 登录策略允许使用密码。", "Verify another administrator account before restricting PermitRootLogin.", "限制 PermitRootLogin 之前先验证其他管理员账号可用。"),
  rule("VS-SEC-003", "warning", "security", "TCP MTU probing disabled", "TCP MTU 探测已禁用", "TCP cannot use MTU probing to recover from black holes.", "TCP 无法借助 MTU 探测从黑洞中恢复。", "Enable net.ipv4.tcp_mtu_probing on constrained routes.", "在受限路由上启用 net.ipv4.tcp_mtu_probing。"),
  rule("VS-RTR-001", "warning", "router", "Strict reverse path filtering", "旁路由反向路径检查过严", "Strict rp_filter can drop asymmetric return traffic and stall SSH.", "严格的 rp_filter 可能丢弃非对称回程流量，导致 SSH 卡顿。", "Set rp_filter to 0 on the side router and verify the forwarding interfaces.", "将旁路由的 rp_filter 设为 0 并检查转发接口。"),
  rule("VS-RTR-002", "warning", "router", "TCP MSS clamping disabled", "未启用 TCP MSS 钳制", "Large TCP segments may stall on PPPoE or tunnel paths.", "PPPoE 或隧道路径上的 TCP 大包可能因 MTU 黑洞而停滞。", "Enable mtu_fix on OpenWrt or verify MSS clamping on the Linux forwarding path.", "在 OpenWrt 上启用 mtu_fix，或检查 Linux 转发路径的 MSS 钳制。"),
  rule("VS-RTR-003", "warning", "router", "Limited conntrack capacity", "连接跟踪容量不足", "The connection table is small or over 75% full. New sessions may fail.", "连接跟踪表过小或使用率超过 75%，新连接可能失败。", "Size nf_conntrack_max for RAM and check peak usage.", "按内存配置 nf_conntrack_max 并检查峰值使用率。"),
  rule("VS-RTR-004", "warning", "router", "Short TCP conntrack timeout", "TCP 连接跟踪超时过短", "An idle SSH session may lose its NAT mapping.", "空闲 SSH 会话的 NAT 映射可能提前失效。", "Allow 7200 seconds for established connections and send SSH keepalives more often.", "将已建立连接的超时设为 7200 秒，并在超时前定期发送 SSH 保活消息。"),
  rule("VS-RTR-005", "warning", "router", "Router BBR inactive", "路由器未启用 BBR", "The kernel offers BBR but another controller is selected.", "内核支持 BBR，但当前未选用。", "Use BBR for TCP connections originating on the router.", "为路由器本机发起的 TCP 连接启用 BBR。"),
  rule("VS-RTR-006", "info", "router", "Queueing delay under load", "高负载下可能出现排队延迟", "The default queue may allow bufferbloat on a busy link.", "链路繁忙时默认队列可能造成缓冲膨胀。", "Check support for fq_codel, CAKE or fq and test latency under load.", "检查内核对 fq_codel、CAKE 或 fq 的支持，并测试负载下的时延。"),
  rule("VS-RTR-007", "info", "router", "Packet steering disabled", "未启用多核数据包调度", "Packet processing can concentrate on one CPU core.", "数据包处理可能集中在单个 CPU 核心上。", "Enable packet steering on multi-core OpenWrt routers.", "在多核 OpenWrt 路由器上启用数据包调度。"),
  rule("VS-RTR-008", "warning", "router", "Side router accepts ICMP redirects", "旁路由接受 ICMP 重定向", "Redirects can change the return path of an active session.", "重定向可能改变现有会话的回程路径。", "Set accept_redirects to 0 on the side router.", "将旁路由的 accept_redirects 设为 0。")
];
function finding(ruleId, evidence, severity) {
  const definition = RULE_CATALOG.find((item) => item.ruleId === ruleId);
  if (!definition)
    throw new RangeError("Unknown audit rule");
  return { ...definition, severity: severity ?? definition.severity, evidence };
}
function hasFirewallQuirk(probe, profile) {
  return probe.remote?.hasIptablesReject ?? (probe.remote?.isOci ?? profile.hasOciIptablesQuirk);
}
function evaluateRules(probe, profile, clientOs) {
  const results = [];
  const { ipv4, ipv6, sshBanner, pmtu, remote } = probe;
  const { effectiveRttMs: rtt, jitterMs: jitter, lossRate, effectiveMtu: mtu, unstable, reachable, preferredFamily } = linkMetrics(probe);
  if (rtt !== void 0 && rtt > 180) {
    results.push(finding("VS-NET-001", `p50 = ${rtt} ms`, rtt > 300 ? "error" : "warning"));
  }
  if (jitter !== void 0 && jitter > 20) {
    results.push(finding("VS-NET-002", `jitter = ${jitter} ms`, jitter > 50 ? "error" : "warning"));
  }
  if (lossRate > 0) {
    results.push(finding("VS-NET-003", `${(lossRate * 100).toFixed(2)}%`, lossRate >= 0.1 ? "error" : "warning"));
  }
  if (!reachable)
    results.push(finding("VS-NET-004", `TCP ${probe.port}`));
  if (ipv4?.received && ipv6?.received) {
    for (const key of ["p50Ms", "p95Ms"]) {
      const a = ipv4[key], b = ipv6[key];
      if (a !== void 0 && b !== void 0 && Math.abs(a - b) >= Math.max(20, 0.2 * Math.min(a, b))) {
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
  if (pmtu?.status === "icmp-blocked")
    results.push(finding("VS-MTU-002"));
  if (sshBanner?.bannerMs !== void 0 && sshBanner.tcpConnectMs !== void 0) {
    const wait = sshBanner.bannerMs - sshBanner.tcpConnectMs;
    if (wait > 800)
      results.push(finding("VS-SSH-001", `${wait} ms`));
  }
  if (clientOs === "windows")
    results.push(finding("VS-SSH-002"));
  if (unstable && reachable)
    results.push(finding("VS-SSH-003"));
  const ram = ramCapacityMb(profile, remote);
  if (ram <= 1024)
    results.push(finding("VS-OCI-001", `${ram} MiB`));
  if (remote?.swapMb === 0 && ram <= 2048)
    results.push(finding("VS-OCI-002", "swap = 0 MiB"));
  if (hasFirewallQuirk(probe, profile)) {
    results.push(finding("VS-OCI-003", remote?.hasIptablesReject ? "iptables REJECT" : profile.id));
  }
  if (remote?.congestionControl && remote.congestionControl !== "bbr") {
    results.push(finding("VS-OCI-004", remote.congestionControl));
  }
  const disk = remote?.diskUsedPct, journal = remote?.journalUsedMb;
  if ((disk ?? 0) >= 80 || (journal ?? 0) >= 500 && (remote?.diskTotalGb ?? profile.diskGb) <= 50) {
    results.push(finding("VS-OCI-005", `disk = ${disk ?? "?"}%, journal = ${journal ?? "?"} MiB`));
  }
  if (remote?.passwordAuthEnabled === true)
    results.push(finding("VS-SEC-001", "PasswordAuthentication yes"));
  if (remote?.rootLoginPolicy === "yes")
    results.push(finding("VS-SEC-002", "PermitRootLogin yes"));
  if (remote?.mtuProbing === 0 && mtu < 1500)
    results.push(finding("VS-SEC-003", "tcp_mtu_probing = 0"));
  return results;
}

// ../core/dist/audit.js
var categories = ["latency", "stability", "mtu", "oci", "ssh", "security"];
function grade(score) {
  if (score >= 90)
    return "A";
  if (score >= 80)
    return "B";
  if (score >= 70)
    return "C";
  if (score >= 60)
    return "D";
  return "F";
}
function scoreFindings(findings) {
  const penalty = { error: 25, warning: 10, info: 0 };
  return Math.max(0, 100 - findings.reduce((sum, item) => sum + penalty[item.severity], 0));
}
function summarizeFindings(findings, reachable = true) {
  const score = reachable ? scoreFindings(findings) : 0;
  return {
    score,
    grade: grade(score),
    errorCount: findings.filter((item) => item.severity === "error").length,
    warningCount: findings.filter((item) => item.severity === "warning").length,
    infoCount: findings.filter((item) => item.severity === "info").length
  };
}
function summarize(probe, bandwidth, findings) {
  const { reachable, preferredFamily, effectiveRttMs, p95RttMs, jitterMs, lossRate, effectiveMtu } = linkMetrics(probe);
  const bdpBytes = computeBdpBytes(bandwidth, effectiveRttMs ?? 0);
  return {
    ...summarizeFindings(findings, reachable),
    preferredFamily,
    effectiveRttMs,
    p95RttMs,
    jitterMs,
    lossRate,
    effectiveMtu,
    bdpBytes,
    bdpMb: bdpBytes / (1024 * 1024),
    dimensionScores: categories.map((category) => {
      const matching = findings.filter((item) => item.category === category);
      return { category, score: scoreFindings(matching), findingCount: matching.length };
    })
  };
}
function firewallPlan(probe, profile, ports) {
  const isOciUbuntuQuirk = hasFirewallQuirk(probe, profile);
  const valid = (port2) => Number.isInteger(port2) && port2 >= 1 && port2 <= 65535;
  const inspected = probe.remote?.sshPort;
  const sshPort = inspected !== void 0 && valid(inspected) ? inspected : probe.port;
  if (!valid(sshPort))
    throw new RangeError("Invalid SSH port");
  return {
    isOciUbuntuQuirk,
    sshPort,
    preserveActiveSsh: true,
    useSafeIptablesRule: isOciUbuntuQuirk,
    openPorts: [.../* @__PURE__ */ new Set([sshPort, ...ports.filter(valid)])],
    neverFlushWarning: "Never flush firewall rules. Keep this SSH session open and test a second connection.",
    neverFlushWarningZh: "切勿清空防火墙规则。保持当前 SSH 会话并测试第二个连接。"
  };
}
function analyzeLinkAndPlan(probe, options = {}) {
  const { profile, bandwidthMbps } = resolveTarget(probe, options);
  const sshClient = computeSshClientPlan(probe, options);
  const ignored2 = new Set(options.ignoreRules);
  const findings = evaluateRules(probe, profile, sshClient.clientOs).filter((item) => !ignored2.has(item.ruleId));
  const summary = summarize(probe, bandwidthMbps, findings);
  return {
    version: CORE_VERSION,
    profile,
    bandwidthMbps,
    probe,
    summary,
    findings,
    sysctl: computeSysctlPlan(probe, profile, bandwidthMbps),
    memory: computeMemoryPlan(profile, probe.remote),
    firewall: firewallPlan(probe, profile, options.openPorts ?? []),
    sshClient
  };
}

// ../core/dist/static-audit.js
var firewallFlush = /(?:^|\s|\/)ip6?tables(?:-legacy|-nft)?\s+(?:\S+\s+)*(?:-F|--flush)(?:\s|$)/;
function lines(content) {
  return content.split(/\r?\n/).map((text, i) => ({
    line: i + 1,
    text: text.replace(/#.*/, "").trim()
  })).filter((item) => item.text && !item.text.startsWith(";"));
}
function auditSysctlText(content, profileId) {
  const cap = bufferCapBytes(getVpsProfile(profileId).ramMb);
  const findings = [];
  const settings = /* @__PURE__ */ new Map();
  for (const { text, line } of lines(content)) {
    for (const command of text.split(/[;&|]/)) {
      if (firewallFlush.test(command)) {
        findings.push({
          ...finding("VS-OCI-003", "#" + line, "error"),
          title: "Firewall flush",
          titleZh: "清空防火墙",
          message: "Flushing a live ruleset can expose services or disconnect SSH.",
          messageZh: "清空正在生效的规则可能暴露服务或导致 SSH 断连。"
        });
      }
    }
    const match = /^-?([\w./]+)\s*=\s*(.+)$/.exec(text);
    if (match)
      settings.set(match[1].replaceAll("/", "."), { value: match[2].trim(), line });
  }
  for (const [key, { value, line }] of settings) {
    const where = "#" + line + " " + key;
    const core = /^net\.core\.[rw]mem_max$/.test(key);
    const tcp = /^net\.ipv4\.tcp_[rw]mem$/.test(key);
    if (core || tcp) {
      const values = value.split(/\s+/).map(Number);
      const max = values.at(-1);
      const invalid = values.length !== (core ? 1 : 3) || values.some((n, i) => !Number.isSafeInteger(n) || n < 0 || i > 0 && n < values[i - 1]);
      const coreKey = key.endsWith("rmem") ? "net.core.rmem_max" : "net.core.wmem_max";
      const limit = tcp ? Math.min(cap, Number(settings.get(coreKey)?.value ?? cap)) : cap;
      if (invalid || max > limit)
        findings.push({
          ...finding("VS-OCI-001", where, "error"),
          title: "Unsafe socket buffer",
          titleZh: "套接字缓冲区配置不安全",
          message: "The buffer exceeds its limit or has invalid bounds.",
          messageZh: "缓冲区超过上限或各项数值顺序不正确。",
          recommendation: "Use ascending bounds and cap the maximum at " + limit + " bytes.",
          recommendationZh: "请按升序设置各项，上限为 " + limit + " 字节。"
        });
    } else if (key === "net.ipv4.tcp_congestion_control" && value !== "bbr") {
      findings.push(finding("VS-OCI-004", where));
    } else if (key === "net.ipv4.tcp_mtu_probing" && value === "0") {
      findings.push(finding("VS-SEC-003", where));
    }
  }
  return findings;
}
function* routerCommands(content) {
  let pending = "";
  let start = 1;
  for (const [index, raw] of content.split(/\r?\n/).entries()) {
    if (!pending)
      start = index + 1;
    const text = pending + raw.replace(/"[^"]*"|'[^']*'|(?:^|\s)#.*/g, (part) => part.trimStart().startsWith("#") ? "" : part);
    if (text.endsWith("\\")) {
      pending = text.slice(0, -1);
      continue;
    }
    pending = "";
    for (const part of text.split(/[;&|]/)) {
      const command = part.replace(/['"]/g, "").trim();
      if (command)
        yield { command, line: start };
    }
  }
}
function auditRouterScriptText(content) {
  const findings = [];
  function reject(line, title, titleZh, message, messageZh) {
    findings.push({
      ruleId: "VS-RTR-SCRIPT",
      severity: "error",
      category: "router",
      evidence: "#" + line,
      title,
      titleZh,
      message,
      messageZh,
      recommendation: "Remove this command and preserve the existing router configuration.",
      recommendationZh: "删除该命令并保留路由器现有配置。"
    });
  }
  for (const { command, line } of routerCommands(content)) {
    if (firewallFlush.test(command)) {
      reject(line, "Firewall flush", "清空防火墙", "Flushing rules can interrupt SSH and expose services.", "清空规则可能中断 SSH 并暴露服务。");
    }
    if (/(?:^|\s|\/)uci\s+(?:\S+\s+)*(?:set\s+network\.lan\.(?:ipaddr|gateway)|delete\s+network\.lan)(?=[.=\s]|$)/.test(command)) {
      reject(line, "LAN configuration change", "修改 LAN 配置", "Changing or deleting the LAN configuration can cut off router access.", "修改或删除 LAN 配置可能导致路由器失联。");
    }
    if (/(?:^|\s)(?:\/(?:usr\/)?s?bin\/)?passwd(?:\s|$)/.test(command)) {
      reject(line, "Password change", "修改密码", "Changing a password may lock out the administrator.", "修改密码可能导致管理员无法登录。");
    }
  }
  return findings;
}
function intervalSeconds(text) {
  const units = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
  if (!/^(?:\d+[smhdw])*\d+[smhdw]?$/.test(text))
    return NaN;
  let seconds = 0;
  for (const part of text.matchAll(/(\d+)([smhdw]?)/g)) {
    seconds += Number(part[1]) * (units[part[2]] ?? 1);
  }
  return seconds;
}
function auditSshConfigText(content, clientOs) {
  const findings = [];
  let block = { line: 0, universal: true };
  const blocks = [block];
  for (const { text, line } of lines(content)) {
    const [key, value, extra] = text.toLowerCase().split(/\s*=\s*|\s+/, 3);
    if (key === "host" || key === "match") {
      const universal = !extra && (key === "host" ? value === "*" : value === "all");
      block = { line, universal };
      blocks.push(block);
    } else if (key === "serveraliveinterval" && block.interval === void 0) {
      block.interval = intervalSeconds(value ?? "");
    } else if (clientOs === "windows" && (key === "controlmaster" || key === "controlpersist") && value !== "no") {
      if (!findings.some((item) => item.ruleId === "VS-SSH-002")) {
        findings.push(finding("VS-SSH-002", "#" + line, "warning"));
      }
    }
  }
  const defaults = blocks.find((b) => b.universal && b.interval !== void 0);
  const reported = /* @__PURE__ */ new Set();
  for (const target of blocks.length > 1 ? blocks.slice(1) : blocks) {
    const source = defaults && (target.interval === void 0 || defaults.line < target.line) ? defaults : target;
    const seconds = source.interval;
    if (seconds !== void 0 && seconds > 0 && seconds <= 60)
      continue;
    if (reported.has(source.line))
      continue;
    reported.add(source.line);
    const prefix = source.line ? "#" + source.line + " " : "";
    findings.push(finding("VS-SSH-003", prefix + "ServerAliveInterval"));
  }
  return findings;
}

// ../core/dist/presets.js
function simulateStack(family, params) {
  const { rttMs = 60, jitterMs = 4, lossRate = 0, sampleCount = 100 } = params;
  if (![rttMs, jitterMs, lossRate].every(Number.isFinite) || rttMs < 0 || jitterMs < 0 || lossRate < 0 || lossRate > 1 || !Number.isInteger(sampleCount) || sampleCount < 1 || sampleCount > 1e3) {
    throw new RangeError("Expected nonnegative timings, loss in [0, 1] and 1–1000 samples");
  }
  const failed = Math.round(sampleCount * lossRate);
  const samples = [];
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
function createSimulatedProbe(params = {}) {
  const ipv4 = params.ipv4 === false ? void 0 : simulateStack(4, { ...params, ...params.ipv4 });
  const ipv6 = params.ipv6 ? simulateStack(6, { ...params, ...params.ipv6 }) : void 0;
  const preferredFamily = choosePreferredFamily(ipv4, ipv6);
  const tcpConnectMs = (preferredFamily === 6 ? ipv6 : ipv4)?.p50Ms;
  const bannerMs = (tcpConnectMs ?? 0) + (params.bannerDelayMs ?? 80);
  const mtu = params.mtu ?? 1500;
  const pmtu = params.pmtu ?? {
    status: "measured",
    mtu,
    mss: mtu - (preferredFamily === 6 ? 60 : 40),
    bottleneckRisk: mtu < 1400 ? "severe" : mtu <= 1450 ? "tunnel" : mtu <= 1492 ? "pppoe" : "none"
  };
  return {
    version: CORE_VERSION,
    timestamp: params.timestamp ?? "2026-01-01T00:00:00.000Z",
    host: params.host ?? "simulated.example.invalid",
    label: params.label,
    port: params.port ?? 22,
    ipv4,
    ipv6,
    preferredFamily,
    pmtu,
    remote: params.remote,
    sshBanner: preferredFamily === "none" ? { reachable: false, error: "timeout" } : {
      reachable: true,
      tcpConnectMs,
      bannerMs,
      totalMs: bannerMs,
      protocolVersion: "2.0",
      software: "OpenSSH"
    }
  };
}
var micro = {
  arch: "x86_64",
  isOci: true,
  ramMb: 1024,
  diskTotalGb: 47,
  swapMb: 0,
  congestionControl: "cubic",
  hasIptablesReject: true,
  mtuProbing: 0
};
var arm = {
  arch: "aarch64",
  isOci: true,
  ramMb: 24576,
  diskTotalGb: 47,
  congestionControl: "bbr",
  hasIptablesReject: false,
  mtuProbing: 1
};
var seoul = "seoul-amd.example.invalid";
var PRESET_SCENARIOS = [
  {
    id: "oci-seoul-amd-pppoe",
    label: "Seoul AMD Micro",
    labelZh: "首尔 AMD 微型实例",
    description: "A 1 GB host behind a PPPoE path with occasional loss.",
    descriptionZh: "1 GB 主机经过 PPPoE 链路，偶有丢包。",
    reports: [createSimulatedProbe({
      host: seoul,
      rttMs: 52,
      jitterMs: 12,
      lossRate: 0.02,
      mtu: 1492,
      remote: { ...micro }
    })],
    options: { profileId: "oci-amd-micro", clientOs: "windows" }
  },
  {
    id: "oci-sanjose-arm-dualstack",
    label: "San Jose A1 dual stack",
    labelZh: "圣何塞 A1 双栈",
    description: "An A1 instance with a faster transpacific IPv6 path.",
    descriptionZh: "A1 实例的跨太平洋 IPv6 路径时延更低。",
    reports: [createSimulatedProbe({
      host: "sanjose-arm.example.invalid",
      rttMs: 235,
      jitterMs: 28,
      ipv6: { rttMs: 158, jitterMs: 6 },
      remote: { ...arm }
    })],
    options: { profileId: "oci-arm-a1-max", clientOs: "macos", bandwidthMbps: 2e3 }
  },
  {
    id: "oci-multi-region",
    label: "OCI region comparison",
    labelZh: "OCI 跨区域比较",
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
    id: "oci-before-after",
    label: "Before and after",
    labelZh: "优化前后",
    description: "Compare two measurements after a route change and host tuning.",
    descriptionZh: "比较更换路由和调整主机参数前后的两次测量。",
    reports: [
      createSimulatedProbe({ host: seoul, rttMs: 214, jitterMs: 40, lossRate: 0.08, mtu: 1450, remote: { ...micro } }),
      createSimulatedProbe({
        host: seoul,
        rttMs: 66,
        jitterMs: 5,
        mtu: 1492,
        timestamp: "2026-01-01T01:00:00.000Z",
        remote: { ...micro, swapMb: 2048, congestionControl: "bbr", mtuProbing: 1, hasIptablesReject: false }
      })
    ],
    options: { profileId: "oci-amd-micro" }
  }
];
function n1(tuned) {
  return {
    osFamily: "openwrt",
    distro: "OpenWrt 23.05",
    arch: "aarch64",
    kernel: "6.1",
    ramMb: 2048,
    cpuCores: 4,
    sshDaemon: "dropbear",
    isSideRouter: true,
    lanIface: "br-lan",
    wanMtu: 1492,
    availableCongestion: ["reno", "cubic", "bbr"],
    congestionControl: tuned ? "bbr" : "cubic",
    availableQdiscs: ["pfifo_fast", "fq_codel", "fq"],
    defaultQdisc: tuned ? "fq_codel" : "pfifo_fast",
    rpFilter: tuned ? 0 : 1,
    acceptRedirects: tuned ? 0 : 1,
    mtuFixEnabled: tuned,
    conntrackMax: tuned ? 65536 : 16384,
    conntrackCount: 13200,
    conntrackTcpEstablished: tuned ? 7200 : 300,
    flowOffloading: 0,
    packetSteering: tuned
  };
}
var ROUTER_PRESETS = [
  {
    id: "openwrt-n1-before",
    label: "Phicomm N1 · Before tuning",
    labelZh: "斐讯 N1 旁路由 · 优化前",
    profileId: "openwrt-arm-side",
    snapshot: n1(false)
  },
  {
    id: "openwrt-n1-after",
    label: "Phicomm N1 · After tuning",
    labelZh: "斐讯 N1 旁路由 · 优化后",
    profileId: "openwrt-arm-side",
    snapshot: n1(true)
  }
];

// dist/manifest.js
var INPUT_DEFAULTS = {
  profile: "oci-amd-micro",
  "client-os": "linux",
  locale: "en",
  "fail-on": "error",
  "write-summary": "true",
  annotate: "true",
  "comment-pr": "false"
};

// dist/inputs.js
var InputError = class extends Error {
};
function parseInputs(env = process.env) {
  function read(name) {
    const key = "INPUT_" + name.toUpperCase();
    return (env[key] ?? env[key.replaceAll("-", "_")])?.trim();
  }
  function choice(name, choices) {
    const value = read(name)?.toLowerCase() || INPUT_DEFAULTS[name];
    const match = choices.find((option) => option === value);
    if (!match)
      throw new InputError("Expected " + name + " to be one of " + choices.join(", "));
    return match;
  }
  const enabled = (name) => choice(name, ["true", "false"]) === "true";
  const files = read("files");
  const paths = files?.split(/[\r\n,]/).map((item) => item.trim()).filter(Boolean) ?? [];
  if (files && !paths.length)
    throw new InputError("Expected at least one file or directory");
  return {
    files: paths,
    profile: choice("profile", VPS_PROFILES.map((profile) => profile.id)),
    clientOs: choice("client-os", ["linux", "macos", "windows"]),
    locale: choice("locale", ["en", "zh"]),
    failOn: choice("fail-on", ["error", "warning", "info", "none"]),
    writeSummary: enabled("write-summary"),
    annotate: enabled("annotate"),
    commentPr: enabled("comment-pr"),
    githubToken: read("github-token"),
    workingDirectory: read("working-directory") || "."
  };
}

// ../generator/dist/sanitize.js
function positiveInteger(value, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new RangeError("Expected an integer between 1 and " + max);
  }
  return value;
}
function sanitizePort(value) {
  return positiveInteger(value, 65535);
}

// ../generator/dist/server-scripts.js
var swapPath = "/swapfile-vps-smooth";
var fstabLine = swapPath + " none swap sw 0 0 # vps-smooth-managed";

// dist/probe.js
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
var string = (v) => typeof v === "string";
var bool = (v) => typeof v === "boolean";
var number = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
var integer = (v) => number(v) && Number.isSafeInteger(v);
function port(value) {
  if (typeof value !== "number")
    return false;
  try {
    return sanitizePort(value) === value;
  } catch {
    return false;
  }
}
var known = (...values) => (v) => values.includes(v);
function optional(object, checks) {
  return Object.entries(checks).every(([key, check]) => object[key] === void 0 || check(object[key]));
}
function sample(v) {
  return record(v) && integer(v.seq) && bool(v.ok) && optional(v, {
    rttMs: number,
    detail: string,
    error: known("timeout", "refused", "unreachable", "reset", "dns", "other")
  });
}
function stack(v, family) {
  return record(v) && v.family === family && integer(v.sent) && integer(v.received) && Number(v.received) <= Number(v.sent) && number(v.lossRate) && Number(v.lossRate) <= 1 && Array.isArray(v.samples) && v.samples.every(sample) && optional(v, {
    address: string,
    minMs: number,
    p50Ms: number,
    p95Ms: number,
    maxMs: number,
    meanMs: number,
    jitterMs: number
  });
}
function isHostProbeReport(v) {
  return record(v) && typeof v.host === "string" && !!v.host.trim() && port(v.port) && string(v.version) && string(v.timestamp) && known(4, 6, "none")(v.preferredFamily) && optional(v, {
    label: string,
    ipv4: (value) => stack(value, 4),
    ipv6: (value) => stack(value, 6),
    sshBanner: (b) => record(b) && bool(b.reachable) && optional(b, {
      banner: string,
      tcpConnectMs: number,
      bannerMs: number,
      totalMs: number,
      protocolVersion: string,
      software: string,
      error: string
    }),
    pmtu: (p) => record(p) && known("measured", "icmp-blocked", "skipped", "error")(p.status) && known("none", "pppoe", "tunnel", "severe")(p.bottleneckRisk) && optional(p, { mtu: number, mss: number, detail: string }),
    remote: (r) => record(r) && optional(r, {
      arch: string,
      kernel: string,
      kernelMajor: number,
      kernelMinor: number,
      ramMb: number,
      swapMb: number,
      diskTotalGb: number,
      diskUsedPct: number,
      congestionControl: string,
      defaultQdisc: string,
      availableCongestion: (a) => Array.isArray(a) && a.every(string),
      mtuProbing: number,
      hasIptablesReject: bool,
      sshPort: port,
      passwordAuthEnabled: bool,
      rootLoginPolicy: string,
      journalUsedMb: number,
      isOci: bool
    })
  });
}

// dist/files.js
var reportDirectory = ".vps-smooth-tmp";
var ignored = /* @__PURE__ */ new Set([".git", "node_modules", reportDirectory]);
function assertInside(workspace, file) {
  const path = (0, import_node_path.relative)(workspace, file);
  if ((0, import_node_path.isAbsolute)(path) || path === ".." || path.startsWith(".." + import_node_path.sep)) {
    throw new InputError("Path escapes GITHUB_WORKSPACE");
  }
}
function resolveWorkspacePath(input, base, workspace) {
  const path = (0, import_node_path.resolve)(base, input);
  assertInside(workspace, path);
  let real;
  try {
    real = (0, import_node_fs.realpathSync)(path);
  } catch {
    throw new InputError("Cannot resolve a path in files or working-directory");
  }
  assertInside(workspace, real);
  return real;
}
function createReportDirectory(workspace) {
  const parent = (0, import_node_path.join)(workspace, reportDirectory);
  (0, import_node_fs.mkdirSync)(parent, { recursive: true });
  if (!(0, import_node_fs.lstatSync)(parent).isDirectory())
    throw new InputError("Unsafe report directory");
  return (0, import_node_fs.mkdtempSync)((0, import_node_path.join)(parent, "audit-"));
}
function classify(file, explicit) {
  const name = (0, import_node_path.basename)(file).toLowerCase();
  if (name.endsWith(".json") && (explicit || name.includes("probe") || name.startsWith("vps-smooth"))) {
    return "probe";
  }
  if (name === "ssh_config" || name.endsWith(".sshconfig") || name === "config" && (0, import_node_path.basename)((0, import_node_path.dirname)(file)) === ".ssh")
    return "ssh";
  if (name === "router-apply.sh" || name === "router-rollback.sh")
    return "router";
  if (name === "apply.sh" || name.endsWith(".conf") && (explicit || name.includes("vps-smooth")) || explicit && name.endsWith(".sh"))
    return "sysctl";
  if (explicit)
    throw new InputError("Unsupported file type in files");
}
function load(file, workspace, explicit) {
  const kind = classify(file, explicit);
  if (!kind)
    return;
  const path = (0, import_node_path.relative)(workspace, file).split(import_node_path.sep).join("/");
  const content = (0, import_node_fs.readFileSync)(file, "utf8").replace(/^\uFEFF/, "");
  if (kind === "probe") {
    let probe;
    try {
      probe = JSON.parse(content);
    } catch {
    }
    if (isHostProbeReport(probe))
      return { path, kind, probe };
    if (explicit)
      throw new InputError("Expected a valid HostProbeReport in the specified JSON file");
    return;
  }
  const name = (0, import_node_path.basename)(file).toLowerCase();
  if (!explicit && name === "apply.sh" && !/\bvps[- ]smooth\b/i.test(content))
    return;
  if (kind === "sysctl" && name === "99-vps-smooth-router.conf") {
    return { path, kind, content, routerConfig: true };
  }
  return { path, kind, content };
}
function* auditFiles(workspace, inputs) {
  const base = resolveWorkspacePath(inputs.workingDirectory, workspace, workspace);
  if (!(0, import_node_fs.statSync)(base).isDirectory())
    throw new InputError("Expected a directory for working-directory");
  const candidates = /* @__PURE__ */ new Map();
  function collect(dir) {
    for (const entry of (0, import_node_fs.readdirSync)(dir, { withFileTypes: true })) {
      const file = (0, import_node_path.join)(dir, entry.name);
      if (entry.isDirectory() && !ignored.has(entry.name))
        collect(file);
      if (entry.isFile() && !candidates.has(file) && classify(file, false))
        candidates.set(file, false);
    }
  }
  for (const item of inputs.files.length ? inputs.files : ["."]) {
    const file = resolveWorkspacePath(item, base, workspace);
    const stat = (0, import_node_fs.statSync)(file);
    if (stat.isDirectory())
      collect(file);
    else if (stat.isFile())
      candidates.set(file, true);
    else
      throw new InputError("Expected a regular file or directory");
  }
  for (const file of [...candidates.keys()].sort()) {
    const result = load(file, workspace, candidates.get(file));
    if (result)
      yield result;
  }
}

// dist/github.js
var import_node_fs2 = require("node:fs");
function writeOutputs(outputs, env) {
  if (!env.GITHUB_OUTPUT)
    return;
  const lines2 = Object.entries(outputs).map(([name, value]) => {
    if (/[\r\n]/.test(String(value)))
      throw new InputError("Invalid multiline output path");
    return name + "=" + value + "\n";
  });
  (0, import_node_fs2.appendFileSync)(env.GITHUB_OUTPUT, lines2.join(""));
}
function escapeData(value) {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}
function escapeProperty(value) {
  return escapeData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
}
function annotationCommand(f, locale) {
  const title = f.ruleId + " " + (locale === "zh" ? f.titleZh : f.title);
  const message = locale === "zh" ? f.messageZh + " " + f.recommendationZh : f.message + " " + f.recommendation;
  return "::" + f.severity + " file=" + escapeProperty(f.file) + (f.line ? ",line=" + f.line : "") + ",title=" + escapeProperty(title) + "::" + escapeData(message);
}
function limitMarkdown(markdown, maxBytes) {
  const bytes = Buffer.from(markdown);
  if (bytes.length <= maxBytes)
    return markdown;
  const end = bytes.lastIndexOf(10, maxBytes - 16);
  return bytes.toString("utf8", 0, Math.max(0, end)) + "\n\n…\n";
}
function writeStepSummary(markdown, env) {
  if (env.GITHUB_STEP_SUMMARY)
    (0, import_node_fs2.appendFileSync)(env.GITHUB_STEP_SUMMARY, limitMarkdown(markdown, 1024 * 1024));
}
var PR_COMMENT_MARKER = "<!-- vps-smooth-report -->";
function pullRequestNumber(env) {
  if (env.GITHUB_EVENT_NAME && !["pull_request", "pull_request_target"].includes(env.GITHUB_EVENT_NAME))
    return;
  if (env.GITHUB_EVENT_PATH) {
    const event = JSON.parse((0, import_node_fs2.readFileSync)(env.GITHUB_EVENT_PATH, "utf8"));
    if (event.pull_request)
      return event.pull_request.number ?? event.number;
  }
  return Number(env.GITHUB_REF?.match(/^refs\/pull\/(\d+)\//)?.[1]);
}
async function updatePullRequestComment(markdown, credential, env, request = fetch) {
  const number2 = pullRequestNumber(env);
  if (!number2 || !Number.isSafeInteger(number2) || number2 < 1)
    return false;
  if (!credential)
    throw new InputError("comment-pr requires github-token");
  const repo = env.GITHUB_REPOSITORY;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new InputError("Invalid GITHUB_REPOSITORY");
  const api = new URL(env.GITHUB_API_URL || "https://api.github.com");
  if (api.protocol !== "https:")
    throw new InputError("Expected an HTTPS GitHub API");
  const issues = api.href.replace(/\/$/, "") + "/repos/" + repo + "/issues";
  const comments = issues + "/" + number2 + "/comments";
  const body = limitMarkdown(PR_COMMENT_MARKER + "\n" + markdown, 65536);
  const headers = new Headers({ accept: "application/vnd.github+json", "content-type": "application/json" });
  headers.set(["author", "ization"].join(""), ["Bearer", credential].join(" "));
  async function send(url, method) {
    const response = await request(url, {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15e3),
      body: method === "GET" ? void 0 : JSON.stringify({ body })
    });
    if (!response.ok)
      throw new InputError("GitHub comment request failed (HTTP " + response.status + ")");
    return response;
  }
  for (let page = 1; ; page++) {
    const response = await send(comments + "?per_page=100&page=" + page, "GET");
    const entries = await response.json();
    if (!Array.isArray(entries))
      throw new InputError("Invalid GitHub comments response");
    const found = entries.find((entry) => Number.isSafeInteger(entry.id) && entry.body?.startsWith(PR_COMMENT_MARKER));
    if (found) {
      if (found.body !== body)
        await send(issues + "/comments/" + found.id, "PATCH");
      return true;
    }
    if (entries.length < 100)
      break;
  }
  await send(comments, "POST");
  return true;
}

// dist/report.js
function grade2(score) {
  if (score >= 90)
    return "A";
  if (score >= 80)
    return "B";
  if (score >= 70)
    return "C";
  if (score >= 60)
    return "D";
  return "F";
}
function audit(file, { profile, clientOs }) {
  if (file.kind === "probe") {
    const plan = analyzeLinkAndPlan(file.probe, { profileId: profile, clientOs });
    return { score: plan.summary.score, findings: plan.findings };
  }
  let findings;
  if (file.kind === "ssh") {
    findings = auditSshConfigText(file.content, clientOs);
  } else if (file.kind === "sysctl" && !file.routerConfig) {
    findings = auditSysctlText(file.content, profile);
  } else {
    const content = file.content.endsWith("\\") ? file.content + "\n" : file.content;
    findings = auditRouterScriptText(content);
    if (file.kind === "sysctl") {
      const settings = auditSysctlText(file.content, profile).filter((f) => f.ruleId !== "VS-OCI-003");
      findings.push(...settings);
    }
  }
  const penalty = { error: 25, warning: 10, info: 0 };
  const cost = findings.reduce((total, f) => total + penalty[f.severity], 0);
  return { score: Math.max(0, 100 - cost), findings };
}
function aggregate(files, inputs) {
  const counts = { error: 0, warning: 0, info: 0 };
  const findings = [];
  const results = [];
  let total = 0;
  for (const file of files) {
    const result = audit(file, inputs);
    total += result.score;
    results.push({ path: file.path, kind: file.kind, score: result.score });
    for (const { evidence, ...finding2 } of result.findings) {
      counts[finding2.severity]++;
      const line = file.kind !== "probe" && evidence?.match(/^#(\d+)\b/)?.[1];
      findings.push({ ...finding2, file: file.path, ...line && { line: Number(line) } });
    }
  }
  if (!results.length)
    throw new InputError("No VPS Smooth files found to audit");
  const score = Math.round(total / results.length);
  const order = { none: 0, error: 1, warning: 2, info: 3 };
  const passed = !findings.some((f) => order[f.severity] <= order[inputs.failOn]);
  return { score, grade: grade2(score), counts, passed, files: results, findings };
}
function fileName(path) {
  const text = path.replace(/[\r\n]/g, " ");
  const fence = "`".repeat(Math.max(0, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length)) + 1);
  return fence + " " + text + " " + fence;
}
function formatMarkdown(report, locale) {
  const zh = locale === "zh";
  const { counts, score, grade: grade3, passed } = report;
  const severity = zh ? { error: "错误", warning: "警告", info: "提示" } : { error: "Error", warning: "Warning", info: "Info" };
  const status = passed ? zh ? "通过" : "Passed" : zh ? "未通过" : "Failed";
  const lines2 = [
    zh ? "## VPS Smooth 静态审计" : "## VPS Smooth static audit",
    "",
    "**" + status + "** · " + (zh ? "评分" : "Score") + " **" + score + "/100 (" + grade3 + ")**",
    "",
    zh ? "| 错误 | 警告 | 提示 |" : "| Errors | Warnings | Info |",
    "| --- | --- | --- |",
    "| " + counts.error + " | " + counts.warning + " | " + counts.info + " |",
    "",
    zh ? "### 已审计文件" : "### Audited files",
    "",
    ...report.files.map((file) => "- " + fileName(file.path) + " (" + file.score + "/100)"),
    "",
    zh ? "### 发现的问题" : "### Findings",
    ""
  ];
  if (!report.findings.length)
    lines2.push(zh ? "未发现问题。" : "No findings.");
  for (const f of report.findings) {
    const where = fileName(f.file + (f.line ? "#" + f.line : ""));
    lines2.push("- **" + severity[f.severity] + " · " + f.ruleId + "** " + where + " — " + (zh ? f.titleZh : f.title) + "  ", "  " + (zh ? f.messageZh : f.message) + " " + (zh ? f.recommendationZh : f.recommendation));
  }
  return lines2.join("\n") + "\n";
}

// dist/action.js
async function runAction(env = process.env) {
  const inputs = parseInputs(env);
  const workspace = (0, import_node_fs3.realpathSync)(env.GITHUB_WORKSPACE || process.cwd());
  const report = aggregate(auditFiles(workspace, inputs), inputs);
  const markdown = formatMarkdown(report, inputs.locale);
  const dir = createReportDirectory(workspace);
  const outputs = {
    score: report.score,
    grade: report.grade,
    "error-count": report.counts.error,
    "warning-count": report.counts.warning,
    "info-count": report.counts.info,
    passed: report.passed,
    "report-json-path": (0, import_node_path2.join)(dir, "report.json"),
    "report-markdown-path": (0, import_node_path2.join)(dir, "report.md")
  };
  (0, import_node_fs3.writeFileSync)(outputs["report-json-path"], JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  (0, import_node_fs3.writeFileSync)(outputs["report-markdown-path"], markdown, { flag: "wx" });
  writeOutputs(outputs, env);
  if (inputs.writeSummary)
    writeStepSummary(markdown, env);
  if (inputs.annotate) {
    for (const finding2 of report.findings) {
      if (finding2.severity !== "info")
        console.log(annotationCommand(finding2, inputs.locale));
    }
  }
  if (inputs.commentPr)
    await updatePullRequestComment(markdown, inputs.githubToken, env);
  return { report, markdown, outputs };
}

// dist/main.js
runAction().then(({ outputs }) => {
  if (!outputs.passed)
    process.exitCode = 1;
}).catch((error) => {
  const message = error instanceof InputError ? error.message : "Unable to complete the audit";
  console.error("VPS Smooth: " + message);
  process.exitCode = 1;
});
