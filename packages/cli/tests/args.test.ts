import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_VERSION, defaultOs, detectOsLocale, helpText, parseArgs } from "../src/args.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("parseArgs", () => {
  it("defaults to help and handles both forms of version and help", () => {
    expect(CLI_VERSION).toBe("1.0.1");
    expect(parseArgs([])).toEqual({ command: "help", lang: detectOsLocale() });
    expect(parseArgs(["--lang", "zh", "-h"])).toEqual({ command: "help", lang: "zh" });
    expect(parseArgs(["plan", "--help"])).toMatchObject({ command: "help", topic: "plan" });
    for (const arg of ["--version", "-v"]) expect(parseArgs([arg])).toEqual({ command: "version" });
    for (const lang of ["zh", "en"] as const) {
      const help = helpText(lang);
      for (const cmd of ["probe", "compare", "plan", "ssh-config", "apply-ssh", "inspect", "inspect-router",
        "tune", "audit", "rules", "ui"]) {
        expect(help).toContain("  " + cmd + " ");
      }
      expect(help).toContain(lang === "zh" ? "用法" : "Usage");
      expect(help).toContain("--fail-on error|warning|info|none");
      expect(help).toContain("--mode vps-only|router-only|dual-sync");
      expect(help).toContain("--yes");
      expect(helpText(lang, "tune")).toContain("--format text|json|markdown");
      expect(helpText(lang, "inspect-router")).toContain("openwrt-arm-side");
      expect(helpText(lang, "inspect-router")).not.toContain("generic-4g");
    }
  });

  it("combines OS locale hints and respects explicit language overrides", () => {
    const options = Intl.DateTimeFormat().resolvedOptions();
    const intl = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...options, locale: "en-US" });
    expect(detectOsLocale({ LANG: "en_US.UTF-8" })).toBe("en");
    expect(detectOsLocale({ LANG: "zh_CN.UTF-8" })).toBe("zh");
    expect(detectOsLocale({ LC_MESSAGES: "zh_TW.UTF-8", LANG: "en" })).toBe("zh");
    intl.mockReturnValue({ ...options, locale: "zh-Hans" });
    expect(detectOsLocale({})).toBe("zh");
    intl.mockReturnValue({ ...options, locale: "en-US" });
    vi.stubEnv("LC_ALL", "zh_CN.UTF-8");
    for (const command of [[], ["ui"], ["rules"], ["tune", "dev@node.invalid"]]) {
      expect(parseArgs(command)).toMatchObject({ lang: "zh" });
      expect(parseArgs([...command, "--lang", "en"])).toMatchObject({ lang: "en" });
    }
  });

  it("validates probe flags and resolves all defaults", () => {
    expect(parseArgs(["probe", "EXAMPLE.invalid"])).toMatchObject({
      command: "probe", target: {
        host: "example.invalid", port: 22, count: 8, family: "both", timeoutMs: 3000, includePmtu: false
      }, analysis: { clientOs: defaultOs() }, format: "text", failOn: "none", lang: detectOsLocale()
    });
    expect(parseArgs(["probe", "::1", "--family", "6", "--pmtu", "--count=3", "--timeout", "500",
      "--port", "1234", "--lang", "zh", "--out", "a.json", "--format", "json", "--os", "macos",
      "--profile", "generic-4g", "--bandwidth", "9.5", "--fail-on", "warning"])).toMatchObject({
      target: { host: "::1", port: 1234, count: 3, timeoutMs: 500, family: 6, includePmtu: true },
      analysis: { clientOs: "macos", profileId: "generic-4g", bandwidthMbps: 9.5 },
      lang: "zh", out: "a.json", format: "json", failOn: "warning"
    });
  });

  it("separates local config, router inspection and dual tuning options", () => {
    expect(parseArgs(["apply-ssh", "node.invalid", "--alias", "demo", "--config", "config", "--remove"]))
      .toMatchObject({ remove: true, configPath: "config", analysis: { sshUser: "ubuntu", sshAlias: "demo" } });
    expect(parseArgs(["inspect-router", "root@[::1]", "--key", "file", "--profile", "linux-gateway"]))
      .toMatchObject({ conn: { user: "root", host: "::1", port: 22, keyPath: "file", authMode: "key" },
        routerProfileId: "linux-gateway" });
    expect(parseArgs(["tune", "dev@node.invalid"])).toMatchObject({ mode: "vps-only", dryRun: true, rollback: false });
    expect(parseArgs(["tune", "dev@node.invalid", "--format", "markdown"])).toMatchObject({ format: "markdown" });
    expect(parseArgs(["tune", "root@router.invalid", "--mode", "router-only", "--port", "2200", "--rollback"]))
      .toMatchObject({ routerConn: { host: "router.invalid", port: 2200 }, dryRun: true, rollback: true });
    expect(parseArgs(["tune", "dev@node.invalid", "--mode", "dual-sync", "--router", "root@router.invalid",
      "--port", "2222", "--router-port", "44", "--key", "one", "--router-key", "two", "--yes",
      "--profile", "generic-4g", "--router-profile", "openwrt-arm-side", "--format", "json"])).toMatchObject({
      dryRun: false, mode: "dual-sync", format: "json", analysis: { profileId: "generic-4g" },
      routerProfileId: "openwrt-arm-side", vpsConn: { host: "node.invalid", user: "dev", port: 2222, keyPath: "one" },
      routerConn: { host: "router.invalid", user: "root", port: 44, keyPath: "two", authMode: "key" }
    });
  });

  it("distinguishes default, explicit, labeled and IPv6 ports", () => {
    expect(parseArgs(["compare", "a", "b:22", "dev=c:80", "[::1]:44", "v6=::1", "[::1]", "--port", "88"]))
      .toMatchObject({ targets: [
        { host: "a", port: 88, count: 6 }, { host: "b", port: 22, count: 6 },
        { host: "c", label: "dev", port: 80, count: 6 }, { host: "::1", port: 44, count: 6 },
        { host: "::1", port: 88, label: "v6", count: 6 }, { host: "::1", port: 88, count: 6 }
      ] });
  });

  it("parses plan, ssh-config, inspect, audit, rules and ui independently", () => {
    expect(parseArgs(["plan", "x.json", "--open-ports", "80,443", "--harden-ssh", "--out-dir", "dest",
      "--proxy-jump", "jump", "--alias", "vps", "--format", "markdown"])).toMatchObject({
      command: "plan", input: "x.json", outDir: "dest", format: "markdown", hardenSsh: true,
      analysis: { openPorts: [80, 443], proxyJump: "jump", sshAlias: "vps", sshUser: "ubuntu" }
    });
    expect(parseArgs(["ssh-config", "a", "--user", "dev", "--port", "42", "--out", "config"]))
      .toMatchObject({ analysis: { sshUser: "dev" }, port: 42, out: "config" });
    expect(parseArgs(["inspect", "dev@[::1]"])).toMatchObject({ user: "dev", host: "::1", port: 22 });
    expect(parseArgs(["audit", "a", "b", "--fail-on", "error"])).toMatchObject({ files: ["a", "b"], failOn: "error" });
    expect(parseArgs(["rules", "--lang=zh"])).toMatchObject({ lang: "zh", format: "text" });
    expect(parseArgs(["ui"])).toMatchObject({ host: "127.0.0.1", port: 0, open: true, files: [] });
    expect(parseArgs(["ui", "--host", "::1", "--port", "9090", "--no-open", "a.json"]))
      .toMatchObject({ host: "::1", port: 9090, open: false, files: ["a.json"] });
  });

  it.each([
    "apply-ssh a --alias *", "apply-ssh a --remove=true", "inspect-router a", "inspect-router root@a --profile generic-1g",
    "tune dev@a --mode dual-sync", "tune dev@a --mode fast", "tune dev@a --format xml", "tune dev@a --yes=false",
    "tune dev@a --yes --dry-run", "tune dev@a --router root@b", "tune dev@a --mode router-only --router-port 0",
    "tune dev@a --mode dual-sync --router b", "tune dev@a --mode router-only --router-profile generic-1g",
    "other", "probe", "probe a b", "compare a", "compare a [::1]:0", "plan a --open-ports 80,0",
    "inspect a", "inspect dev@a@b", "inspect a!@b", "audit", "rules a", "rules --format markdown",
    "ui --host 0.0.0.0", "ui --host ::", "ui --port 65536", "ui --no-open=true", "probe a --count 31",
    "probe a --family any", "probe a --timeout 199", "probe a --port 0", "probe a --profile nope",
    "probe a --os win", "plan a --bandwidth NaN", "plan a --bandwidth 0", "probe a --lang fr",
    "audit x --fail-on high", "ssh-config a --format json", "probe a --pmtu --pmtu", "plan a --out-dir",
    "probe a --mystery value", "audit a --lang --format text", "probe a --port 1e2", "probe a;bad"
  ])("rejects %s", line => {
    expect(() => parseArgs(line.split(" "))).toThrow();
  });
});
