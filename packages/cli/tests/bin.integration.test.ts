import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";

function bin(...args: string[]) {
  const child = spawnSync(process.execPath, [resolve("dist/bin.js"), ...args], {
    encoding: "utf8", shell: false, windowsHide: true, timeout: 10000
  });
  expect(child.error).toBeUndefined();
  expect(child.stderr).toBe("");
  expect(child.status).toBe(0);
  return child.stdout;
}

it("runs the compiled entry point for --version", () => {
  expect(bin("--version")).toBe("0.1.0\n");
});

it("emits only machine-readable JSON from the compiled rules command", () => {
  const rules = JSON.parse(bin("rules", "--format", "json"));
  expect(rules).toHaveLength(18);
  expect(rules[0]).toMatchObject({ ruleId: "VS-NET-001" });
});
