import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const hasSh = spawnSync("sh", ["-n"], { input: "", windowsHide: true }).status === 0;

/** Run the actual probe against a temporary procfs, sysfs and release tree. */
export async function runFixture(script: string, files: Record<string, string>, stubs: string) {
  const cwd = await mkdtemp(join(tmpdir(), "vps-smooth-inspect-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(cwd, dirname(path)), { recursive: true });
      await writeFile(join(cwd, path), text);
    }
    const isolated = script.replace(/\/(etc|proc|sys|tmp)\//g, "./$1/").replaceAll("/overlay", "./overlay");
    return execFileSync("sh", ["-s"], {
      input: stubs + "\n" + isolated + "\n", cwd, encoding: "utf8", windowsHide: true,
      env: { ...process.env, HOME: cwd, ENV: "", BASH_ENV: "" }
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
