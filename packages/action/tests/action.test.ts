import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { analyzeLinkAndPlan, analyzeRouterAndPlan, createSimulatedProbe } from "@vps-smooth/core";
import { generateOptimizationBundle, generateRouterBundle } from "@vps-smooth/generator";
import { InputError, parseInputs, runAction } from "../src/index.js";
import { workspace } from "./support.js";

afterEach(() => { vi.restoreAllMocks(); });

it("uses the core probe score and ignores unrelated or malformed JSON during discovery", async () => {
  const { env, write } = workspace();
  const probe = createSimulatedProbe({ lossRate: 0.2, mtu: 1450 });
  write("nested/host-PROBE-01.json", JSON.stringify(probe));
  write("vps-smooth-west.json", JSON.stringify(probe));
  write("invalid-probe.json", "{");
  write("other-probe.json", JSON.stringify({ ...probe, ipv4: { received: 1 } }));
  write("vps-smooth-plan.json", JSON.stringify({ probe }));
  write("other.json", JSON.stringify(probe));
  write("node_modules/ssh_config", "Host *\n");
  const plan = analyzeLinkAndPlan(probe, { profileId: "oci-amd-micro" });
  const result = await runAction({ ...env, INPUT_ANNOTATE: "false" });
  expect(result.report.files.map(f => f.path)).toEqual(["nested/host-PROBE-01.json", "vps-smooth-west.json"]);
  expect(result.outputs.score).toBe(plan.summary.score);
  expect(result.outputs["error-count"]).toBe(2 * plan.summary.errorCount);
  expect(result.outputs.passed).toBe(false);
  expect(result.markdown).toContain("VS-NET-003");
  expect(result.markdown).not.toContain(probe.host);
  expect(JSON.parse(readFileSync(result.outputs["report-json-path"], "utf8"))).toEqual(result.report);
  await expect(runAction({ ...env, INPUT_FILES: "other-probe.json" })).rejects.toThrow(/HostProbeReport/);
});

it("flags a firewall flush and 64 MiB buffer on OCI Micro with file and line annotations", async () => {
  const { env, write } = workspace();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  write("99-vps-smooth.conf", "# tuning\niptables -F\nnet.core.rmem_max = 67108864\n");
  const { outputs, report } = await runAction(env);
  expect(outputs).toMatchObject({ passed: false, score: 50, grade: "F", "error-count": 2 });
  expect(report.findings.map(f => f.ruleId)).toEqual(["VS-OCI-003", "VS-OCI-001"]);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("::error file=99-vps-smooth.conf,line=2,title=VS-OCI-003"));
  expect(log).toHaveBeenCalledWith(expect.stringContaining("line=3,title=VS-OCI-001"));
  const allowed = await runAction({ ...env, "INPUT_FAIL-ON": "none", INPUT_ANNOTATE: "false" });
  expect(allowed.outputs.passed).toBe(true);
  expect(log).toHaveBeenCalledTimes(2);
});

it("audits Windows multiplexing and localizes warnings and recommendations", async () => {
  const { env, write } = workspace();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  for (const name of [".ssh/config", "ssh_config", "example.sshconfig"]) {
    write("client/" + name, "Host *\n ServerAliveInterval 20\n ControlMaster auto\n");
  }
  write("99-vps-smooth.conf", "iptables -F");
  const { outputs, markdown } = await runAction({
    ...env, "INPUT_CLIENT-OS": "windows", INPUT_LOCALE: "zh", INPUT_FAIL_ON: "warning",
    "INPUT_WORKING-DIRECTORY": "client", INPUT_WRITE_SUMMARY: "false"
  });
  expect(outputs).toMatchObject({ passed: false, "warning-count": 3, "error-count": 0 });
  expect(markdown).toContain("Windows 连接复用限制");
  expect(log).toHaveBeenCalledWith(expect.stringContaining("::warning file=client/.ssh/config,line=3"));
  expect(existsSync(env.GITHUB_STEP_SUMMARY)).toBe(false);
});

it("accepts clean generated files and only discovers managed apply scripts", async () => {
  const { env, write } = workspace();
  const plan = analyzeLinkAndPlan(createSimulatedProbe(), { profileId: "oci-amd-micro" });
  const bundle = generateOptimizationBundle(plan);
  write("generated/ssh_config", bundle.sshConfig);
  write("generated/99-vps-smooth.conf", bundle.sysctlConf);
  write("generated/apply.sh", bundle.applyScript);
  write("unrelated/apply.sh", "iptables -F");
  const { outputs, report } = await runAction(env);
  expect(report.files).toHaveLength(3);
  expect(outputs).toMatchObject({ passed: true, score: 100, grade: "A", "error-count": 0 });
  expect(report.findings).toEqual([]);
  const specified = await runAction({
    ...env, INPUT_FILES: "unrelated/apply.sh, generated/ssh_config\ngenerated/ssh_config", INPUT_ANNOTATE: "false"
  });
  expect(specified.report.files).toHaveLength(2);
  expect(specified.outputs).toMatchObject({ passed: false, score: 88, "error-count": 1 });
});

it.each(["openwrt", "linux"] as const)("discovers clean generated %s router files", async osFamily => {
  const { env, write } = workspace();
  const plan = analyzeRouterAndPlan({ osFamily, cpuCores: 4, availableCongestion: ["bbr"] });
  const bundle = generateRouterBundle(plan);
  write("router/router-apply.sh", bundle.routerApplyScript);
  write("router/router-rollback.sh", bundle.routerRollbackScript);
  write("router/99-vps-smooth-router.conf", bundle.routerSysctlConf);
  write("router/unrelated.sh", "passwd\n");
  const { outputs, report } = await runAction(env);
  expect(report.files).toEqual([
    { path: "router/99-vps-smooth-router.conf", kind: "sysctl", score: 100 },
    { path: "router/router-apply.sh", kind: "router", score: 100 },
    { path: "router/router-rollback.sh", kind: "router", score: 100 }
  ]);
  expect(report.findings).toEqual([]);
  expect(outputs).toMatchObject({ passed: true, "error-count": 0, score: 100 });
});

it("reports router lockout commands once each with their original line numbers", async () => {
  const { env, write } = workspace();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  write("router-apply.sh", "# iptables -F\r\nuci -q set \\\r\n  network.lan.ipaddr=192.0.2.1\r\n");
  write("router-rollback.sh", "iptables -F && passwd\n");
  const { outputs, report, markdown } = await runAction({ ...env, INPUT_FILES: "., router-rollback.sh" });
  expect(outputs).toMatchObject({ passed: false, "error-count": 3 });
  expect(report.findings).toMatchObject([
    { file: "router-apply.sh", line: 2, title: "LAN configuration change" },
    { file: "router-rollback.sh", line: 1, title: "Firewall flush" },
    { file: "router-rollback.sh", line: 1, title: "Password change" }
  ]);
  for (const finding of report.findings) {
    expect(finding).toMatchObject({ ruleId: "VS-RTR-SCRIPT", category: "router", severity: "error" });
  }
  expect(log).toHaveBeenCalledWith(expect.stringContaining("::error file=router-apply.sh,line=2,title=VS-RTR-SCRIPT"));
  expect(JSON.stringify(report)).not.toContain("192.0.2.1");
  expect(markdown).not.toContain("192.0.2.1");
});

it("still checks the last router command when a continuation is cut off at EOF", async () => {
  const { env, write } = workspace();
  write("router-apply.sh", "passwd \\");
  write("99-vps-smooth-router.conf", "iptables -F \\");
  const { outputs, report } = await runAction({ ...env, INPUT_ANNOTATE: "false" });
  expect(outputs).toMatchObject({ passed: false, "error-count": 2 });
  expect(report.findings).toMatchObject([
    { file: "99-vps-smooth-router.conf", line: 1, title: "Firewall flush" },
    { file: "router-apply.sh", line: 1, title: "Password change" }
  ]);
});

it("checks both sysctl limits and router commands in the router configuration without double counting", async () => {
  const { env, write } = workspace();
  write("99-vps-smooth-router.conf", "net.core.rmem_max = 67108864\niptables -F\npasswd\n");
  const { outputs, report } = await runAction({ ...env, INPUT_ANNOTATE: "false" });
  expect(outputs).toMatchObject({ passed: false, "error-count": 3, score: 25 });
  expect(report.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ ruleId: "VS-OCI-001", line: 1 }),
    expect.objectContaining({ ruleId: "VS-RTR-SCRIPT", line: 2 }),
    expect.objectContaining({ ruleId: "VS-RTR-SCRIPT", line: 3 })
  ]));
});

it("applies info thresholds without penalizing the probe score or annotating info", async () => {
  const { env, write } = workspace();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  write("report.json", JSON.stringify(createSimulatedProbe()));
  const result = await runAction({
    ...env, INPUT_PROFILE: "generic-4g", INPUT_CLIENT_OS: "windows", INPUT_FILES: "report.json", INPUT_FAIL_ON: "info"
  });
  expect(result.outputs).toMatchObject({ "info-count": 1, passed: false, score: 100 });
  expect(log).not.toHaveBeenCalled();
});

it("rejects invalid inputs and empty audits", async () => {
  const { env } = workspace();
  for (const key of ["PROFILE", "CLIENT_OS", "LOCALE", "ANNOTATE", "FAIL_ON"]) {
    expect(() => parseInputs({ ["INPUT_" + key]: "invalid" })).toThrow(InputError);
  }
  await expect(runAction(env)).rejects.toThrow(/No VPS Smooth files/);
});

it("contains traversal, linked directories and report writes within the workspace", async () => {
  const { env, dir, root, write } = workspace();
  const outside = join(root, "outside");
  mkdirSync(outside);
  write("../outside/ssh_config", "Host *");
  write("ssh_config", "Host *\nServerAliveInterval 10\n");
  symlinkSync(outside, join(dir, "linked"), "junction");
  const { report } = await runAction(env);
  expect(report.files).toHaveLength(1);
  for (const path of ["../outside/ssh_config", "linked/ssh_config", outside]) {
    await expect(runAction({ ...env, INPUT_FILES: path })).rejects.toThrow(/GITHUB_WORKSPACE/);
  }
  await expect(runAction({ ...env, INPUT_WORKING_DIRECTORY: "linked" })).rejects.toThrow(/GITHUB_WORKSPACE/);
  const another = workspace();
  another.write("ssh_config", "ServerAliveInterval 30");
  symlinkSync(outside, join(another.dir, ".vps-smooth-tmp"), "junction");
  await expect(runAction(another.env)).rejects.toThrow(/Unsafe report directory/);
});

it("keeps fail-on independent from the mean when a probe is unreachable", async () => {
  const { env, write } = workspace();
  write("vps-smooth-offline.json", JSON.stringify(createSimulatedProbe({ ipv4: false })));
  write("bundle/vps-smooth.conf", "net.core.rmem_max = 65536\n");
  const result = await runAction({ ...env, INPUT_ANNOTATE: "false" });
  expect(result.report.files.map(f => f.score)).toEqual([100, 0]);
  expect(result.outputs).toMatchObject({ score: 50, passed: false });
  expect(result.markdown).toContain("VS-NET-004");
});

it("rejects invalid ports before calling the core analyzer", async () => {
  const { env, write } = workspace();
  write("probe.json", JSON.stringify(createSimulatedProbe({ port: 65536 })));
  await expect(runAction({ ...env, INPUT_FILES: "probe.json" })).rejects.toThrow(/HostProbeReport/);
});
