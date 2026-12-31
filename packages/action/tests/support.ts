import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";

const temp = fileURLToPath(new URL("../.vps-smooth-tmp/", import.meta.url));
const roots: string[] = [];

export function workspace() {
  mkdirSync(temp, { recursive: true });
  const root = mkdtempSync(join(temp, "test-"));
  roots.push(root);
  const dir = join(root, "checkout");
  mkdirSync(dir);
  const env = {
    GITHUB_WORKSPACE: dir,
    GITHUB_OUTPUT: join(root, "output"),
    GITHUB_STEP_SUMMARY: join(root, "summary")
  };
  function write(name: string, data: string) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    return path;
  }
  return { env, root, dir, write };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
