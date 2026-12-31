import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  analyzeLinkAndPlan, createSimulatedProbe, RULE_CATALOG, type HostProbeReport, type OptimizationPlan
} from "@vps-smooth/core";
import { validateGeneratedBundle } from "@vps-smooth/generator";
import { runCli, type CliOverrides } from "../src/cli.js";
import { startUiServer, type UiServer } from "../src/ui.js";
import { loopback } from "./loopback.js";

async function run(args: string[], deps: CliOverrides = {}) {
  let out = "", err = "";
  const code = await runCli(args, { ...deps, stdout: s => { out += s; }, stderr: s => { err += s; } });
  return { code, out, err };
}

const tempDirs: string[] = [];
async function workspace() {
  const dir = await mkdtemp(resolve("cli-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const report = createSimulatedProbe({ host: "node.invalid", port: 2200, sampleCount: 4 });

describe("runCli", () => {
  it("reports version, usage errors and 18 bilingual rules", async () => {
    expect(await run(["--version"])).toEqual({ code: 0, out: "0.1.0\n", err: "" });
    expect((await run(["--help", "--lang", "zh"])).out).toContain("用法");
    expect((await run(["compare", "one"])).code).toBe(1);
    expect((await run(["rules", "--lang", "zh"])).out).toContain(RULE_CATALOG[0]!.titleZh);
    const rules = JSON.parse((await run(["rules", "--format", "json"])).out);
    expect(rules).toHaveLength(18);
    expect(rules).toEqual(RULE_CATALOG);
  });

  it("probes a real TCP server and reuses the saved JSON without network access", async () => {
    const target = await loopback();
    const file = join(await workspace(), "output", "probe.json");
    try {
      const result = await run(["probe", target.host, "--port", String(target.port), "--count", "2", "--family", "4",
        "--timeout", "1000", "--out", file, "--format", "json", "--profile", "generic-1g", "--fail-on", "warning"]);
      expect(result).toEqual({ code: 2, out: "", err: "" });
      const saved: HostProbeReport = JSON.parse(await readFile(file, "utf8"));
      expect(saved).toMatchObject({
        host: target.host, port: target.port, preferredFamily: 4, ipv4: { sent: 2, received: 2 },
        sshBanner: { reachable: true, software: "loopback" }
      });
      const probeHost = vi.fn(async () => report);
      const plan = await run(["plan", file, "--format", "json", "--profile", "generic-4g", "--bandwidth", "40"], { probeHost });
      expect(plan.code).toBe(0);
      expect(JSON.parse(plan.out)).toMatchObject({ probe: saved, profile: { id: "generic-4g" }, bandwidthMbps: 40 });
      expect(probeHost).not.toHaveBeenCalled();
    } finally {
      await target.close();
    }
  });

  it("includes measured stacks, banner and PMTU in readable reports", async () => {
    const result = await run(["probe", "node.invalid", "--pmtu", "--format", "markdown"], {
      probeHost: async () => report
    });
    expect(result.out).toContain("## Probe details");
    expect(result.out).toContain("4/4 TCP connects");
    expect(result.out).toContain("SSH banner · received");
    expect(result.out).toContain("PMTU · measured");
    const inspected = await run(["inspect", "dev@node.invalid", "--lang", "zh"], {
      probeHost: async () => report, inspectRemoteViaSsh: async () => ({ ramMb: 4096, swapMb: 0, diskUsedPct: 70 })
    });
    expect(inspected.out).toContain("磁盘使用率 · 70%");
    expect(inspected.out).toContain("RAM · 4096 MiB");
  });

  it("ranks labeled loopback targets and supports Markdown and --out", async () => {
    const target = await loopback();
    try {
      const file = join(await workspace(), "comparison.json");
      const result = await run(["compare", "one=" + target.host, "two=" + target.host + ":" + target.port,
        "--port", String(target.port), "--count", "1", "--format", "json", "--out", file]);
      expect(result).toEqual({ code: 0, out: "", err: "" });
      const { rankings } = JSON.parse(await readFile(file, "utf8"));
      expect(rankings.map((entry: { label: string }) => entry.label).sort()).toEqual(["one", "two"]);
      const markdown = await run(["compare", "a", "b", "--format", "markdown", "--lang", "zh"],
        { probeMany: async () => [report, report] });
      expect(markdown.out).toContain("# VPS Smooth · 节点排名");
    } finally {
      await target.close();
    }
  });

  it("writes and independently validates all five LF artifacts with the requested settings", async () => {
    const dir = await workspace();
    const input = join(dir, "probe.json");
    const outDir = join(dir, "bundle");
    await writeFile(input, JSON.stringify({ report }));
    const result = await run(["plan", input, "--os", "linux", "--profile", "oci-amd-micro", "--alias", "office",
      "--harden-ssh", "--user", "dev", "--open-ports", "80,443", "--out-dir", outDir, "--lang", "zh"]);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    const files = ["ssh_config", "99-vps-smooth.conf", "apply.sh", "rollback.sh", "audit-plan.md"];
    expect((await readdir(outDir)).sort()).toEqual([...files].sort());
    const contents = await Promise.all(files.map(name => readFile(join(outDir, name), "utf8")));
    for (const [i, content] of contents.entries()) {
      expect(content).not.toContain("\r");
      expect(content).toContain("\n");
      expect(result.out).toContain(files[i]);
    }
    const plan = analyzeLinkAndPlan(report, {
      profileId: "oci-amd-micro", clientOs: "linux", sshAlias: "office", sshUser: "dev", openPorts: [80, 443]
    });
    const check = validateGeneratedBundle({
      sshConfig: contents[0]!, sysctlConf: contents[1]!, applyScript: contents[2]!,
      rollbackScript: contents[3]!, auditPlanMarkdown: contents[4]!
    }, plan);
    expect(check).toEqual({ passed: true, errors: [], warnings: [] });
    expect(contents[0]).toContain("Host office");
    expect(contents[2]).toContain("SSH_PORT=2200");
    expect(contents[2]).toContain("PasswordAuthentication no");
  });

  it("uses the first report in an array, overrides the port and generates Windows SSH config", async () => {
    const dir = await workspace();
    const file = join(dir, "a.json"), out = join(dir, "ssh_config");
    await writeFile(file, JSON.stringify([report, {}]));
    const r = await run(["ssh-config", file, "--os", "windows", "--port", "2222", "--alias", "demo",
      "--proxy-jump", "bastion", "--out", out, "--lang", "zh"]);
    expect(r).toEqual({ code: 0, out: "", err: "" });
    const config = await readFile(out, "utf8");
    for (const s of ["Host demo", "HostName node.invalid", "Port 2222", "User ubuntu", "ProxyJump bastion"]) {
      expect(config).toContain(s);
    }
    expect(config).not.toContain("ControlMaster");
  });

  it("probes live inputs first, including hostnames that end in .json", async () => {
    const probeHost = vi.fn(async () => report);
    const result = await run(["plan", "node.invalid", "--port", "2200", "--format", "markdown"], { probeHost });
    expect(probeHost).toHaveBeenCalledWith(expect.objectContaining({ host: "node.invalid", port: 2200 }));
    expect(result.out).toContain("# VPS Smooth · Optimization plan");
    expect((await run(["ssh-config", "absent.json"], { probeHost })).out).toContain("Port 2200");
    expect(probeHost).toHaveBeenLastCalledWith(expect.objectContaining({ host: "absent.json", port: 22 }));
  });

  it("runs the pre-SSH probe first and uses the read-only snapshot for analysis", async () => {
    const order: string[] = [];
    const result = await run(["inspect", "dev@node.invalid", "--port", "2200", "--format", "json"], {
      probeHost: async () => { order.push("probe"); return report; },
      inspectRemoteViaSsh: async options => {
        order.push("inspect");
        expect(options).toEqual({ user: "dev", host: "node.invalid", port: 2200 });
        return { ramMb: 12288, arch: "arm64", isOci: true };
      }
    });
    expect(order).toEqual(["probe", "inspect"]);
    const plan: OptimizationPlan = JSON.parse(result.out);
    expect(plan.profile.id).toBe("oci-arm-a1-small");
    expect(plan.probe.remote?.isOci).toBe(true);
    expect(plan.sshClient.user).toBe("dev");
    expect(report.remote).toBeUndefined();
  });

  it("audits JSON, SSH, sysctl and shell text per file and honors each threshold", async () => {
    const dir = await workspace();
    const files = ["report.json", "config", "99-vps-smooth.conf", "apply.sh"].map(name => join(dir, name));
    const text = [JSON.stringify(report), "Host demo\n  ControlMaster auto\n  ServerAliveInterval 30\n",
      "net.core.rmem_max = 90000000\n", "#!/bin/sh\niptables -F\n"];
    await Promise.all(files.map((file, i) => writeFile(file, text[i]!)));
    const args = ["audit", ...files, "--os", "windows", "--format", "json"];
    const result = await run([...args, "--fail-on", "error"]);
    expect(result.code).toBe(2);
    const findings = JSON.parse(result.out);
    for (const file of files) expect(findings).toContainEqual(expect.objectContaining({ file }));
    expect(findings).toContainEqual(expect.objectContaining({ file: files[3], ruleId: "VS-OCI-003", severity: "error" }));
    expect((await run(args)).code).toBe(0);
    const warning = ["audit", files[1]!, "--os", "windows"];
    expect((await run([...warning, "--fail-on", "error"])).code).toBe(0);
    expect((await run([...warning, "--fail-on", "warning"])).code).toBe(2);
    const info = await run(["audit", files[0]!, "--profile", "generic-4g", "--os", "windows", "--lang", "zh",
      "--format", "markdown", "--fail-on", "info"]);
    expect(info.code).toBe(2);
    expect(info.out).toContain("# 审计结果");
    await writeFile(files[2]!, "net.ipv4.tcp_mtu_probing = 1\n");
    expect((await run(["audit", files[2]!, "--fail-on", "info"])).code).toBe(0);
  });

  it("preloads multiple reports and respects --no-open in the real UI command", async () => {
    const file = join(await workspace(), "reports.json");
    await writeFile(file, JSON.stringify([report, { ...report, label: "second" }]));
    const openBrowser = vi.fn();
    const listeners: UiServer[] = [];
    try {
      const result = await run(["ui", file, "--no-open"], { openBrowser, startUiServer: async options => {
        const ui = await startUiServer(options);
        listeners.push(ui);
        return ui;
      } });
      expect(result.out).toContain(listeners[0]!.url);
      expect(openBrowser).not.toHaveBeenCalled();
      const html = await (await fetch(listeners[0]!.url)).text();
      expect(html).toContain('"label":"second"');
    } finally {
      for (const ui of listeners) await ui.close();
    }
  });

  it("keeps only probe fields when importing nested JSON into a plan", async () => {
    const file = join(await workspace(), "report.json");
    const remote = { ramMb: 4096, availableCongestion: ["cubic", "bbr"] };
    const extras = { unrelated: "external data" };
    await writeFile(file, JSON.stringify({
      ...report, ...extras, remote: { ...remote, ...extras }, ipv4: { ...report.ipv4, ...extras,
        samples: report.ipv4!.samples.map(s => ({ ...s, ...extras })) }
    }));
    const result = await run(["plan", file, "--format", "json"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out).probe).toEqual(JSON.parse(JSON.stringify({ ...report, remote })));
    expect(result.out).not.toContain("external data");
  });

  it("rejects malformed reports without echoing contents or probing", async () => {
    const file = join(await workspace(), "bad.json");
    const probeHost = vi.fn(async () => report);
    for (const content of ["hidden input", "{}", "[]", JSON.stringify({ ...report, port: 0 })]) {
      await writeFile(file, content);
      const result = await run(["plan", file], { probeHost });
      expect(result.code).toBe(1);
      expect(result.err).not.toContain("hidden input");
    }
    expect(probeHost).not.toHaveBeenCalled();
  });
});
