import type { RemoteSystemSnapshot, RouterSystemSnapshot } from "@vps-smooth/core";
import { escape, icon, num, type Icon, type T } from "./ui.js";

type Snapshot = RemoteSystemSnapshot | RouterSystemSnapshot;
const missing = "—";

function formatUptime(seconds: number | undefined, t: T) {
  if (seconds === undefined) return missing;
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  if (seconds < 60) return Math.floor(seconds) + t(" 秒", "s");
  return [
    days && days + t(" 天", "d"),
    (days || hours) && hours + t(" 小时", "h"),
    minutes + t(" 分钟", "m")
  ].filter(Boolean).join(" ");
}

const virtualDrivers = /^(?:virtio|veth|vmxnet|hv_netvsc|ena|xen_netfront|gve)/i;

function formatLinkSpeed({ linkSpeedMbps: speed, linkDuplex, nicDriver }: Snapshot, t: T, virtual: boolean) {
  if (!speed) {
    if (virtual) return t("虚拟网卡（云平台动态分配）", "Virtual NIC (cloud-managed speed)");
    if (nicDriver && virtualDrivers.test(nicDriver)) {
      return t("虚拟网卡（宿主机动态分配）", "Virtual NIC (host-managed speed)");
    }
    return missing;
  }
  const rate = speed >= 1000 ? `${speed / 1000} Gbps (${speed} Mbps)` : `${speed} Mbps`;
  const duplex = linkDuplex === "full" ? t("全双工", "Full duplex")
    : linkDuplex === "half" ? t("半双工", "Half duplex") : "";
  return duplex ? rate + " · " + duplex : rate;
}

function row(label: string, value?: string | number) {
  return `<div><dt>${escape(label)}</dt><dd>${escape(value === "" ? missing : value ?? missing)}</dd></div>`;
}

function tile(name: Icon, title: string, rows: string) {
  return `<section class="specTile"><h5 class="row">${icon(name)}${escape(title)}</h5><dl>${rows}</dl></section>`;
}

// All capacities enter in MiB. Keep a single unit on each side of a ratio.
function capacity(value: number | undefined, gib: boolean) {
  if (value === undefined) return missing;
  return gib ? (value / 1024).toFixed(1) : num(value);
}

function usage(label: string, used?: number, total?: number, percent?: number, disk = false) {
  const gib = (total ?? used ?? 0) >= 1024;
  const unit = gib ? " GiB" : " MiB";
  const ratio = used === undefined && total === undefined ? missing
    : `${capacity(used, gib)} / ${capacity(total, gib)}${unit}`;
  const pct = percent ?? (total && used !== undefined ? used / total * 100 : undefined);
  const text = disk && pct !== undefined ? `${ratio} · ${num(pct)}%` : ratio;
  const bar = pct === undefined ? "" :
    `<dd class="usageBar"><progress value="${Math.min(100, pct)}" max="100" aria-label="${escape(label)}"></progress></dd>`;
  return `<div class="usage"><dt>${escape(label)}</dt><dd>${text}</dd>${bar}</div>`;
}

function storage(t: T, used?: number, total?: number, available?: number, percent?: number) {
  const gib = (total ?? available ?? 0) >= 1024;
  return usage(t("已用 / 总量", "Used / Total"), used, total, percent, true)
    + row(t("可用", "Available"), available === undefined ? missing : capacity(available, gib) + (gib ? " GiB" : " MiB"));
}

function renderSpecs(info: Snapshot, t: T, disk: string, nic: string, stack = "") {
  const daemon = info.sshDaemon === "openssh" ? "OpenSSH" : info.sshDaemon === "dropbear" ? "Dropbear" : missing;
  const system = row(t("发行版", "OS"), info.distro) + row(t("主机名", "Hostname"), info.hostname)
    + row(t("架构", "Architecture"), info.arch) + row(t("内核", "Kernel"), info.kernel)
    + row(t("运行时间", "Uptime"), formatUptime(info.uptimeSec, t)) + row(t("SSH 服务", "SSH daemon"), daemon);
  const cpu = row(t("型号", "Model"), info.cpuModel) + row(t("核心", "Cores"), num(info.cpuCores, t(" 核", " cores")))
    + row(t("平均负载", "Load Avg"), info.loadAvg?.trim().replace(/[,\s]+/g, ", "));
  const memory = usage("RAM", info.ramUsedMb, info.ramMb) + usage("Swap", info.swapUsedMb, info.swapMb);
  const network = nic + row(t("网关", "Gateway"), info.gatewayIp) + row(t("驱动", "Driver"), info.nicDriver);
  const security = row(t("拥塞控制", "Congestion"), info.congestionControl)
    + row(t("队列", "Queue"), info.defaultQdisc) + row(t("防火墙", "Firewall"), info.firewallBackend) + stack;
  return `<section class="deviceSpecs">
    <h4 class="row">${icon("pulse")}${t("设备硬件与网络参数", "Device Hardware & Network Specs")}</h4>
    <div class="specGrid">
      ${tile("clock", t("系统与运行", "System & Uptime"), system)}
      ${tile("chip", "CPU", cpu)}
      ${tile("layers", t("内存与 Swap", "RAM & Swap"), memory)}
      ${tile("server", t("硬盘 / 闪存空间", "Storage"), disk)}
      ${tile("network", t("网卡与协商速率", "NIC & Link Speed"), network)}
      ${tile("shield", t("网络栈与安全", "Network Stack"), security)}
    </div>
  </section>`;
}

function link(info: Snapshot, t: T, iface?: string, mtu?: number, virtual = false) {
  const state = info.linkState && info.linkState !== "unknown" ? info.linkState.toUpperCase() : missing;
  return row(t("接口", "Interface"), iface) + row(t("协商速率", "Speed"), formatLinkSpeed(info, t, virtual))
    + row(t("链路状态", "Link state"), state) + row("MTU", mtu);
}

export function renderVpsSpecs(info: RemoteSystemSnapshot, t: T) {
  const mib = (gb?: number) => gb === undefined ? undefined : gb * 1024;
  const disk = storage(t, mib(info.diskUsedGb), mib(info.diskTotalGb), mib(info.diskAvailGb), info.diskUsedPct);
  const nic = link(info, t, info.netIface, info.netMtu, true)
    + row("IPv4", info.ipv4Addr) + row("IPv6", info.ipv6Addr);
  return renderSpecs(info, t, disk, nic);
}

export function renderRouterSpecs(info: RouterSystemSnapshot, t: T) {
  const enabled = (value?: boolean | number) => value === undefined ? missing : value ? t("开启", "On") : t("关闭", "Off");
  let disk = storage(t, info.diskUsedMb, info.diskTotalMb, info.diskAvailMb, info.diskUsedPct);
  if (info.osFamily === "openwrt" || info.overlayAvailMb !== undefined) {
    disk += row(t("/overlay 可用", "/overlay free"), num(info.overlayAvailMb, " MiB"));
  }
  const nic = link(info, t, info.netIface ?? info.lanIface, info.wanMtu)
    + row("LAN IP", info.lanIp) + row("WAN IP", info.wanIp);
  const stack = row("conntrack", `${num(info.conntrackCount)} / ${num(info.conntrackMax)}`)
    + row("rp_filter", info.rpFilter) + row("mtu_fix", enabled(info.mtuFixEnabled))
    + row(t("TCP 超时", "TCP timeout"), num(info.conntrackTcpEstablished, " s"))
    + row(t("流量分载", "Flow Offloading"), enabled(info.flowOffloading));
  const distro = info.distro ?? (info.osFamily === "openwrt" ? "OpenWrt" : info.osFamily === "linux" ? "Linux" : undefined);
  return renderSpecs({ ...info, distro }, t, disk, nic, stack);
}
