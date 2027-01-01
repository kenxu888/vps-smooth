import { describe, expect, it, vi } from "vitest";
import { choosePreferredFamily, inferProfileFromRemote } from "@vps-smooth/core";
import {
  PROBE_VERSION, REMOTE_INSPECT_SCRIPT, inspectRemoteViaSsh, parseRemoteSnapshot,
  probeHost, probeMany, type CommandRunner, type DnsLookup
} from "../src/index.js";
import { closedPort, listen } from "./loopback.js";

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
        expect(PROBE_VERSION).toBe("1.0.0");
        expect(lookup).toHaveBeenCalledWith("test.invalid", { all: true, verbatim: true });
        expect(report).toMatchObject({
          host: "test.invalid", port: v4.port, version: "1.0.0", label: "test",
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
      "uname -m", "uname -r", "/proc/meminfo", "swapon --show --bytes --noheadings", "df -Pk /",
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
