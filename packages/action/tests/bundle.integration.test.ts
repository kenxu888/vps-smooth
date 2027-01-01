import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { analyzeRouterAndPlan, createSimulatedProbe } from "@vps-smooth/core";
import { generateRouterBundle } from "@vps-smooth/generator";
import { ACTION_OUTPUT_NAMES } from "../src/manifest.js";
import { workspace } from "./support.js";

const pkg = fileURLToPath(new URL("../", import.meta.url));
const bundle = join(pkg, "dist/action.cjs");

function run(ctx: ReturnType<typeof workspace>, inputs: Record<string, string> = {}) {
  const entry = join(ctx.root, "standalone.cjs");
  copyFileSync(bundle, entry);
  const child = spawnSync(process.execPath, [entry], {
    cwd: ctx.dir, env: { ...ctx.env, ...inputs }, encoding: "utf8", timeout: 10_000
  });
  if (child.error) throw child.error;
  return child;
}

function outputs(path: string): Record<string, string> {
  return Object.fromEntries(readFileSync(path, "utf8").trim().split(/\r?\n/).map(line => {
    const split = line.indexOf("=");
    return [line.slice(0, split), line.slice(split + 1)];
  }));
}

it("runs the actual bundle, publishes reports and exits with a failed check without executing apply.sh", () => {
  const ctx = workspace();
  ctx.write("apply.sh", "# VPS Smooth\necho executed > sentinel\niptables -F\n");
  const child = run(ctx);
  expect(child.stderr).toBe("");
  expect(child.status).toBe(1);
  expect(child.stdout).toContain("::error file=apply.sh,line=3,title=VS-OCI-003");
  expect(existsSync(join(ctx.dir, "sentinel"))).toBe(false);
  const values = outputs(ctx.env.GITHUB_OUTPUT);
  expect(Object.keys(values)).toEqual(ACTION_OUTPUT_NAMES);
  expect(values).toMatchObject({ score: "75", grade: "C", passed: "false", "error-count": "1" });
  const summary = readFileSync(ctx.env.GITHUB_STEP_SUMMARY, "utf8");
  expect(summary).toContain("Firewall flush");
  expect(summary).toBe(readFileSync(values["report-markdown-path"]!, "utf8"));
  const report = JSON.parse(readFileSync(values["report-json-path"]!, "utf8"));
  expect(report.findings[0]).toMatchObject({ ruleId: "VS-OCI-003", file: "apply.sh", line: 3 });
});

it("audits a generated OpenWrt bundle alongside a probe, VPS sysctl and SSH config", () => {
  const ctx = workspace();
  const router = generateRouterBundle(analyzeRouterAndPlan({ osFamily: "openwrt" }));
  ctx.write("router/router-apply.sh", router.routerApplyScript);
  ctx.write("router/router-rollback.sh", router.routerRollbackScript);
  ctx.write("router/99-vps-smooth-router.conf", router.routerSysctlConf);
  ctx.write("probe.json", JSON.stringify(createSimulatedProbe()));
  ctx.write("99-vps-smooth.conf", "net.ipv4.tcp_mtu_probing = 1\n");
  ctx.write("ssh_config", "Host *\nServerAliveInterval 15\n");
  const child = run(ctx);
  expect(child.stderr).toBe("");
  expect(child.status).toBe(0);
  const values = outputs(ctx.env.GITHUB_OUTPUT);
  expect(values).toMatchObject({ passed: "true", "error-count": "0" });
  const report = JSON.parse(readFileSync(values["report-json-path"]!, "utf8"));
  expect(report.files).toHaveLength(6);
});

it("rejects a router LAN change in the standalone bundle without executing the script", () => {
  const ctx = workspace();
  ctx.write("router-apply.sh", "#!/bin/sh\necho executed > sentinel\nuci set network.lan.ipaddr=192.0.2.1\n");
  ctx.write("router-rollback.sh", "#!/bin/sh\necho executed > sentinel\n");
  ctx.write("99-vps-smooth-router.conf", "net.ipv4.tcp_mtu_probing = 1\n");
  const child = run(ctx);
  expect(child.stderr).toBe("");
  expect(child.status).toBe(1);
  expect(child.stdout).toContain("::error file=router-apply.sh,line=3,title=VS-RTR-SCRIPT");
  expect(child.stdout).not.toContain("192.0.2.1");
  expect(existsSync(join(ctx.dir, "sentinel"))).toBe(false);
  const values = outputs(ctx.env.GITHUB_OUTPUT);
  expect(values).toMatchObject({ score: "92", passed: "false", "error-count": "1" });
  const report = JSON.parse(readFileSync(values["report-json-path"]!, "utf8"));
  expect(report.files).toHaveLength(3);
  expect(report.findings).toMatchObject([
    { ruleId: "VS-RTR-SCRIPT", severity: "error", file: "router-apply.sh", line: 3 }
  ]);
});

it("succeeds with warnings at the default threshold and respects runner input names", () => {
  const ctx = workspace();
  ctx.write(".ssh/config", "Host *\nControlMaster auto\nServerAliveInterval 15\n");
  const child = run(ctx, { "INPUT_CLIENT-OS": "windows", INPUT_LOCALE: "zh", INPUT_ANNOTATE: "false" });
  expect(child.status).toBe(0);
  expect(child.stdout).not.toContain("::warning");
  expect(outputs(ctx.env.GITHUB_OUTPUT)).toMatchObject({ "warning-count": "1", passed: "true" });
  expect(readFileSync(ctx.env.GITHUB_STEP_SUMMARY, "utf8")).toContain("Windows 连接复用限制");
});

it("fails on a traversal attempt before publishing results", () => {
  const ctx = workspace();
  const child = run(ctx, { INPUT_FILES: "../outside.conf", "INPUT_FAIL-ON": "none" });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain("GITHUB_WORKSPACE");
  expect(existsSync(ctx.env.GITHUB_OUTPUT)).toBe(false);
});

it("reproduces the checked-in LF-only bundle byte for byte", () => {
  const digest = () => createHash("sha256").update(readFileSync(bundle)).digest("hex");
  const expected = digest();
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  for (let i = 0; i < 2; i++) {
    execFileSync(process.execPath, [tsc, "-p", "tsconfig.json"], { cwd: pkg });
    execFileSync(process.execPath, ["scripts/bundle.mjs"], { cwd: pkg });
    expect(digest()).toBe(expected);
  }
  const source = readFileSync(bundle, "utf8");
  expect(source).not.toContain("\r");
  expect(source).not.toContain("child_process");
  expect(source).not.toContain("@vps-smooth/");
  expect(source).not.toContain(pkg);
}, 30_000);
