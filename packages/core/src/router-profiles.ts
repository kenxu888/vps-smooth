import type { RouterProfile, RouterProfileId, RouterSystemSnapshot } from "./types.js";

export const ROUTER_PROFILES: readonly RouterProfile[] = [
  {
    id: "openwrt-arm-side", osFamily: "openwrt", role: "side-router", arch: "arm64",
    label: "OpenWrt / ImmortalWrt ARM side router", labelZh: "OpenWrt / ImmortalWrt ARM 旁路由",
    defaultRamMb: 2048, defaultConntrackMax: 65536,
    description: "For Phicomm N1, Raspberry Pi and NanoPi. Allow asymmetric paths with rp_filter=0, clamp MSS with mtu_fix and tune BBR, fq_codel, conntrack and multi-core packet steering.",
    descriptionZh: "适用于斐讯 N1、树莓派和 NanoPi。通过 rp_filter=0 防止非对称路由丢包，配合 mtu_fix、BBR、fq_codel、连接跟踪和多核数据包调度。"
  },
  {
    id: "openwrt-x86-main", osFamily: "openwrt", role: "main-router", arch: "amd64",
    label: "OpenWrt / ImmortalWrt x86 main router", labelZh: "OpenWrt / ImmortalWrt x86 软路由（主路由）",
    defaultRamMb: 4096, defaultConntrackMax: 131072,
    description: "Use mtu_fix for PPPoE and size conntrack for many connections. Check flow offloading before using CAKE or fq_codel to reduce bufferbloat.",
    descriptionZh: "为 PPPoE 启用 mtu_fix，按高并发需求配置连接跟踪。使用 CAKE 或 fq_codel 缓解缓冲膨胀前，检查流量分载是否会绕过队列。"
  },
  {
    id: "linux-gateway", osFamily: "linux", role: "gateway", arch: "auto",
    label: "Linux gateway / transparent proxy", labelZh: "Linux 网关 / 透明代理主机",
    defaultRamMb: 2048, defaultConntrackMax: 65536,
    description: "Keep forwarding stable with systemd and sysctl. Check BBR support, conntrack capacity and TCP MSS clamping on the forwarding path.",
    descriptionZh: "通过 systemd 和 sysctl 保持转发稳定，检查 BBR 支持、连接跟踪容量与转发路径的 TCP MSS 钳制。"
  }
];

export function getRouterProfile(id: RouterProfileId): RouterProfile {
  const profile = ROUTER_PROFILES.find(item => item.id === id);
  if (!profile) throw new RangeError("Unknown router profile");
  return profile;
}

export function inferRouterProfile(snapshot: RouterSystemSnapshot = {}): RouterProfile {
  const openwrt = snapshot.osFamily !== undefined
    ? snapshot.osFamily === "openwrt"
    : /(?:open|immortal)wrt/i.test(snapshot.distro ?? "") ||
      (!snapshot.distro && (snapshot.sshDaemon === "dropbear" || snapshot.isSideRouter));
  if (!openwrt) return getRouterProfile("linux-gateway");
  const x86 = /^(?:x86|amd64|i[3-6]86)/i.test(snapshot.arch ?? "");
  const side = snapshot.isSideRouter ?? !x86;
  return getRouterProfile(side ? "openwrt-arm-side" : "openwrt-x86-main");
}
