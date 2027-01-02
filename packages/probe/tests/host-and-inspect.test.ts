import { describe, expect, it, vi } from "vitest";
import { choosePreferredFamily, inferProfileFromRemote } from "@vps-smooth/core";
import {
  PROBE_VERSION, REMOTE_INSPECT_SCRIPT, inspectRemoteViaSsh, parseRemoteSnapshot,
  probeHost, probeMany, type CommandRunner, type DnsLookup
} from "../src/index.js";
import { closedPort, listen, waitForCount } from "./loopback.js";
import { hasSh, runFixture } from "./inspect-fixture.js";

const local = "127.0.0.1";
const addresses = [{ family: 6, address: "::1" }, { family: 4, address: local }];

describe("host orchestration", () => {
  it("resolves both stacks and uses only the preferred one for the banner", async () => {
    const lookup = vi.fn<DnsLookup>(async () => addresses);
    const v4 = await listen(socket => { socket.write("SSH-2.0-v4\r\n"); });
    try {
      const v6 = await listen(socket => { socket.write("SSH-2.0-v6\r\n"); }, "::1", v4.port);
      try {
        const options = { host: "Test.invalid", port: v4.port, label: "test", lookup, count: 2, intervalMs: 0 };
        const report = await probeHost(options);
        expect(PROBE_VERSION).toBe("1.0.3");
        expect(lookup).toHaveBeenCalledWith("test.invalid", { all: true, verbatim: true });
        expect(report).toMatchObject({
          host: "test.invalid", port: v4.port, version: "1.0.3", label: "test",
          ipv4: { address: local, received: 2 }, ipv6: { address: "::1", received: 2 }
        });
        expect(new Date(report.timestamp).toISOString()).toBe(report.timestamp);
        expect(report.preferredFamily).toBe(choosePreferredFamily(report.ipv4, report.ipv6));
        expect(report.sshBanner?.software).toBe(`v${report.preferredFamily}`);
        expect(report.pmtu).toBeUndefined();

        const only6 = await probeHost({ ...options, family: 6, skipBanner: true });
        expect(only6.preferredFamily).toBe(6);
        expect(only6.ipv4).toBeUndefined();
        expect(only6.sshBanner).toBeUndefined();
        const literal = await probeHost({ ...options, host: "[::1]" });
        expect(literal.sshBanner?.software).toBe("v6");
        expect(lookup).toHaveBeenCalledTimes(2);
      } finally {
        await v6.close();
      }
    } finally {
      await v4.close();
    }
  });

  it("skips DNS for literals and makes PMTU strictly opt-in", async () => {
    let connections = 0;
    const server = await listen(() => { connections++; });
    const lookup = vi.fn<DnsLookup>();
    const runCommand = vi.fn<CommandRunner>(async () => ({ stdout: "" }));
    try {
      const options = {
        host: local, port: server.port, lookup, count: 1, skipBanner: true,
        pmtuOptions: { platform: "linux" as const, runCommand }
      };
      expect((await probeHost(options)).pmtu).toBeUndefined();
      expect(runCommand).not.toHaveBeenCalled();
      const report = await probeHost({ ...options, includePmtu: true });
      expect(report).toMatchObject({ preferredFamily: 4, pmtu: { status: "measured", mtu: 1500 } });
      expect(runCommand.mock.calls[0]![1].at(-1)).toBe(local);
      expect(lookup).not.toHaveBeenCalled();
      expect((await probeHost({ ...options, family: 6 })).preferredFamily).toBe("none");
      await waitForCount(() => connections, 2);
    } finally {
      await server.close();
    }
    expect(connections).toBe(2);
  });

  it("reports DNS failure and refused connects without following up", async () => {
    const runCommand = vi.fn<CommandRunner>();
    const options = {
      count: 1, includePmtu: true, pmtuOptions: { runCommand },
      lookup: async () => { throw new Error("no records"); }
    };
    const dns = await probeHost({ ...options, host: "missing.invalid", family: 4 });
    expect(dns).toMatchObject({
      port: 22, preferredFamily: "none", ipv4: { samples: [{ ok: false, error: "dns" }] }
    });
    const down = await probeHost({ ...options, host: local, port: await closedPort() });
    expect(down.ipv4?.samples[0]?.error).toBe("refused");
    for (const report of [dns, down]) {
      expect(report.preferredFamily).toBe("none");
      expect(report.ipv6).toBeUndefined();
      expect(report.sshBanner).toBeUndefined();
      expect(report.pmtu).toBeUndefined();
    }
    expect(runCommand).not.toHaveBeenCalled();
  });

  it.each([2, undefined])("limits concurrent work to %s and preserves input order", async concurrency => {
    const server = await listen();
    let active = 0, peak = 0;
    const lookup: DnsLookup = async host => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, host === "node0.invalid" ? 40 : 5));
      active--;
      return addresses;
    };
    try {
      const targets = Array.from({ length: 7 }, (_, i) => ({
        host: `node${i}.invalid`, label: String(i), family: 4 as const, port: server.port,
        count: 1, skipBanner: true, lookup
      }));
      const reports = await probeMany(targets, { concurrency });
      expect(peak).toBe(concurrency ?? 4);
      expect(reports.map(r => r.label)).toEqual(targets.map(t => t.label));
      expect(reports.every(r => r.preferredFamily === 4 && !r.ipv6)).toBe(true);
      expect(await probeMany([])).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("validates before looking up any hostname", async () => {
    const lookup = vi.fn<DnsLookup>();
    const target = { host: "node.invalid", lookup };
    for (const invalid of [{ host: "-oBad" }, { port: 0 }, { count: 100 }, { timeoutMs: 1 }]) {
      await expect(probeHost({ ...target, ...invalid })).rejects.toThrow();
    }
    await expect(probeMany([target], { concurrency: 0 })).rejects.toThrow();
    await expect(probeMany([target, { ...target, port: 70000 }])).rejects.toThrow();
    await expect(probeHost({
      ...target, includePmtu: true, pmtuOptions: { timeoutMs: 0 }
    })).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });
});

const amd = `ARCH=x86_64
KERNEL=5.15.0-1068-oracle
RAM_MB=1024
SWAP_MB=0
DISK_TOTAL_GB=47
DISK_USED_PCT=84
CONGESTION_CONTROL=cubic
AVAILABLE_CONGESTION=reno cubic
DEFAULT_QDISC=fq_codel
MTU_PROBING=0
HAS_IPTABLES_REJECT=1
SSH_PORT=22
PASSWORD_AUTH_ENABLED=yes
ROOT_LOGIN_POLICY=prohibit-password
JOURNAL_USED_MB=544
IS_OCI=1`;

const arm = `ARCH=aarch64
KERNEL=6.8.0-1018-oracle
RAM_MB=24576
SWAP_MB=2048
DISK_TOTAL_GB=94
DISK_USED_PCT=14
CONGESTION_CONTROL=bbr
AVAILABLE_CONGESTION=reno  cubic bbr
DEFAULT_QDISC=fq
MTU_PROBING=1
HAS_IPTABLES_REJECT=0
SSH_PORT=2222
PASSWORD_AUTH_ENABLED=no
ROOT_LOGIN_POLICY=no
JOURNAL_USED_MB=72
IS_OCI=1`;

describe("read-only SSH calibration", () => {
  it("parses the optional VPS telemetry, including IPv4 and IPv6 field names", () => {
    const telemetry = [
      "DISTRO=Debian GNU/Linux 12 (bookworm)", "HOSTNAME=vm-01.example", "CPU_MODEL=AMD EPYC 7B13 64-Core Processor",
      "CPU_CORES=4", "LOAD_AVG=0.12, 0.08, 0.05", "UPTIME_SEC=43200", "RAM_USED_MB=512", "SWAP_USED_MB=0",
      "DISK_USED_GB=39.5", "DISK_AVAIL_GB=7.5", "NET_IFACE=ens3", "LINK_SPEED_MBPS=1000", "LINK_DUPLEX=Full",
      "LINK_STATE=up", "NIC_DRIVER=virtio_net", "NET_MTU=1500", "IPV4_ADDR=192.0.2.9", "IPV6_ADDR=2001:db8::9",
      "GATEWAY_IP=192.0.2.1", "FIREWALL_BACKEND=ufw", "SSH_DAEMON=openssh"
    ];
    for (const line of telemetry) expect(REMOTE_INSPECT_SCRIPT).toContain(line.split("=")[0] + "=");
    expect(parseRemoteSnapshot([amd, ...telemetry].join("\r\n"))).toEqual({
      ...parseRemoteSnapshot(amd), distro: "Debian GNU/Linux 12 (bookworm)", hostname: "vm-01.example",
      cpuModel: "AMD EPYC 7B13 64-Core Processor", cpuCores: 4, loadAvg: "0.12, 0.08, 0.05", uptimeSec: 43200,
      ramUsedMb: 512, swapUsedMb: 0, diskUsedGb: 39.5, diskAvailGb: 7.5, netIface: "ens3", linkSpeedMbps: 1000,
      linkDuplex: "full", linkState: "up", nicDriver: "virtio_net", netMtu: 1500, ipv4Addr: "192.0.2.9",
      ipv6Addr: "2001:db8::9", gatewayIp: "192.0.2.1", firewallBackend: "ufw", sshDaemon: "openssh"
    });
  });

  it("ignores invalid telemetry without hiding valid zero measurements", () => {
    expect(parseRemoteSnapshot([
      "DISTRO=Linux\u001b[33m", "CPU_MODEL=cpu\0model", "HOSTNAME=bad host", "CPU_CORES=0", "LOAD_AVG=1, 2, -3",
      "UPTIME_SEC=1.5", "RAM_USED_MB=-10", "SWAP_USED_MB=9007199254740992", "DISK_USED_GB=nan", "DISK_AVAIL_GB=0.0",
      "NET_IFACE=../dev", "LINK_DUPLEX=other", "LINK_STATE=unknown", "NIC_DRIVER=path/name", "NET_MTU=65536",
      "IPV4_ADDR=300.0.0.1", "IPV6_ADDR=fe80::2%eth0", "GATEWAY_IP=::1", "SSH_DAEMON=other", "FIREWALL_BACKEND=fw4"
    ].join("\n"))).toStrictEqual({ diskAvailGb: 0 });
  });

  it("limits link speeds to known positive integer values", () => {
    for (const speed of [1, 1000, 2500, 65534, 100000, 200000, 400000]) {
      expect(parseRemoteSnapshot(`LINK_SPEED_MBPS=${speed}`)).toEqual({ linkSpeedMbps: speed });
    }
    for (const speed of [-1, 0, 0.5, 65535, 65536, 99999, 300000, 400001]) {
      expect(parseRemoteSnapshot(`LINK_SPEED_MBPS=${speed}`)).toStrictEqual({});
    }
  });

  it("parses the OCI AMD micro including real zeros", () => {
    const result = parseRemoteSnapshot(amd.replaceAll("\n", "\r\n"));
    expect(result).toEqual({
      arch: "x86_64", kernel: "5.15.0-1068-oracle", kernelMajor: 5, kernelMinor: 15,
      ramMb: 1024, swapMb: 0, diskTotalGb: 47, diskUsedPct: 84,
      congestionControl: "cubic", availableCongestion: ["reno", "cubic"], defaultQdisc: "fq_codel",
      mtuProbing: 0, hasIptablesReject: true, sshPort: 22, passwordAuthEnabled: true,
      rootLoginPolicy: "prohibit-password", journalUsedMb: 544, isOci: true
    });
    expect(inferProfileFromRemote(result).id).toBe("oci-amd-micro");
  });

  it("parses the OCI ARM A1 including explicit negatives", () => {
    const result = parseRemoteSnapshot(arm);
    expect(result).toEqual({
      arch: "aarch64", kernel: "6.8.0-1018-oracle", kernelMajor: 6, kernelMinor: 8,
      ramMb: 24576, swapMb: 2048, diskTotalGb: 94, diskUsedPct: 14,
      congestionControl: "bbr", availableCongestion: ["reno", "cubic", "bbr"], defaultQdisc: "fq",
      mtuProbing: 1, hasIptablesReject: false, sshPort: 2222, passwordAuthEnabled: false,
      rootLoginPolicy: "no", journalUsedMb: 72, isOci: true
    });
    expect(inferProfileFromRemote(result).id).toBe("oci-arm-a1-max");
  });

  it("keeps unreadable or malformed fields unknown", () => {
    expect(parseRemoteSnapshot([
      "Welcome", "OTHER=ignored", "RAM_MB=", "DISK_USED_PCT=101", "SWAP_MB=-5",
      "SSH_PORT=65536", "IS_OCI=maybe", "PASSWORD_AUTH_ENABLED=", "CONGESTION_CONTROL="
    ].join("\n"))).toStrictEqual({});
  });

  it("uses one static read-only script with no metadata requests", () => {
    expect(REMOTE_INSPECT_SCRIPT).not.toMatch(/[\r\n]|\b(sudo|curl|wget|tee|sed|sysctl -w)\b|iptables -[AIDF]/);
    for (const command of [
      "uname -m", "uname -r", "/proc/meminfo", "swapon --show=SIZE --bytes --noheadings", "df -Pk /",
      "sysctl -n", "iptables -S INPUT", "sshd -T", "journalctl --disk-usage", "chassis_asset_tag"
    ]) expect(REMOTE_INSPECT_SCRIPT).toContain(command);
    for (const line of amd.split("\n")) {
      expect(REMOTE_INSPECT_SCRIPT).toContain(line.slice(0, line.indexOf("=") + 1));
    }
  });

  it.each([[amd, local], [arm, "[::1]"]] as const)("passes a fixed SSH argv for snapshot %#", async (stdout, host) => {
    const runCommand = vi.fn<CommandRunner>(async () => ({ stdout }));
    const result = await inspectRemoteViaSsh({ host, user: "ubuntu", port: 2222, timeoutMs: 2100, runCommand });
    expect(result).toEqual(parseRemoteSnapshot(stdout));
    expect(runCommand).toHaveBeenCalledExactlyOnceWith("ssh", [
      "-o", "BatchMode=yes", "-o", "ConnectTimeout=3", "-o", "StrictHostKeyChecking=accept-new",
      "-p", "2222", "--", host === local ? "ubuntu@127.0.0.1" : "ubuntu@::1", REMOTE_INSPECT_SCRIPT
    ], { timeout: 2100, shell: false });
  });

  it("rejects unsafe SSH arguments before invocation", async () => {
    const runCommand = vi.fn<CommandRunner>();
    for (const invalid of [
      { host: "-oProxyCommand=echo" }, { host: "bad;host" }, { user: "-F" }, { user: "user@host" },
      { user: "" }, { user: "a b" }, { user: "a\nb" }, { port: 0 }, { port: 2.5 }, { timeoutMs: 0 }
    ]) await expect(inspectRemoteViaSsh({ host: local, runCommand, ...invalid })).rejects.toThrow();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("does not expose command diagnostics on failure", async () => {
    await expect(inspectRemoteViaSsh({
      host: local, runCommand: async () => ({ code: 255, stdout: amd, stderr: "diagnostic" })
    })).rejects.toThrow(/^SSH inspection failed$/);
    await expect(inspectRemoteViaSsh({
      host: local, runCommand: async () => { throw new Error("diagnostic"); }
    })).rejects.toThrow(/^Unable to complete SSH inspection$/);
  });
});

const vpsFiles = {
  "etc/os-release": 'NAME="Debian"\nPRETTY_NAME="Debian GNU/Linux 12"\n',
  "proc/cpuinfo": "processor : 0\nmodel name : Fixture CPU\n",
  "proc/meminfo": "MemTotal: 2097152 kB\nMemAvailable: 1572864 kB\nMemFree: 0 kB\nSwapTotal: 1024 kB\nSwapFree: 4096 kB\n",
  "proc/loadavg": "0.12 0.08 0.05 1/30 99\n", "proc/uptime": "42.95 123.45\n",
  "sys/class/net/ens3/mtu": "1500\n", "sys/class/net/ens3/speed": "1000\n",
  "sys/class/net/ens3/duplex": "Full\n", "sys/class/net/ens3/operstate": "up\n"
};

const vpsStubs = `
uname() { if [ "$1" = -m ]; then echo x86_64; else echo 6.8.1; fi; }
hostname() { echo vm-01; }
nproc() { echo 4; }
swapon() { return 1; }
pidof() { [ "$1" = sshd ]; }
sshd() { echo 'port 22'; }
ufw() { :; }
iptables() { :; }
sysctl() { return 1; }
journalctl() { :; }
readlink() { echo ../../../drivers/virtio_net; }
df() {
  [ "$*" = "-Pk /" ] || return 1
  echo 'Filesystem 1024-blocks Used Available Capacity Mounted'
  echo 'root 10485760 3670016 6815744 35% /'
}
ip() {
  case "$*" in
    "route show default") echo 'default via 192.0.2.2 dev eth1 metric 200'
                         echo 'default via 192.0.2.1 dev ens3 metric 10' ;;
    "-4 addr show dev ens3 scope global") echo '    inet 192.0.2.7/24 scope global ens3' ;;
    "-6 addr show dev ens3 scope global") echo '    inet6 2001:db8::7/64 scope global' ;;
    *) return 1 ;;
  esac
}
`;

it.skipIf(!hasSh)("executes the one-line VPS command with POSIX sh", async () => {
  const stdout = await runFixture(REMOTE_INSPECT_SCRIPT, vpsFiles, vpsStubs);
  expect(parseRemoteSnapshot(stdout)).toMatchObject({
    arch: "x86_64", kernel: "6.8.1", distro: "Debian GNU/Linux 12", hostname: "vm-01", cpuModel: "Fixture CPU",
    cpuCores: 4, loadAvg: "0.12, 0.08, 0.05", uptimeSec: 42, ramMb: 2048, ramUsedMb: 512, swapMb: 1, swapUsedMb: 0,
    diskTotalGb: 10, diskUsedPct: 35, diskUsedGb: 3.5, diskAvailGb: 6.5, netIface: "ens3", linkSpeedMbps: 1000,
    linkDuplex: "full", linkState: "up", nicDriver: "virtio_net", netMtu: 1500, ipv4Addr: "192.0.2.7",
    ipv6Addr: "2001:db8::7", gatewayIp: "192.0.2.1", firewallBackend: "ufw", sshDaemon: "openssh", sshPort: 22
  });
});

it.skipIf(!hasSh)("reads numeric swapon sizes and falls back to /proc/meminfo when swapon returns non-numeric columns", async () => {
  const numericOut = await runFixture(
    REMOTE_INSPECT_SCRIPT,
    { ...vpsFiles, "proc/meminfo": "MemTotal: 2097152 kB\nMemAvailable: 1572864 kB\nSwapTotal: 1049576 kB\nSwapFree: 1009980 kB\n" },
    vpsStubs + "\nswapon() { printf '1074765824\\n'; }\n"
  );
  expect(parseRemoteSnapshot(numericOut)).toMatchObject({ swapMb: 1025, swapUsedMb: 39 });

  const multiColOut = await runFixture(
    REMOTE_INSPECT_SCRIPT,
    { ...vpsFiles, "proc/meminfo": "MemTotal: 2097152 kB\nMemAvailable: 1572864 kB\nSwapTotal: 1049576 kB\nSwapFree: 1009980 kB\n" },
    vpsStubs + "\nswapon() { printf '/dev/vda3 partition 1074765824 39591936 -2\\n'; }\n"
  );
  expect(parseRemoteSnapshot(multiColOut)).toMatchObject({ swapMb: 1025, swapUsedMb: 39 });
}, 15000);

it.skipIf(!hasSh)("uses VPS fallbacks and suppresses unknown speeds in raw shell output", async () => {
  for (const speed of [-1, 0, 65535, 80000, 100000]) {
    const stdout = await runFixture(REMOTE_INSPECT_SCRIPT, {
      ...vpsFiles, "etc/os-release": "NAME='Linux'\n", "proc/cpuinfo": "processor : 0\n",
      "proc/device-tree/model": "Board Model\0", "proc/sys/kernel/hostname": "vm-02\n",
      "sys/class/net/ens3/speed": `${speed}\n`, "proc/net/route": "ens3 00000000 010200C0\n"
    }, vpsStubs + "\nhostname() { return 1; }\nip() { return 1; }\nnproc() { return 1; }\n");
    expect(parseRemoteSnapshot(stdout)).toMatchObject({
      hostname: "vm-02", distro: "Linux", cpuModel: "Board Model", cpuCores: 1, gatewayIp: "192.0.2.1"
    });
    if (speed === 100000) expect(stdout).toContain("LINK_SPEED_MBPS=100000\n");
    else expect(stdout).not.toContain("LINK_SPEED_MBPS=");
  }
}, 15000);
