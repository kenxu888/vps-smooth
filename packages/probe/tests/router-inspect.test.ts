import { inferRouterProfile } from "@vps-smooth/core";
import { describe, expect, it, vi } from "vitest";
import {
  ROUTER_INSPECT_SCRIPT, SshCommandError, inspectRouterViaSsh, parseRouterSnapshot, type SshProcessRunner
} from "../src/index.js";
import { hasSh, runFixture } from "./inspect-fixture.js";

const n1 = `OS_FAMILY=openwrt
DISTRO=ImmortalWrt 23.05.4
ARCH=aarch64
KERNEL=6.1.70
RAM_MB=1962
CPU_CORES=4
SSH_DAEMON=dropbear
IS_SIDE_ROUTER=1
CONGESTION_CONTROL=cubic
AVAILABLE_CONGESTION=reno   cubic
DEFAULT_QDISC=pfifo_fast
AVAILABLE_QDISCS= pfifo_fast fq_codel fq pfifo_fast
RP_FILTER=1
ACCEPT_REDIRECTS=1
CONNTRACK_MAX=16384
CONNTRACK_COUNT=13200
CONNTRACK_TCP_ESTABLISHED=300
MTU_FIX=0
FLOW_OFFLOADING=0
PACKET_STEERING=0
LAN_IFACE=br-lan
WAN_MTU=1492`;

describe("router inspection", () => {
  it("parses OpenWrt storage, bridge hardware and addresses while preserving zero counters", () => {
    const telemetry = [
      "HOSTNAME=router-1", "CPU_MODEL=FriendlyElec NanoPi R5S", "LOAD_AVG=0.12, 0.08, 0.05", "UPTIME_SEC=43200",
      "RAM_USED_MB=456", "SWAP_MB=0", "SWAP_USED_MB=0", "DISK_TOTAL_MB=4096", "DISK_USED_MB=1024",
      "DISK_AVAIL_MB=3072", "DISK_USED_PCT=25", "OVERLAY_AVAIL_MB=800", "NET_IFACE=br-lan",
      "LINK_SPEED_MBPS=2500", "LINK_DUPLEX=full", "LINK_STATE=up", "NIC_DRIVER=r8169", "LAN_IP=192.0.2.2",
      "WAN_IP=198.51.100.5", "GATEWAY_IP=198.51.100.1", "FIREWALL_BACKEND=fw4-nftables"
    ];
    for (const line of telemetry) expect(ROUTER_INSPECT_SCRIPT).toContain(line.split("=")[0] + "=");
    expect(parseRouterSnapshot([n1, ...telemetry].join("\r\n"))).toEqual({
      ...parseRouterSnapshot(n1), hostname: "router-1", cpuModel: "FriendlyElec NanoPi R5S", loadAvg: "0.12, 0.08, 0.05",
      uptimeSec: 43200, ramUsedMb: 456, swapMb: 0, swapUsedMb: 0, diskTotalMb: 4096, diskUsedMb: 1024,
      diskAvailMb: 3072, diskUsedPct: 25, overlayAvailMb: 800, netIface: "br-lan", linkSpeedMbps: 2500,
      linkDuplex: "full", linkState: "up", nicDriver: "r8169", lanIp: "192.0.2.2", wanIp: "198.51.100.5",
      gatewayIp: "198.51.100.1", firewallBackend: "fw4-nftables"
    });
    expect(parseRouterSnapshot("LINK_SPEED_MBPS=1000\nLINK_DUPLEX=half\nLINK_STATE=down\nFIREWALL_BACKEND=fw3-iptables"))
      .toEqual({ linkSpeedMbps: 1000, linkDuplex: "half", linkState: "down", firewallBackend: "fw3-iptables" });
  });

  it("drops malformed or unsafe optional router values", () => {
    expect(parseRouterSnapshot([
      "HOSTNAME=router\t", "CPU_MODEL=board\u001b[0m", "LOAD_AVG=1, 2", "UPTIME_SEC=-1", "RAM_USED_MB=3.5",
      "SWAP_MB=-2", "SWAP_USED_MB=1e10", "DISK_TOTAL_MB=9007199254740992", "DISK_USED_MB=-4",
      "DISK_AVAIL_MB=3.5", "DISK_USED_PCT=101", "OVERLAY_AVAIL_MB=-1", "NET_IFACE=../eth0", "LINK_STATE=other",
      "LINK_DUPLEX=auto", "NIC_DRIVER=invalid name", "LAN_IP=1.2.3", "WAN_IP=::1", "GATEWAY_IP=300.0.0.1",
      "FIREWALL_BACKEND=ufw"
    ].join("\n"))).toStrictEqual({});
    for (const speed of [-1, 0, 65535, 100001]) {
      expect(parseRouterSnapshot(`LINK_SPEED_MBPS=${speed}`)).toStrictEqual({});
    }
  });

  it("parses an ImmortalWrt N1 side router, preserving zeros and deduplicating queues", () => {
    const snapshot = parseRouterSnapshot(n1.replaceAll("\n", "\r\n"));
    expect(snapshot).toEqual({
      osFamily: "openwrt", distro: "ImmortalWrt 23.05.4", arch: "aarch64", kernel: "6.1.70",
      ramMb: 1962, cpuCores: 4, sshDaemon: "dropbear", isSideRouter: true,
      congestionControl: "cubic", availableCongestion: ["reno", "cubic"], defaultQdisc: "pfifo_fast",
      availableQdiscs: ["pfifo_fast", "fq_codel", "fq"], rpFilter: 1, acceptRedirects: 1,
      conntrackMax: 16384, conntrackCount: 13200, conntrackTcpEstablished: 300,
      mtuFixEnabled: false, flowOffloading: 0, packetSteering: false, lanIface: "br-lan", wanMtu: 1492
    });
    expect(inferRouterProfile(snapshot).id).toBe("openwrt-arm-side");
  });

  it("distinguishes an x86 OpenWrt main router with an active WAN", () => {
    const snapshot = parseRouterSnapshot(`OS_FAMILY=openwrt
DISTRO=OpenWrt 24.10.0
ARCH=x86_64
CPU_CORES=8
SSH_DAEMON=dropbear
IS_SIDE_ROUTER=0
CONGESTION_CONTROL=bbr
AVAILABLE_CONGESTION=reno cubic bbr
DEFAULT_QDISC=cake
AVAILABLE_QDISCS=cake fq_codel
RP_FILTER=0
ACCEPT_REDIRECTS=0
MTU_FIX=1
FLOW_OFFLOADING=1
PACKET_STEERING=1
WAN_MTU=1500`);
    expect(snapshot).toMatchObject({
      isSideRouter: false, sshDaemon: "dropbear", cpuCores: 8, congestionControl: "bbr",
      availableQdiscs: ["cake", "fq_codel"], rpFilter: 0, acceptRedirects: 0, mtuFixEnabled: true,
      flowOffloading: 1, packetSteering: true, wanMtu: 1500
    });
    expect(inferRouterProfile(snapshot).id).toBe("openwrt-x86-main");
  });

  it("handles a Linux gateway without UCI or fabricated router flags", () => {
    const snapshot = parseRouterSnapshot(`Welcome to the gateway
OS_FAMILY=linux
DISTRO=Debian GNU/Linux 12 (bookworm)
ARCH=x86_64
KERNEL=6.1.0-26-amd64
RAM_MB=7900
CPU_CORES=2
SSH_DAEMON=openssh
tcp_congestion_control=bbr
tcp_available_congestion_control=reno cubic bbr
DEFAULT_QDISC=fq
AVAILABLE_QDISCS=fq fq_codel
rp_filter=2
accept_redirects=0
nf_conntrack_max=262144
nf_conntrack_count=0
nf_conntrack_tcp_timeout_established=432000
WAN_MTU=1500`);
    expect(snapshot).toEqual({
      osFamily: "linux", distro: "Debian GNU/Linux 12 (bookworm)", arch: "x86_64",
      kernel: "6.1.0-26-amd64", ramMb: 7900, cpuCores: 2, sshDaemon: "openssh",
      congestionControl: "bbr", availableCongestion: ["reno", "cubic", "bbr"],
      defaultQdisc: "fq", availableQdiscs: ["fq", "fq_codel"], rpFilter: 2, acceptRedirects: 0,
      conntrackMax: 262144, conntrackCount: 0, conntrackTcpEstablished: 432000, wanMtu: 1500
    });
    expect(inferRouterProfile(snapshot).id).toBe("linux-gateway");
  });

  it("infers the role from UCI only when enough information is present", () => {
    const detect = (data: string) => parseRouterSnapshot("DISTRO=ImmortalWrt\n" + data).isSideRouter;
    expect(detect("LAN_GATEWAY=192.0.2.1\nWAN_IFNAME=eth1")).toBe(true);
    expect(detect("WAN_IFNAME=")).toBe(true);
    expect(detect("WAN_IFNAME=\nWAN_DEVICE=wan")).toBe(false);
    expect(detect("WAN_IFNAME=eth1")).toBe(false);
    expect(detect("")).toBeUndefined();
    expect(parseRouterSnapshot([
      "unknown field", "OS_FAMILY=other", "RAM_MB=-1", "CPU_CORES=1.5", "SSH_DAEMON=other",
      "MTU_FIX=2", "WAN_MTU=65536", "RP_FILTER=3", "ACCEPT_REDIRECTS=2", "AVAILABLE_QDISCS=",
      "CONNTRACK_COUNT=9007199254740992", "PACKET_STEERING=maybe"
    ].join("\n"))).toStrictEqual({});
  });

  it("uses a fixed read-only ash script with no config sourcing or privileged commands", () => {
    expect(ROUTER_INSPECT_SCRIPT).not.toMatch(/\r|\b(bash|sudo|curl|wget|tee|source|modprobe|sysctl -w)\b|^\s*\. /m);
    expect(ROUTER_INSPECT_SCRIPT).not.toMatch(/uci\s+(?:-q\s+)?(?:set|delete|commit)|tc qdisc (?:add|del|replace)/);
    for (const needle of [
      "/etc/openwrt_release", "/etc/os-release", "uname -m", "uname -r", "/proc/meminfo", "/proc/cpuinfo",
      "pidof dropbear", "pidof sshd", "tcp_congestion_control", "tcp_available_congestion_control", "default_qdisc",
      "rp_filter", "accept_redirects", "nf_conntrack_max", "nf_conntrack_count", "nf_conntrack_tcp_timeout_established",
      "firewall.@defaults[0].mtu_fix", "firewall.@defaults[0].flow_offloading", "network.globals.packet_steering",
      "network.lan.gateway", "network.wan.ifname", "network.wan.device", "tc qdisc show", "/sys/module/sch_",
      "/sys/class/net/$wan/mtu"
    ]) expect(ROUTER_INSPECT_SCRIPT).toContain(needle);
    for (const line of n1.split("\n")) expect(ROUTER_INSPECT_SCRIPT).toContain(line.split("=")[0] + "=");
  });

  it("streams the complete router script to sh with a final LF and no multiline arguments", async () => {
    const conn = { host: "127.0.0.1", user: "root", authMode: "key", keyPath: "fixture" } as const;
    const runner = vi.fn<SshProcessRunner>(async () => ({ stdout: n1 }));
    expect(await inspectRouterViaSsh(conn, { runner })).toEqual(parseRouterSnapshot(n1));
    const [file, args, options] = runner.mock.calls[0]!;
    expect(file).toBe("ssh");
    expect(args.slice(-5)).toEqual(["-i", "fixture", "--", "root@127.0.0.1", "sh -s"]);
    expect(args.join(" ")).not.toMatch(/[\r\n]/);
    expect(options).toMatchObject({ shell: false, stdin: ROUTER_INSPECT_SCRIPT + "\n" });
    await expect(inspectRouterViaSsh({ ...conn, host: "-p" }, { runner })).rejects.toThrow();
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Host key verification failed.", "host-key-changed"],
    ["Permission denied (publickey).", "auth-failed"],
    ["diagnostic", "unknown"]
  ])("rejects partial router output with a safe code for %s", async (stderr, code) => {
    const runner: SshProcessRunner = async () => ({ code: 255, stdout: n1, stderr });
    const inspection = inspectRouterViaSsh({ host: "127.0.0.1" }, { runner });
    await expect(inspection).rejects.toBeInstanceOf(SshCommandError);
    await expect(inspection).rejects.toMatchObject({ message: "SSH router inspection failed", code });
    await expect(inspection).rejects.not.toHaveProperty("stderr");
  });
});

const routerFiles = {
  "etc/openwrt_release": "DISTRIB_ID='ImmortalWrt'\nDISTRIB_DESCRIPTION='ImmortalWrt 23.05.4'\n",
  "proc/meminfo": "MemTotal: 2097152 kB\nMemFree: 1048576 kB\nBuffers: 131072 kB\nCached: 262144 kB\n" +
    "SwapTotal: 262144 kB\nSwapFree: 196608 kB\n",
  "proc/cpuinfo": "processor : 0\nprocessor : 1\nHardware : Generic\n",
  "tmp/sysinfo/model": "FriendlyElec NanoPi R5S\0\n",
  "proc/device-tree/model": "Alternative board\0",
  "proc/loadavg": "0.18 0.12 0.09 1/21 5\n", "proc/uptime": "901.99 400.25\n",
  "proc/sys/net/ipv4/tcp_congestion_control": "cubic\n",
  "proc/sys/net/ipv4/conf/all/rp_filter": "1\n",
  "proc/sys/net/core/default_qdisc": "fq_codel\n",
  "proc/sys/net/netfilter/nf_conntrack_count": "0\n",
  "proc/net/route": "br-lan 00000000 010200C0\n",
  "proc/net/psched": "000003e8 00000040 000f4240 3b9aca00\n",
  "proc/modules": "sch_fq 1234 0 - Live\nsch_sfq 1234 0 - Live\n",
  "sys/module/sch_cake/present": "", "overlay/present": "",
  "sys/class/net/br-lan/mtu": "1492\n", "sys/class/net/br-lan/speed": "65535\n",
  "sys/class/net/br-lan/brif/eth0/present": "", "sys/class/net/br-lan/brif/eth1/present": "",
  "sys/class/net/eth0/operstate": "down\n", "sys/class/net/eth0/speed": "100\n",
  "sys/class/net/eth1/operstate": "up\n", "sys/class/net/eth1/speed": "2500\n",
  "sys/class/net/eth1/duplex": "Full\n", "sys/class/net/eth1/device/present": ""
};

const routerStubs = `
uname() { if [ "$1" = -m ]; then echo aarch64; else echo 6.1.70; fi; }
nproc() { return 1; }
sysctl() { return 1; }
tc() { echo 'qdisc fq 0: dev eth0 root'; }
pidof() { [ "$1" = dropbear ]; }
fw4() { :; }
fw3() { :; }
hostname() { echo fallback; }
readlink() { case "$1" in */eth1/device/driver) echo ../../../drivers/r8169 ;; esac; }
ip() {
  case "$*" in
    "-4 addr show dev br-lan scope global") echo '    inet 192.0.2.2/24 scope global br-lan' ;;
    "-4 addr show dev eth1 scope global") echo '    inet 198.51.100.5/24 scope global eth1' ;;
    *) return 1 ;;
  esac
}
df() {
  [ "$1" = -Pm ] || return 1
  echo 'Filesystem 1M-blocks Used Available Use% Mounted'
  case "$2" in
    /) echo 'root 4096 1024 3072 25% /' ;;
    ./overlay) echo 'overlay 1024 224 800 22% /overlay' ;;
  esac
}
uci() {
  case "$3" in
    *.hostname) echo nano-1 ;;
    network.lan.ipaddr) echo 192.0.2.2/24 ;;
    network.lan.gateway) echo 192.0.2.1 ;;
    network.lan.device) echo br-lan ;;
    *.mtu_fix) echo 0 ;;
    *.flow_offloading) echo 1 ;;
    network.globals.packet_steering) echo 1 ;;
    *) return 1 ;;
  esac
}
`;

it.skipIf(!hasSh)("reads the first up physical br-lan member and overlay with POSIX sh", async () => {
  const stdout = await runFixture(ROUTER_INSPECT_SCRIPT, routerFiles, routerStubs);
  expect(parseRouterSnapshot(stdout)).toEqual({
    osFamily: "openwrt", distro: "ImmortalWrt 23.05.4", arch: "aarch64", kernel: "6.1.70",
    cpuCores: 2, ramMb: 2048, sshDaemon: "dropbear", isSideRouter: true, congestionControl: "cubic",
    defaultQdisc: "fq_codel", availableQdiscs: ["fq_codel", "fq", "sfq", "cake"], rpFilter: 1, conntrackCount: 0,
    mtuFixEnabled: false, flowOffloading: 1, packetSteering: true, lanIface: "br-lan", wanMtu: 1492,
    hostname: "nano-1", cpuModel: "FriendlyElec NanoPi R5S", loadAvg: "0.18, 0.12, 0.09", uptimeSec: 901,
    ramUsedMb: 640, swapMb: 256, swapUsedMb: 64, diskTotalMb: 4096, diskUsedMb: 1024, diskAvailMb: 3072,
    diskUsedPct: 25, overlayAvailMb: 800, netIface: "br-lan", linkSpeedMbps: 2500, linkDuplex: "full",
    linkState: "up", nicDriver: "r8169", lanIp: "192.0.2.2", wanIp: "192.0.2.2", gatewayIp: "192.0.2.1",
    firewallBackend: "fw4-nftables"
  });
}, 20_000);

it.skipIf(!hasSh)("detects per-zone OpenWrt mtu_fix when firewall defaults omit it", async () => {
  const stdout = await runFixture(ROUTER_INSPECT_SCRIPT, routerFiles, routerStubs + `
uci() {
  case "$3" in
    'firewall.@defaults[0].mtu_fix') return 1 ;;
    'firewall.@zone[0].mtu_fix') echo 0 ;;
    'firewall.@zone[1].mtu_fix') echo 1 ;;
    *.hostname) echo zspace-wrt ;;
    network.lan.device) echo br-lan ;;
    *) return 1 ;;
  esac
}
`);
  expect(parseRouterSnapshot(stdout)).toMatchObject({ hostname: "zspace-wrt", mtuFixEnabled: true });
}, 20_000);

it.skipIf(!hasSh)("uses a routed WAN, LAN address fallback and device-tree model with POSIX sh", async () => {
  const stdout = await runFixture(ROUTER_INSPECT_SCRIPT, {
    ...routerFiles, "tmp/sysinfo/model": "", "proc/net/route": "eth1 00000000 016433C6\n",
    "sys/class/net/eth1/speed": "1000\n", "proc/meminfo": "MemTotal: 2048 kB\nMemAvailable: 4096 kB\n"
  }, routerStubs + "\nuci() { return 1; }\n");
  expect(parseRouterSnapshot(stdout)).toMatchObject({
    hostname: "fallback", cpuModel: "Alternative board", ramUsedMb: 0, linkSpeedMbps: 1000, netIface: "eth1",
    gatewayIp: "198.51.100.1", lanIp: "192.0.2.2", wanIp: "198.51.100.5"
  });
}, 20_000);
