import { describe, expect, it } from "vitest";
import { analyzeLinkAndPlan, auditSshConfigText, createSimulatedProbe } from "@vps-smooth/core";
import { generateSshConfig, shQuote } from "../src/index.js";

describe("SSH client configuration", () => {
  it("selects IPv6 and Windows-safe settings, including a jump chain", () => {
    const plan = analyzeLinkAndPlan(createSimulatedProbe({
      host: "db.example.invalid", port: 2222, rttMs: 340, ipv6: { rttMs: 230, jitterMs: 25 }
    }), {
      sshAlias: "db", sshUser: "operator", clientOs: "windows", bandwidthMbps: 20,
      proxyJump: "relay@jump.example.invalid:2200,[2001:db8::1]:2222"
    });
    const config = generateSshConfig(plan);
    expect(config).toContain("Target OS windows");
    expect(config).toMatch(/RTT 230 ms .*Jitter 25 ms .*Loss 0% .*Preferred stack IPv6/);
    expect(config).toContain("Unix socket");
    expect(config).not.toMatch(/Control(?:Master|Path|Persist)/);
    expect(config.split("\n").filter(line => !line.startsWith("#"))).toEqual([
      "Host db", "    HostName db.example.invalid", "    User operator", "    Port 2222",
      "    AddressFamily inet6", "    ServerAliveInterval 15", "    ServerAliveCountMax 4",
      "    TCPKeepAlive yes", "    ConnectTimeout 20", "    IPQoS cs0", "    Compression yes",
      "    ProxyJump relay@jump.example.invalid:2200,[2001:db8::1]:2222", ""
    ]);
    expect(auditSshConfigText(config, "windows")).toEqual([]);
  });

  it.each(["macos", "linux"] as const)("enables socket reuse on %s and honors comment preferences", clientOs => {
    const plan = analyzeLinkAndPlan(createSimulatedProbe({ ipv6: { rttMs: 190 } }), { clientOs });
    const config = generateSshConfig(plan, { locale: "zh" });
    expect(config).toContain("抖动");
    expect(config).toContain("mkdir -p ~/.ssh && chmod 700 ~/.ssh");
    expect(config).toContain("AddressFamily inet\n");
    expect(config).toContain("ControlMaster auto\n    ControlPath ~/.ssh/cm-%r@%h:%p\n    ControlPersist 10m");
    expect(config).not.toMatch(/Compression|ProxyJump|\r/);
    expect(auditSshConfigText(config, clientOs)).toEqual([]);
    const plain = generateSshConfig(plan, { includeComments: false });
    expect(plain).toBe(config.slice(config.indexOf("Host ")));
  });

  it("omits an undetermined address family and safely handles raw IPv6", () => {
    const plan = analyzeLinkAndPlan(createSimulatedProbe({ host: "::1", lossRate: 1 }));
    const config = generateSshConfig(plan);
    expect(config).toContain("HostName ::1");
    expect(config).not.toMatch(/AddressFamily|^Host -/m);
    expect(auditSshConfigText(config, "linux")).toEqual([]);
  });

  it.each([
    ["hostAlias", "prod\nHost *"], ["hostAlias", "*"], ["hostName", "node\r\nProxyCommand x"],
    ["hostName", "%h"], ["user", "one two"], ["user", "x\t"], ["user", "x'"], ["user", "x\u0000"],
    ["proxyJump", "relay\nHost *"], ["proxyJump", "-oX"], ["proxyJump", "relay;exit"],
    ["proxyJump", "relay:65536"], ["proxyJump", "x@relay,$(exit)"], ["proxyJump", "x@host:0"],
    ["port", 0], ["port", 65536], ["port", "22\nHost *"], ["serverAliveInterval", 61]
  ])("rejects unsafe %s input", (field, value) => {
    const plan = analyzeLinkAndPlan(createSimulatedProbe());
    Object.assign(plan.sshClient, { [field]: value });
    expect(() => generateSshConfig(plan)).toThrow();
  });

  it("escapes shell literals including embedded quotes", () => {
    expect(shQuote("")).toBe("''");
    expect(shQuote("a'b $x")).toBe("'a'\\''b $x'");
    expect(() => shQuote("a\rb")).toThrow();
  });
});
