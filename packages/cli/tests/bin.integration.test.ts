import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createSimulatedProbe, RULE_CATALOG } from "@vps-smooth/core";
import { expect, it } from "vitest";

function bin(...args: string[]) {
  const child = spawnSync(process.execPath, [resolve("dist/bin.js"), ...args], {
    encoding: "utf8", shell: false, windowsHide: true, timeout: 10000,
    env: { ...process.env, LC_ALL: "zh_CN.UTF-8" }
  });
  expect(child.error).toBeUndefined();
  expect(child.stderr).toBe("");
  expect(child.status).toBe(0);
  return child.stdout;
}

it("runs the compiled entry point for --version", () => {
  expect(bin("--version")).toBe("1.0.1\n");
});

it("emits only machine-readable JSON from the compiled rules command", () => {
  const rules = JSON.parse(bin("rules", "--format", "json"));
  expect(rules).toHaveLength(RULE_CATALOG.length);
  expect(rules[0]).toMatchObject({ ruleId: "VS-NET-001" });
});

it("uses the environment locale, supports --lang and previews rollback offline", () => {
  expect(bin("--help")).toContain("用法");
  expect(bin("inspect-router", "--help", "--lang", "en")).toContain("Router profiles");
  const preview = JSON.parse(bin("tune", "dev@node.invalid", "--rollback", "--format", "json"));
  expect(preview).toMatchObject({ mode: "vps-only", rollback: true, dryRun: true, ok: true });
  expect(preview.rollbackScript).toContain("$BACKUP_ROOT/latest");
  expect(preview.exec).toBeUndefined();
});

it("installs and removes a generated entry using only the specified config", async () => {
  const dir = await mkdtemp(resolve("cli-bin-"));
  try {
    const input = resolve(dir, "probe.json");
    const config = resolve(dir, "config");
    await writeFile(input, JSON.stringify(createSimulatedProbe({ host: "node.invalid", port: 2210 })));
    await writeFile(config, "Host other\n");
    const args = ["apply-ssh", input, "--config", config, "--alias", "lab", "--lang", "en"];
    expect(bin(...args)).toContain("created");
    expect(await readFile(config, "utf8")).toContain("Host lab\n    HostName node.invalid\n    User ubuntu\n    Port 2210");
    expect(bin(...args, "--remove")).toContain("removed");
    expect(await readFile(config, "utf8")).toBe("Host other\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
