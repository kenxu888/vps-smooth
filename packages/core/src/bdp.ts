import type {
  AnalyzePlanOptions, HostProbeReport, MemoryPlan, RemoteSystemSnapshot, SshClientPlan, SysctlParam, VpsProfile
} from "./types.js";
import { getVpsProfile, inferProfileFromRemote } from "./profiles.js";
import { computeBdpBytes, linkMetrics } from "./scoring.js";

const MIB = 1024 * 1024;

// Report measured capacity when available, even between profile sizes.
export function ramCapacityMb(profile: VpsProfile, remote?: RemoteSystemSnapshot): number {
  const observed = remote?.ramMb;
  return observed && Number.isFinite(observed) && observed > 0 ? observed : profile.ramMb;
}

export function bufferCapBytes(ramMb: number): number {
  // Leave room for kernel-reserved memory on nominal 12/24 GiB hosts.
  if (ramMb >= 22 * 1024) return 64 * MIB;
  if (ramMb >= 8 * 1024) return 32 * MIB;
  return (ramMb <= 2048 ? 8 : 16) * MIB;
}

export function computeMemoryPlan(profile: VpsProfile, remote?: RemoteSystemSnapshot): MemoryPlan {
  const ram = ramCapacityMb(profile, remote);
  const small = ram <= 2048;
  const enableSwapfile = small && (remote?.swapMb ?? 0) < 2048;
  return {
    enableZram: small, zramMb: small ? Math.floor(ram / 2) : 0,
    enableSwapfile, swapfileMb: enableSwapfile ? 2048 : 0,
    swappiness: small ? 30 : 10, vfsCachePressure: small ? 100 : 50,
    journalMaxUseMb: small ? 128 : 256,
    reason: small
      ? "Use half of RAM as the zram size limit, add disk swap if needed and limit journal growth."
      : "Keep existing swap, avoid additional swap files and bound journal usage.",
    reasonZh: small
      ? "将 zram 容量上限设为内存的一半，按需添加磁盘交换文件并限制日志增长。"
      : "保留已有交换空间，无需新增交换文件，限制日志占用。"
  };
}

export function computeSysctlPlan(
  probe: HostProbeReport, profile: VpsProfile, bandwidthMbps: number
): SysctlParam[] {
  const link = linkMetrics(probe);
  // Never exceed either the measured host limit or the selected profile limit.
  const ram = Math.min(profile.ramMb, ramCapacityMb(profile, probe.remote));
  const memory = computeMemoryPlan(profile, probe.remote);
  const cap = bufferCapBytes(ram);
  const bdp = computeBdpBytes(bandwidthMbps, link.effectiveRttMs ?? 0);
  const target = link.effectiveRttMs === undefined ? 4 * MIB : 2 ** Math.ceil(Math.log2(2 * bdp));
  const window = Math.min(cap, Math.max(2 * MIB, target));
  const backlog = 1024 * Math.max(1, Math.min(4, profile.vcpus, Math.floor(ram / 1024)));
  const risk = probe.pmtu?.bottleneckRisk ?? "none";
  const severe = risk === "severe" || link.effectiveMtu < 1400;
  const constrained = link.effectiveMtu < 1500 || risk !== "none" || link.unstable;
  const params: SysctlParam[] = [];
  function set(category: SysctlParam["category"], key: string, value: number | string, reason: string, reasonZh: string) {
    params.push({ key, value: String(value), category, reason, reasonZh });
  }

  set("congestion", "net.core.default_qdisc", "fq",
    "Pace competing flows with fair queuing.", "通过公平队列为不同连接分配发送机会。");
  set("congestion", "net.ipv4.tcp_congestion_control", "bbr",
    "Use BBR to estimate delivery rate and RTT. Check kernel support before applying.",
    "使用 BBR 估计交付速率和往返时延，应用前请确认内核支持。");

  for (const direction of ["rmem", "wmem"]) {
    set("buffers", "net.core." + direction + "_max", window,
      link.effectiveRttMs === undefined ? "No RTT measurement. Start with a 4 MiB limit."
        : `Round twice the BDP up to a power of two, bounded by 2 and ${cap / MIB} MiB for this host.`,
      link.effectiveRttMs === undefined ? "尚无 RTT 测量值，先使用 4 MiB 上限。"
        : `将两倍带宽时延积向上取为 2 的幂，根据内存将窗口限制在 2 至 ${cap / MIB} MiB。`);
    const initial = direction === "rmem" ? 131072 : 16384;
    set("buffers", "net.ipv4.tcp_" + direction, `4096 ${initial} ${window}`,
      "Start small and let TCP grow the buffer up to the socket limit.",
      "从较小的初始值开始，允许 TCP 自动调节至套接字缓冲区上限。");
  }

  set("mtu", "net.ipv4.tcp_mtu_probing", severe ? 2 : 1,
    severe ? "Severe PMTU restriction. Start with a small MSS and probe continuously."
      : constrained ? "Reduced MTU or instability warrants probing on black hole detection."
      : "Probe on demand if a path change causes an MTU black hole.",
    severe ? "路径 MTU 受限严重，从较小的 MSS 开始主动探测。"
      : constrained ? "路径 MTU 偏小或链路不稳定，检测到黑洞时启用探测。"
      : "在路由变化导致 MTU 黑洞时按需探测。");
  set("congestion", "net.ipv4.tcp_slow_start_after_idle", 0,
    "Retain the congestion window after interactive pauses.", "交互暂停后保留拥塞窗口。");
  set("congestion", "net.ipv4.tcp_fastopen", 3,
    "Allow TCP Fast Open for clients and supporting listeners.", "为客户端和支持的监听端启用 TCP 快速打开。");
  set("queue", "net.core.somaxconn", backlog,
    "Bound the accept queue by RAM and CPU count.", "按内存和处理器数量限制等待接收的连接数。");
  set("queue", "net.ipv4.tcp_max_syn_backlog", backlog,
    "Limit half-open requests during connection bursts.", "限制突发连接时的半连接队列长度。");

  const timing = link.unstable ? { time: 60, intvl: 10, probes: 3 } : { time: 300, intvl: 30, probes: 5 };
  for (const [key, value] of Object.entries(timing)) {
    set("keepalive", "net.ipv4.tcp_keepalive_" + key, value,
      link.unstable ? "Check idle sockets sooner on unstable NAT paths." : "Expire stale idle sockets with moderate traffic.",
      link.unstable ? "链路不稳定时更早检查空闲连接，降低 NAT 超时风险。" : "适度探测空闲连接，及时回收失效套接字。");
  }
  set("memory", "vm.swappiness", memory.swappiness, memory.reason, memory.reasonZh);
  set("memory", "vm.vfs_cache_pressure", memory.vfsCachePressure,
    "Balance file metadata caching against application memory.", "平衡文件元数据缓存与应用内存需求。");
  return params;
}

export const windowsNote = {
  severity: "info",
  message: "Windows OpenSSH lacks Unix socket ControlMaster multiplexing. Use separate connections.",
  messageZh: "Windows OpenSSH 不支持基于 Unix 套接字的 ControlMaster 复用，请使用独立连接。"
} as const;

export function resolveTarget(probe: HostProbeReport, options: AnalyzePlanOptions) {
  const profile = options.profileId ? getVpsProfile(options.profileId) : inferProfileFromRemote(probe.remote);
  const bandwidth = options.bandwidthMbps;
  const bandwidthMbps = bandwidth && Number.isFinite(bandwidth) && bandwidth > 0
    ? bandwidth : profile.defaultBandwidthMbps;
  return { profile, bandwidthMbps };
}

export function computeSshClientPlan(probe: HostProbeReport, options: AnalyzePlanOptions = {}): SshClientPlan {
  const { preferredFamily, effectiveRttMs, p95RttMs, unstable } = linkMetrics(probe);
  const { profile, bandwidthMbps } = resolveTarget(probe, options);
  const clientOs = options.clientOs ?? "linux";
  const controlMaster = clientOs !== "windows";
  const notes: SshClientPlan["notes"] = [];
  if (!controlMaster) notes.push({ ...windowsNote });
  if (unstable) notes.push({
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
    hostName: probe.host, port: probe.port, user: options.sshUser ?? (profile.vendor === "oci" ? "ubuntu" : "root"),
    clientOs, addressFamily: preferredFamily === 6 ? "inet6" : preferredFamily === 4 ? "inet" : "any",
    serverAliveInterval: unstable ? 15 : 30, serverAliveCountMax: unstable ? 4 : 3,
    connectTimeout: Math.min(60, Math.max(unstable ? 20 : 10, Math.ceil(tail * 0.05))),
    tcpKeepAlive: true, controlMaster, controlPersist: controlMaster ? "10m" : "no", ipQos: "cs0",
    compression: (effectiveRttMs ?? 0) > 200 && bandwidthMbps <= 20,
    proxyJump: options.proxyJump, notes
  };
}
