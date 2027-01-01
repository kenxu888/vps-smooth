import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inferRouterProfile } from "@vps-smooth/core";
import { describe, expect, it, vi } from "vitest";
import { ROUTER_INSPECT_SCRIPT, inspectRouterViaSsh, parseRouterSnapshot, type SshProcessRunner } from "../src/index.js";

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

  it("inspects via the unified key runner and rejects partial output on SSH failure", async () => {
    const conn = { host: "127.0.0.1", user: "root", authMode: "key", keyPath: "fixture" } as const;
    const runner = vi.fn<SshProcessRunner>(async () => ({ stdout: n1 }));
    expect(await inspectRouterViaSsh(conn, { runner })).toEqual(parseRouterSnapshot(n1));
    expect(runner.mock.calls[0]![1].slice(-5)).toEqual(["-i", "fixture", "--", "root@127.0.0.1", ROUTER_INSPECT_SCRIPT]);
    runner.mockResolvedValueOnce({ code: 255, stdout: n1, stderr: "diagnostic" });
    await expect(inspectRouterViaSsh(conn, { runner })).rejects.toThrow(/^SSH router inspection failed$/);
    await expect(inspectRouterViaSsh({ ...conn, host: "-p" }, { runner })).rejects.toThrow();
    expect(runner).toHaveBeenCalledTimes(2);
  });
});

// Use fixture paths even on a developer machine that actually has /proc and UCI.
const hasSh = spawnSync("sh", ["-n"], { input: "", windowsHide: true }).status === 0;
it.skipIf(!hasSh)("collects and parses a snapshot with POSIX sh and an isolated fixture tree", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "vps-smooth-router-"));
  try {
    const files = {
      "etc/openwrt_release": "DISTRIB_ID='ImmortalWrt'\nDISTRIB_DESCRIPTION='ImmortalWrt 23.05.4'\n",
      "proc/meminfo": "MemTotal: 2097152 kB\n",
      "proc/cpuinfo": "processor : 0\nprocessor : 1\n",
      "proc/sys/net/ipv4/tcp_congestion_control": "cubic\n",
      "proc/sys/net/ipv4/conf/all/rp_filter": "1\n",
      "proc/sys/net/core/default_qdisc": "fq_codel\n",
      "proc/sys/net/netfilter/nf_conntrack_count": "0\n",
      "proc/net/route": "eth0 00000000 010200C0\n",
      "proc/net/psched": "000003e8 00000040 000f4240 3b9aca00\n",
      "proc/modules": "sch_fq 1234 0 - Live\nsch_sfq 1234 0 - Live\n",
      "sys/class/net/eth0/mtu": "1492\n"
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(cwd, dirname(path)), { recursive: true });
      await writeFile(join(cwd, path), text);
    }
    await mkdir(join(cwd, "sys/module/sch_cake"), { recursive: true });
    const stubs = `
uname() { if [ "$1" = -m ]; then echo aarch64; else echo 6.1.70; fi; }
nproc() { return 1; }
sysctl() { return 1; }
tc() { echo 'qdisc fq 0: dev eth0 root'; }
pidof() { [ "$1" = dropbear ]; }
uci() {
  case "$3" in
    network.lan.gateway) echo 192.0.2.1 ;;
    network.lan.device) echo br-lan ;;
    *.mtu_fix) echo 0 ;;
    *.flow_offloading) echo 1 ;;
    network.globals.packet_steering) echo 1 ;;
    *) return 1 ;;
  esac
}
`;
    const isolated = ROUTER_INSPECT_SCRIPT.replace(/\/(etc|proc|sys)\//g, "./$1/");
    const stdout = execFileSync("sh", ["-s"], {
      input: stubs + isolated + "\n", cwd, encoding: "utf8", windowsHide: true,
      env: { ...process.env, HOME: cwd, ENV: "", BASH_ENV: "" }
    });
    expect(parseRouterSnapshot(stdout)).toEqual({
      osFamily: "openwrt", distro: "ImmortalWrt 23.05.4", arch: "aarch64", kernel: "6.1.70",
      cpuCores: 2, ramMb: 2048, sshDaemon: "dropbear", isSideRouter: true, congestionControl: "cubic",
      defaultQdisc: "fq_codel", availableQdiscs: ["fq_codel", "fq", "sfq", "cake"], rpFilter: 1, conntrackCount: 0,
      mtuFixEnabled: false, flowOffloading: 1, packetSteering: true, lanIface: "br-lan", wanMtu: 1492
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
