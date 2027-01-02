import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  analyzeLinkAndPlan, createSimulatedProbe, RULE_CATALOG, type HostProbeReport, type OptimizationPlan,
  type TuningComparisonReport
} from "@vps-smooth/core";
import { validateGeneratedBundle } from "@vps-smooth/generator";
import { runCli, type CliOverrides } from "../src/cli.js";
import { startUiServer, type UiServer } from "../src/ui.js";
import { verification } from "./connectivity.js";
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
  it("reports version, usage errors and bilingual rules including router audits", async () => {
    expect(await run(["--version"])).toEqual({ code: 0, out: "1.0.3\n", err: "" });
    expect((await run(["--help", "--lang", "zh"])).out).toContain("用法");
    expect((await run(["compare", "one"])).code).toBe(1);
    expect((await run(["rules", "--lang", "zh"])).out).toContain(RULE_CATALOG[0]!.titleZh);
    const rules = JSON.parse((await run(["rules", "--format", "json"])).out);
    expect(rules).toContainEqual(expect.objectContaining({ category: "router" }));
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
    const result = await run(["probe", "node.invalid", "--pmtu", "--format", "markdown", "--lang", "en"], {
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

  it("inspects a VPS with a quoted identity and displays its hardware and negotiated link", async () => {
    const keyPath = String.raw`C:\SSH Keys\oci.key`;
    const inspectRemoteViaSsh = vi.fn(async () => ({
      distro: "Debian 13", cpuModel: "AMD EPYC 7B13", cpuCores: 4, uptimeSec: 93780,
      ramUsedMb: 1024, ramMb: 4096, swapMb: 0, diskUsedPct: 25,
      diskUsedGb: 12.5, diskTotalGb: 50, diskAvailGb: 35, netIface: "ens3",
      linkSpeedMbps: 2500, linkDuplex: "full" as const
    }));
    const result = await run(["inspect", "dev@node.invalid", "--identity", `"${keyPath}"`, "--lang", "en"], {
      probeHost: async () => report, inspectRemoteViaSsh
    });
    expect(result.code).toBe(0);
    expect(inspectRemoteViaSsh).toHaveBeenCalledExactlyOnceWith({
      user: "dev", host: "node.invalid", port: 22, authMode: "key", keyPath
    });
    expect(result.out).not.toContain(keyPath);
    expect(result.out).toContain("OS · Debian 13");
    expect(result.out).toContain("CPU · AMD EPYC 7B13 · 4 cores");
    expect(result.out).toContain("Uptime · 1d 2h");
    expect(result.out).toContain("RAM · 4096 MiB");
    expect(result.out).toContain("RAM used · 1024/4096 MiB");
    expect(result.out).toContain("Swap · 0 MiB");
    expect(result.out).toContain("Disk used · 25%");
    expect(result.out).toContain("Disk · 12.5/50 GiB used · 35 GiB free");
    expect(result.out).toContain("NIC · ens3 · 2.5 Gbps (2500 Mbps) · Full duplex");
  });

  it("shows router storage, overlay and negotiated link in Chinese with a quoted --key", async () => {
    const inspectRouterViaSsh = vi.fn(async () => ({
      distro: "OpenWrt 24.10", arch: "aarch64", cpuModel: "Cortex-A53", cpuCores: 2, uptimeSec: 3600,
      ramUsedMb: 96, ramMb: 256, diskUsedMb: 48, diskTotalMb: 128, diskAvailMb: 80, overlayAvailMb: 0,
      netIface: "eth1", linkSpeedMbps: 1000, linkDuplex: "full" as const
    }));
    const result = await run(["inspect-router", "root@router.invalid", "--key", '"router file"', "--lang", "zh"],
      { inspectRouterViaSsh });
    expect(result.code).toBe(0);
    expect(inspectRouterViaSsh).toHaveBeenCalledExactlyOnceWith({
      user: "root", host: "router.invalid", port: 22, authMode: "key", keyPath: "router file"
    });
    expect(result.out).toContain("OpenWrt 24.10 · aarch64");
    expect(result.out).toContain("CPU · Cortex-A53 · 2 核");
    expect(result.out).toContain("运行时间 · 1 小时");
    expect(result.out).toContain("已用内存 · 96/256 MiB");
    expect(result.out).toContain("磁盘 · 48/128 MiB 已用 · 80 MiB 可用");
    expect(result.out).toContain("Overlay 可用 · 0 MiB");
    expect(result.out).toContain("网卡 · eth1 · 1 Gbps (1000 Mbps) · 全双工");
  });

  it("keeps partial measurements usable without inventing totals or link speeds", async () => {
    const result = await run(["inspect", "dev@node.invalid", "--lang", "en", "--format", "markdown"], {
      probeHost: async () => report,
      inspectRemoteViaSsh: async () => ({
        cpuCores: 1, ramUsedMb: 0, diskAvailGb: 0, netIface: "ens3", nicDriver: "virtio_net"
      })
    });
    expect(result.out).toContain("CPU · 1 core");
    expect(result.out).toContain("RAM used · 0 MiB");
    expect(result.out).toContain("Disk · 0 GiB free");
    expect(result.out).toContain("NIC · ens3 · Virtual NIC (hypervisor-managed)");
    expect(result.out).not.toMatch(/undefined|Uptime ·/);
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
    const result = await run(["plan", "node.invalid", "--port", "2200", "--format", "markdown", "--lang", "en"], { probeHost });
    expect(probeHost).toHaveBeenCalledWith(expect.objectContaining({ host: "node.invalid", port: 2200 }));
    expect(result.out).toContain("# VPS Smooth · Optimization plan");
    expect((await run(["ssh-config", "absent.json"], { probeHost })).out).toContain("Port 2200");
    expect(probeHost).toHaveBeenLastCalledWith(expect.objectContaining({ host: "absent.json", port: 22 }));
  });

  it("applies a Windows SSH block and removes it offline without touching unmanaged entries", async () => {
    const config = join(await workspace(), "ssh_config");
    const original = "Host *\n  ServerAliveInterval 30\n";
    await writeFile(config, original);
    const probeHost = vi.fn(async () => report);
    const args = ["apply-ssh", report.host, "--user", "dev", "--os", "windows", "--port", "2200", "--config", config];
    expect((await run(args, { probeHost })).code).toBe(0);
    const content = await readFile(config, "utf8");
    expect(content).toContain("Host node.invalid\n    HostName node.invalid\n    User dev\n    Port 2200");
    expect(content).not.toContain("ControlMaster");
    expect(await readFile(config + ".vps-smooth.bak", "utf8")).toBe(original);
    expect((await run([...args, "--remove"], { probeHost })).code).toBe(0);
    expect(probeHost).toHaveBeenCalledOnce();
    expect(await readFile(config, "utf8")).toBe(original);
  });

  it("inspects the router with its own key and renders the plan in three formats", async () => {
    const inspectRouterViaSsh = vi.fn(async () => ({ isSideRouter: true, rpFilter: 1 }));
    const args = ["inspect-router", "root@router.invalid", "--port", "222", "--key", "router-file",
      "--profile", "openwrt-arm-side"];
    const result = await run([...args, "--format", "json"], { inspectRouterViaSsh });
    expect(result.code).toBe(0);
    expect(inspectRouterViaSsh).toHaveBeenCalledWith({
      user: "root", host: "router.invalid", port: 222, authMode: "key", keyPath: "router-file"
    });
    expect(JSON.parse(result.out)).toMatchObject({ snapshot: { rpFilter: 1 }, profile: { id: "openwrt-arm-side" } });
    expect((await run([...args, "--lang", "en"], { inspectRouterViaSsh })).out).toContain("VS-RTR-001");
    expect((await run([...args, "--lang", "zh", "--format", "markdown"], { inspectRouterViaSsh })).out)
      .toContain("# 路由器调优方案");
  });

  it("normalizes separate --vps-key and --router-key paths for dual tuning", async () => {
    const inspectRemoteViaSsh = vi.fn(async () => ({ ramMb: 4096 }));
    const inspectRouterViaSsh = vi.fn(async () => ({ isSideRouter: true }));
    const result = await run(["tune", "dev@node.invalid", "--mode=dual-sync", "--router", "root@router.invalid",
      "--vps-key", '  "vps file"  ', "--router-key", "'router file'"], {
      probeHost: async () => report, inspectRemoteViaSsh, inspectRouterViaSsh
    });
    expect(result.code).toBe(0);
    expect(inspectRemoteViaSsh).toHaveBeenCalledExactlyOnceWith({
      user: "dev", host: "node.invalid", port: 22, authMode: "key", keyPath: "vps file"
    });
    expect(inspectRouterViaSsh).toHaveBeenCalledExactlyOnceWith({
      user: "root", host: "router.invalid", port: 22, authMode: "key", keyPath: "router file"
    });
  });

  it("keeps the explicit router key override in router-only mode", async () => {
    const inspectRouterViaSsh = vi.fn(async () => ({ isSideRouter: true }));
    const result = await run(["tune", "root@router.invalid", "--mode=router-only", "--key", "default",
      "--router-key", '"router file"'], { inspectRouterViaSsh });
    expect(result.code).toBe(0);
    expect(inspectRouterViaSsh).toHaveBeenCalledExactlyOnceWith({
      user: "root", host: "router.invalid", port: 22, authMode: "key", keyPath: "router file"
    });
  });

  it("rejects empty, multiline or conflicting identity paths before connecting", async () => {
    const probeHost = vi.fn();
    for (const flags of [["--identity", '"  "'], ["--key", "path\n"], ["--vps-key", "one", "--key", "two"]]) {
      expect((await run(["inspect", "dev@node.invalid", ...flags], { probeHost })).code).toBe(1);
    }
    expect(probeHost).not.toHaveBeenCalled();
  });

  it("previews tune by default and runs only the generated Bash script after --yes", async () => {
    const executeRemoteScript = vi.fn(async () => ({
      ok: true, exitCode: 0, durationMs: 3, stdout: "", stderr: "", backupDir: "/backup/vps"
    }));
    const deps = {
      probeHost: vi.fn(async () => report), inspectRemoteViaSsh: vi.fn(async () => ({ ramMb: 4096 })),
      verifyPostTuningConnectivity: async () => verification(),
      executeRemoteScript
    };
    const args = ["tune", "dev@node.invalid", "--key", "vps-file", "--port", "2200", "--lang", "en"];
    expect((await run(args, deps)).out).toContain("Dry run");
    const preview = JSON.parse((await run([...args, "--format=json", "--dry-run"], deps)).out);
    expect(preview).toMatchObject({ mode: "vps-only", dryRun: true, bundle: { safety: { passed: true } } });
    expect(executeRemoteScript).not.toHaveBeenCalled();
    const applied = await run([...args, "--yes", "--format=json"], deps);
    expect(applied.code).toBe(0);
    const data = JSON.parse(applied.out);
    expect(executeRemoteScript).toHaveBeenCalledExactlyOnceWith(
      { user: "dev", host: "node.invalid", port: 2200, keyPath: "vps-file", authMode: "key" },
      data.bundle.applyScript, { shell: "bash" });
    expect(data.comparison).toMatchObject({ mode: "vps-only", backups: { vpsBackupDir: "/backup/vps" } });
    expect(deps.probeHost).toHaveBeenCalledTimes(4);
  });

  it.each(["en", "zh"] as const)("prints every check and pre-tuning issue in text and Markdown (%s)", async lang => {
    const zh = lang === "zh";
    const args = ["tune", "dev@node.invalid", "--mode=dual-sync", "--router", "root@router.invalid", "--yes", "--lang", lang];
    for (const failed of [undefined, "internet"] as const) {
      const render = (format: string) => run([...args, "--format", format], {
        probeHost: async () => report,
        inspectRemoteViaSsh: vi.fn().mockResolvedValueOnce({ congestionControl: "cubic" })
          .mockResolvedValue({ congestionControl: failed ? "cubic" : "bbr" }),
        inspectRouterViaSsh: async () => ({ isSideRouter: true, rpFilter: 1, mtuFixEnabled: false }),
        executeRemoteScript: async () => ({ ok: true, exitCode: 0, stdout: "", stderr: "", durationMs: 1 }),
        verifyPostTuningConnectivity: async () => verification(failed)
      });
      const comparison: TuningComparisonReport = JSON.parse((await render("json")).out).comparison;
      expect(comparison.beforeIssues.length).toBeGreaterThan(1);
      if (!failed) expect(comparison.beforeIssues.some(issue => issue.status === "resolved")).toBe(true);
      const text = await render("text");
      const markdown = await render("markdown");
      for (const { code, out, err } of [text, markdown]) {
        expect(code).toBe(failed ? 1 : 0);
        expect(err).toBe("");
        expect(out).toContain(zh ? comparison.connectivity!.summaryTextZh : comparison.connectivity!.summaryText);
        expect(out).toContain(zh ? "SSH 连接" : "SSH access");
        expect(out).toContain(zh ? "公网端点" : "Public endpoint");
        for (const { finding } of comparison.beforeIssues) {
          expect(out).toContain(finding.ruleId);
          expect(out).toContain(zh ? finding.titleZh : finding.title);
        }
      }
      expect(text.out).toContain(comparison.deliveryStatus);
      if (failed) {
        expect(text.out).toContain(zh ? "自动回滚 · VPS · 成功" : "Automatic rollback · VPS · OK");
        expect(text.out).toContain(zh ? "自动回滚 · 路由器 · 成功" : "Automatic rollback · Router · OK");
      }
      expect(text.out).toContain(zh ? comparison.summaryTextZh : comparison.summaryText);
      expect(text.out).toContain("PASS · " + (zh ? "内网" : "Intranet"));
      expect(text.out).toContain((failed ? "FAIL" : "PASS") + " · " + (zh ? "外网" : "Internet"));
      expect(text.out).toContain("0 ms");
      expect(text.out).toContain("12.5 ms");
      for (const { finding, status } of comparison.beforeIssues) {
        const state = zh ? (status === "resolved" ? "已修复" : "仍需关注") : status;
        expect(text.out).toContain([finding.ruleId, finding.severity, zh ? finding.titleZh : finding.title, state].join(" · "));
      }
      expect(markdown.out).toContain(zh ? "内外网连通性验收" : "Connectivity Verification");
      expect(markdown.out).toContain(zh ? "优调前发现的问题清单" : "Issues Detected Before Tuning");
      expect(markdown.out).toContain(zh ? "优调前后指标对比" : "Before vs After Metrics");
      expect(markdown.out).toContain(failed ? (zh ? "失败" : "FAIL") : (zh ? "通过" : "PASS"));
    }
  });

  it("keeps thrown SSH diagnostics off the terminal", async () => {
    const inspectRouterViaSsh = async () => { throw new Error("private process diagnostics"); };
    for (const args of [["inspect-router", "root@router.invalid"], ["tune", "root@router.invalid", "--mode=router-only"]]) {
      const result = await run([...args, "--lang=en"], { inspectRouterViaSsh });
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      expect(result.err).toContain("Remote operation failed");
      expect(result.err).not.toContain("private process diagnostics");
    }
  });

  it("uses the positional router target and exits nonzero on a failed execution", async () => {
    const exec = { ok: false, exitCode: 1, durationMs: 1, error: "failed", stdout: "", stderr: "" };
    const deps = {
      inspectRouterViaSsh: vi.fn(async () => ({ ramMb: 512 })), executeRemoteScript: vi.fn(async () => exec)
    };
    const args = ["tune", "root@router.invalid", "--mode", "router-only", "--router-profile", "linux-gateway"];
    expect((await run([...args, "--lang=zh"], deps)).out).toContain("仅预览");
    expect(deps.executeRemoteScript).not.toHaveBeenCalled();
    const applied = await run([...args, "--yes", "--format=json"], deps);
    expect(applied.code).toBe(1);
    expect(JSON.parse(applied.out)).toMatchObject({ ok: false, exec });
    expect(deps.executeRemoteScript).toHaveBeenCalledWith(expect.objectContaining({ host: "router.invalid" }),
      expect.stringContaining("#!/bin/sh"), { shell: "sh" });
  });

  it("previews dual rollback without SSH and restores both targets only with --yes", async () => {
    const executeRemoteScript = vi.fn<NonNullable<CliOverrides["executeRemoteScript"]>>(async () => ({
      ok: true, exitCode: 0, durationMs: 1, stdout: "", stderr: ""
    }));
    const deps = { probeHost: vi.fn(), inspectRouterViaSsh: vi.fn(), inspectRemoteViaSsh: vi.fn(), executeRemoteScript };
    const args = ["tune", "dev@node.invalid", "--mode=dual-sync", "--router", "root@router.invalid",
      "--router-key", "router-file", "--rollback", "--format=json"];
    const preview = JSON.parse((await run(args, deps)).out);
    expect(preview).toMatchObject({ dryRun: true, rollback: true });
    expect(executeRemoteScript).not.toHaveBeenCalled();
    const result = await run([...args, "--yes"], deps);
    expect(JSON.parse(result.out)).toMatchObject({ ok: true, vpsExec: { ok: true }, routerExec: { ok: true } });
    expect(executeRemoteScript.mock.calls.map(([conn, script, opts]) => [conn.host, script, opts?.shell])).toEqual([
      ["node.invalid", preview.rollbackScript, "bash"], ["router.invalid", preview.routerRollbackScript, "sh"]
    ]);
    expect(deps.probeHost).not.toHaveBeenCalled();
    expect(deps.inspectRouterViaSsh).not.toHaveBeenCalled();
    expect(deps.inspectRemoteViaSsh).not.toHaveBeenCalled();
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
