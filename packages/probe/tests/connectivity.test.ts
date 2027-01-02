import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_INTERNET_ENDPOINTS, ROUTER_CONNECTIVITY_CHECK_SCRIPT, VPS_CONNECTIVITY_CHECK_SCRIPT,
  defaultTcpCheck, parseKeyValueOutput, verifyPostTuningConnectivity,
  type InternetEndpoint, type PostTuningVerifyOptions, type SshExecResult, type SshProcessRunner, type TcpReachabilityCheck
} from "../src/index.js";
import { closedPort, listen } from "./loopback.js";

const routerConn = { host: "router.example.invalid" };
const vpsConn = { host: "vps.example.invalid" };
const routerOutput = "SSH_OK=1\nLAN_IP=192.168.1.1\nLAN_OK=1\nDEFAULT_ROUTE_OK=1\nWAN_OK=1\nWAN_DETAIL=TCP 223.5.5.5:53\n";
const vpsOutput = "SSH_OK=1\nINTERNAL_OK=1\nOUTBOUND_OK=1\nOUTBOUND_DETAIL=ICMP 1.1.1.1\n";
const tcpCheck: TcpReachabilityCheck = async () => ({ ok: true, latencyMs: 4.5 });
const endpoints: readonly InternetEndpoint[] = [
  { host: "first.example.invalid", port: 443, label: "First" },
  { host: "second.example.invalid", port: 443, label: "Second" }
];

function sshResult(stdout: string, ok = true): SshExecResult {
  return { ok, exitCode: ok ? 0 : 1, stdout, stderr: "", durationMs: 13.25 };
}

const defaults: PostTuningVerifyOptions = {
  mode: "dual-sync", routerConn, vpsConn, tcpCheck,
  runSsh: async conn => sshResult(conn === routerConn ? routerOutput : vpsOutput)
};

describe("VPS verification", () => {
  it.each([
    ["healthy", vpsOutput, true, true],
    ["SSH unconfirmed", vpsOutput.replace("SSH_OK=1", "SSH_OK=0"), false, true],
    ["missing internal evidence", "SSH_OK=1\nOUTBOUND_OK=1", false, true],
    ["blocked outbound", vpsOutput.replace("OUTBOUND_OK=1", "OUTBOUND_OK=0"), true, false]
  ] as const)("checks internal and outbound access separately for %s", async (_, stdout, internal, outbound) => {
    const runSsh = vi.fn(async () => sshResult(stdout));
    const report = await verifyPostTuningConnectivity({ ...defaults, mode: "vps-only", runSsh });
    expect(runSsh).toHaveBeenCalledExactlyOnceWith(vpsConn, "sh -s", {
      stdin: VPS_CONNECTIVITY_CHECK_SCRIPT, timeoutMs: 15000, runner: undefined
    });
    expect(report).toMatchObject({
      intranetPassed: internal, internetPassed: outbound, allPassed: internal && outbound,
      checks: [
        { id: "local-internet-outbound", scope: "internet", passed: true, latencyMs: 4.5 },
        { id: "vps-ssh-internal", scope: "intranet", passed: internal, latencyMs: 13.25 },
        { id: "vps-external-outbound", scope: "internet", passed: outbound, latencyMs: 13.25 }
      ]
    });
  });

  it("fails both checks on SSH lockout even if the command returned apparent success flags", async () => {
    const report = await verifyPostTuningConnectivity({
      ...defaults, mode: "vps-only", runSsh: async () => sshResult(vpsOutput, false)
    });
    expect(report).toMatchObject({ intranetPassed: false, internetPassed: false, allPassed: false });
    expect(report.checks.map(check => check.passed)).toEqual([true, false, false]);
  });

  it("recognizes HTTPS 1.1.1.1 fallback descriptions in VPS verification reports", async () => {
    const report = await verifyPostTuningConnectivity({
      ...defaults, mode: "vps-only",
      runSsh: async () => sshResult("SSH_OK=1\nINTERNAL_OK=1\nOUTBOUND_OK=1\nOUTBOUND_DETAIL=HTTPS 1.1.1.1\n")
    });
    expect(report.allPassed).toBe(true);
    expect(report.checks[2]?.detail).toContain("HTTPS 1.1.1.1");
    expect(report.checks[2]?.detailZh).toContain("HTTPS 1.1.1.1");
  });
});

describe("OpenWrt verification", () => {
  it.each([
    ["healthy", routerOutput, true, true],
    ["LAN down", routerOutput.replace("LAN_OK=1", "LAN_OK=0"), false, true],
    ["SSH unconfirmed", "LAN_OK=1\nWAN_OK=1", false, true],
    ["WAN down", routerOutput.replace("WAN_OK=1", "WAN_OK=0"), true, false],
    ["malformed flags", "SSH_OK=1\nLAN_OK=true\nWAN_OK=10", false, false]
  ] as const)("checks LAN and WAN separately for %s", async (_, stdout, lan, wan) => {
    const sshRunner: SshProcessRunner = async () => ({ stdout });
    const runSsh = vi.fn(async () => sshResult(stdout));
    const report = await verifyPostTuningConnectivity({
      ...defaults, mode: "router-only", timeoutMs: 3200, runSsh, sshRunner
    });
    expect(runSsh).toHaveBeenCalledExactlyOnceWith(routerConn, "sh -s", {
      stdin: ROUTER_CONNECTIVITY_CHECK_SCRIPT, timeoutMs: 3200, runner: sshRunner
    });
    expect(report).toMatchObject({
      intranetPassed: lan, internetPassed: wan, allPassed: lan && wan,
      checks: [
        { id: "local-internet-outbound", scope: "internet", passed: true },
        { id: "router-lan-ssh", scope: "intranet", passed: lan, latencyMs: 13.25 },
        { id: "router-wan-outbound", scope: "internet", passed: wan, latencyMs: 13.25 }
      ]
    });
  });

  it("uses the first responding endpoint and its latency after a failed TCP connection", async () => {
    const connect = vi.fn<TcpReachabilityCheck>()
      .mockResolvedValueOnce({ ok: false, error: "timeout" })
      .mockResolvedValueOnce({ ok: true, latencyMs: 0 });
    const report = await verifyPostTuningConnectivity({
      ...defaults, mode: "router-only", localInternetEndpoints: endpoints, tcpCheck: connect, timeoutMs: 1234
    });
    expect(connect.mock.calls).toEqual(endpoints.map(({ host, port }) => [host, port, 1234]));
    expect(report.allPassed).toBe(true);
    expect(report.checks[0]).toMatchObject({
      passed: true, detail: expect.stringContaining("Second"), detailZh: expect.stringContaining("Second"), latencyMs: 0
    });
  });

  it("does not wait for slower attempts or abort on rejection when another endpoint succeeds", async () => {
    const connect = vi.fn<TcpReachabilityCheck>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce({ ok: true, latencyMs: 15 })
      .mockResolvedValueOnce({ ok: false });
    const report = await verifyPostTuningConnectivity({ ...defaults, mode: "router-only", tcpCheck: connect });
    expect(connect.mock.calls).toEqual(DEFAULT_INTERNET_ENDPOINTS.map(({ host, port }) => [host, port, 5000]));
    expect(report.checks[0]).toMatchObject({
      passed: true, latencyMs: 15, detail: expect.stringContaining("Cloudflare 1.1.1.1:53")
    });
  });

  it("fails local Internet access only after all endpoints fail", async () => {
    const connect = vi.fn<TcpReachabilityCheck>().mockResolvedValue({ ok: false });
    const report = await verifyPostTuningConnectivity({ ...defaults, mode: "router-only", tcpCheck: connect });
    expect(connect).toHaveBeenCalledTimes(4);
    expect(report).toMatchObject({ intranetPassed: true, internetPassed: false, allPassed: false });
    expect(report.checks.map(check => check.passed)).toEqual([false, true, true]);
    expect(report.checks[0]?.latencyMs).toBeUndefined();
  });
});

describe("dual-sync", () => {
  const ids = ["local-internet-outbound", "router-lan-ssh", "router-wan-outbound", "vps-ssh-internal", "vps-external-outbound"];
  it("runs both scripts through the SSH adapter and reports all five checks in order", async () => {
    const runner = vi.fn<SshProcessRunner>(async (_file, args, { stdin }) => ({
      stdout: args.includes(routerConn.host) && stdin === ROUTER_CONNECTIVITY_CHECK_SCRIPT ? routerOutput :
        args.includes(vpsConn.host) && stdin === VPS_CONNECTIVITY_CHECK_SCRIPT ? vpsOutput : ""
    }));
    const report = await verifyPostTuningConnectivity({
      mode: "dual-sync", routerConn, vpsConn, sshRunner: runner, tcpCheck
    });
    expect(runner).toHaveBeenCalledTimes(2);
    expect(report).toMatchObject({ allPassed: true, intranetPassed: true, internetPassed: true, autoRolledBack: false });
    expect(report.checks.map(check => check.id)).toEqual(ids);
    expect(report.checks[2]?.detail).toContain("TCP 223.5.5.5:53");
    expect(report.checks[4]?.detailZh).toContain("ICMP 1.1.1.1");
    for (const check of report.checks) {
      expect(check.detail).toMatch(/[a-z]/i);
      expect(check.detailZh).toMatch(/\p{Script=Han}/u);
      expect(check.latencyMs).toBeGreaterThanOrEqual(0);
    }
  });

  it.each([
    [0, "", false], [1, "LAN_OK", true], [2, "WAN_OK", false],
    [3, "INTERNAL_OK", true], [4, "OUTBOUND_OK", false]
  ] as const)("isolates failure of check %i (%s)", async (index, flag, intranet) => {
    const report = await verifyPostTuningConnectivity({
      ...defaults, tcpCheck: async () => ({ ok: index !== 0 }),
      runSsh: async conn => {
        const stdout = conn === routerConn ? routerOutput : vpsOutput;
        return sshResult(flag ? stdout.replace(`${flag}=1`, `${flag}=0`) : stdout);
      }
    });
    expect(report).toMatchObject({ allPassed: false, intranetPassed: !intranet, internetPassed: intranet });
    expect(report.checks.filter(check => !check.passed).map(check => check.id)).toEqual([ids[index]]);
  });
});

describe("failure handling", () => {
  it.each(["throw", "unsuccessful exit", "untrusted output"])("keeps credentials out of reports on %s", async kind => {
    const password = ["sent", "inel", Date.now()].join("");
    const report = await verifyPostTuningConnectivity({
      ...defaults, vpsConn: { ...vpsConn, authMode: "password", password },
      localInternetEndpoints: [{ ...endpoints[0]!, label: password }],
      runSsh: async conn => {
        if (conn === routerConn) return sshResult(routerOutput);
        if (kind === "throw") throw new Error(password);
        const stdout = vpsOutput + `INTERNAL_DETAIL=${password}\nOUTBOUND_DETAIL=${password}\n`;
        return { ...sshResult(stdout, kind === "untrusted output"), stderr: password, error: password };
      }
    });
    expect(JSON.stringify(report).includes(password)).toBe(false);
    const passed = kind === "untrusted output";
    expect(report.checks.map(check => check.passed)).toEqual([true, true, true, passed, passed]);
    expect(report.allPassed).toBe(passed);
    for (const check of report.checks.slice(3)) {
      expect(check.detail).toBeTruthy();
      expect(check.detailZh).toBeTruthy();
      expect(check.latencyMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("handles synchronous router SSH and TCP errors without aborting the VPS checks", async () => {
    const report = await verifyPostTuningConnectivity({
      ...defaults,
      runSsh: conn => {
        if (conn === routerConn) throw new Error("remote diagnostic");
        return Promise.resolve(sshResult(vpsOutput));
      },
      tcpCheck: () => { throw new Error("local diagnostic"); }
    });
    expect(report.checks.map(check => check.passed)).toEqual([false, false, false, true, true]);
    expect(JSON.stringify(report)).not.toContain("diagnostic");
  });

  it("keeps the local check when no connection is provided and fails an empty endpoint list", async () => {
    const runSsh = vi.fn();
    const connect = vi.fn();
    const report = await verifyPostTuningConnectivity({
      mode: "vps-only", localInternetEndpoints: [], tcpCheck: connect, runSsh
    });
    expect(connect).not.toHaveBeenCalled();
    expect(runSsh).not.toHaveBeenCalled();
    expect(report).toMatchObject({
      allPassed: false, intranetPassed: false, internetPassed: false,
      checks: [{ id: "local-internet-outbound", passed: false }]
    });
  });

  it("does not pass verification with a successful local check alone", async () => {
    const report = await verifyPostTuningConnectivity({
      mode: "router-only", tcpCheck, localInternetEndpoints: [{ host: "::1", port: 443 }]
    });
    expect(report).toMatchObject({
      allPassed: false, intranetPassed: false, internetPassed: true,
      checks: [{ id: "local-internet-outbound", passed: true, detail: expect.stringContaining("[::1]:443") }]
    });
  });

  it.each([0, -1, 200.5, NaN, Infinity])("rejects invalid timeout %s before doing I/O", async timeoutMs => {
    const runSsh = vi.fn();
    const connect = vi.fn();
    await expect(verifyPostTuningConnectivity({ ...defaults, timeoutMs, tcpCheck: connect, runSsh }))
      .rejects.toThrow(/timeoutMs/);
    expect(runSsh).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("defaultTcpCheck", () => {
  it("measures real TCP handshakes on an ephemeral IPv4 loopback server, including DNS fallback", async () => {
    const server = await listen();
    try {
      for (const host of ["127.0.0.1", "localhost"]) {
        const result = await defaultTcpCheck(host, server.port, 2000);
        expect(result.ok).toBe(true);
        expect(result.latencyMs).toBeGreaterThanOrEqual(0);
      }
    } finally {
      await server.close();
    }
  });

  it("uses IPv6 for an IPv6 literal when loopback is available", async context => {
    const server = await listen(undefined, "::1").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT") return undefined;
      throw error;
    });
    if (!server) return context.skip();
    try {
      expect(await defaultTcpCheck("::1", server.port, 2000)).toMatchObject({ ok: true });
    } finally {
      await server.close();
    }
  });

  it("classifies a refused connection without a latency", async () => {
    const result = await defaultTcpCheck("127.0.0.1", await closedPort(), 2000);
    expect(result).toEqual({ ok: false, error: "refused" });
  });
});

describe("remote verification scripts", () => {
  it("ignores banners, trims keys and values, and preserves embedded equals signs", () => {
    const fields = parseKeyValueOutput("hello\r\n SSH_OK = 0\r\nSSH_OK=1\nBAD KEY=1\nLAN_IP=\n WAN_DETAIL= a=b=c \r\n");
    expect(fields).toEqual({ SSH_OK: "1", LAN_IP: "", WAN_DETAIL: "a=b=c" });
    expect(Object.getPrototypeOf(fields)).toBeNull();
  });

  it("sends LF-terminated sh scripts with the required ICMP and TCP fallbacks", () => {
    for (const script of [ROUTER_CONNECTIVITY_CHECK_SCRIPT, VPS_CONNECTIVITY_CHECK_SCRIPT]) {
      expect(script).not.toMatch(/\r|\[\[\s|\bfunction\b|pipefail/);
      expect(script.endsWith("\n")).toBe(true);
      expect(script).toContain("ip route show default");
      expect(script).toContain("route -n");
      for (const host of ["223.5.5.5", "1.1.1.1", "8.8.8.8"]) expect(script).toContain(`ping -c 1 -W 3 ${host}`);
      expect(script).toContain("nc -z -w 3 1.1.1.1 53");
    }
    expect(ROUTER_CONNECTIVITY_CHECK_SCRIPT).not.toContain("bash");
    expect(ROUTER_CONNECTIVITY_CHECK_SCRIPT).toContain("uci -q get network.lan.ipaddr");
    expect(ROUTER_CONNECTIVITY_CHECK_SCRIPT).toContain("ping -c 1 -W 3 119.29.29.29");
    expect(ROUTER_CONNECTIVITY_CHECK_SCRIPT).toContain("nc -z -w 3 223.5.5.5 53");
    expect(VPS_CONNECTIVITY_CHECK_SCRIPT).toContain("nc -z -w 3 8.8.8.8 53");
    expect(VPS_CONNECTIVITY_CHECK_SCRIPT).toContain("curl -sS --connect-timeout 3 -o /dev/null https://1.1.1.1");
    expect(VPS_CONNECTIVITY_CHECK_SCRIPT).not.toContain("/dev/tcp/");
  });

  const hasSh = spawnSync("sh", ["-n"], { input: "", windowsHide: true }).status === 0;
  function execute(script: string, fixture: string) {
    // All network and system commands are shell functions. Only text filters run locally.
    const stubs = ["ip", "route", "uci", "ss", "netstat", "ping", "nc", "curl", "timeout", "bash"]
      .map(name => `${name}() { return 1; }`).join("\n");
    return parseKeyValueOutput(execFileSync("sh", ["-s"], {
      input: [stubs, fixture, script].join("\n"), encoding: "utf8", windowsHide: true, timeout: 5000
    }));
  }

  it.skipIf(!hasSh)("uses OpenWrt UCI, legacy routes and TCP when all pings fail", () => {
    const fields = execute(ROUTER_CONNECTIVITY_CHECK_SCRIPT, `
uci() { echo 192.168.1.1; }
route() { echo '0.0.0.0 192.168.0.1 0.0.0.0 UG 0 0 0 wan'; }
nc() { [ "$*" = "-z -w 3 223.5.5.5 53" ]; }
`);
    expect(fields).toMatchObject({
      SSH_OK: "1", DEFAULT_ROUTE_OK: "1", LAN_OK: "1", LAN_IP: "192.168.1.1", WAN_OK: "1", WAN_DETAIL: "TCP 223.5.5.5:53"
    });
    expect(execute(ROUTER_CONNECTIVITY_CHECK_SCRIPT, "ip() { echo '172.31.0.0/16 dev eth0'; }"))
      .toMatchObject({ LAN_OK: "1", DEFAULT_ROUTE_OK: "0", WAN_OK: "0" });
    expect(execute(ROUTER_CONNECTIVITY_CHECK_SCRIPT, "ip() { echo 'inet 192.168.3.1/24 scope global br-lan'; }"))
      .toMatchObject({ LAN_OK: "1", LAN_IP: "192.168.3.1" });
    expect(execute(ROUTER_CONNECTIVITY_CHECK_SCRIPT, "")).toMatchObject({ LAN_OK: "0", WAN_OK: "0" });
  }, 20_000);

  it.skipIf(!hasSh)("distinguishes a VPS SSH listener, loopback, default route and failed outbound probes", () => {
    const fields = execute(VPS_CONNECTIVITY_CHECK_SCRIPT, `
ss() { echo 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* sshd'; }
ping() { [ "$*" = "-c 1 -W 3 8.8.8.8" ]; }
`);
    expect(fields).toMatchObject({ SSH_OK: "1", INTERNAL_OK: "1", OUTBOUND_OK: "1", OUTBOUND_DETAIL: "ICMP 8.8.8.8" });
    expect(execute(VPS_CONNECTIVITY_CHECK_SCRIPT, "ip() { echo 'inet 127.0.0.1/8 scope host lo'; }"))
      .toMatchObject({ INTERNAL_OK: "1", OUTBOUND_OK: "0" });
    expect(execute(VPS_CONNECTIVITY_CHECK_SCRIPT, "ip() { echo 'default via 192.168.1.1'; }"))
      .toMatchObject({ INTERNAL_OK: "1", DEFAULT_ROUTE_OK: "1" });
    expect(execute(VPS_CONNECTIVITY_CHECK_SCRIPT, "ping() { [ \"$*\" = \"-c 1 -W 3 1.1.1.1\" ] && return 0; echo 'SHOULD_NOT_RUN'; return 1; }"))
      .toMatchObject({ OUTBOUND_OK: "1", OUTBOUND_DETAIL: "ICMP 1.1.1.1" });
    expect(execute(VPS_CONNECTIVITY_CHECK_SCRIPT, "")).toMatchObject({ INTERNAL_OK: "0", OUTBOUND_OK: "0" });
  }, 20_000);
});
