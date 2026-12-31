import { describe, expect, it } from "vitest";
import { defaultOs, helpText, parseArgs } from "../src/args.js";

describe("parseArgs", () => {
  it("defaults to help and handles both forms of version and help", () => {
    expect(parseArgs([])).toEqual({ command: "help", lang: "en" });
    expect(parseArgs(["--lang", "zh", "-h"])).toEqual({ command: "help", lang: "zh" });
    expect(parseArgs(["plan", "--help"])).toMatchObject({ command: "help", topic: "plan" });
    for (const arg of ["--version", "-v"]) expect(parseArgs([arg])).toEqual({ command: "version" });
    for (const lang of ["zh", "en"] as const) {
      const help = helpText(lang);
      for (const cmd of ["probe", "compare", "plan", "ssh-config", "inspect", "audit", "rules", "ui"]) {
        expect(help).toContain("  " + cmd + " ");
      }
      expect(help).toContain(lang === "zh" ? "用法" : "Usage");
      expect(help).toContain("--fail-on error|warning|info|none");
    }
  });

  it("validates probe flags and resolves all defaults", () => {
    expect(parseArgs(["probe", "EXAMPLE.invalid"])).toMatchObject({
      command: "probe", target: {
        host: "example.invalid", port: 22, count: 8, family: "both", timeoutMs: 3000, includePmtu: false
      }, analysis: { clientOs: defaultOs() }, format: "text", failOn: "none", lang: "en"
    });
    expect(parseArgs(["probe", "::1", "--family", "6", "--pmtu", "--count=3", "--timeout", "500",
      "--port", "1234", "--lang", "zh", "--out", "a.json", "--format", "json", "--os", "macos",
      "--profile", "generic-4g", "--bandwidth", "9.5", "--fail-on", "warning"])).toMatchObject({
      target: { host: "::1", port: 1234, count: 3, timeoutMs: 500, family: 6, includePmtu: true },
      analysis: { clientOs: "macos", profileId: "generic-4g", bandwidthMbps: 9.5 },
      lang: "zh", out: "a.json", format: "json", failOn: "warning"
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
