import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

const scratch = mkdtempSync(join(import.meta.dirname, ".release-tests-"));
try {
  const result = spawnSync("npx vitest run --config scripts/vitest.config.mjs --configLoader native", {
    cwd: join(import.meta.dirname, ".."),
    shell: true,
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...process.env, TMPDIR: scratch, TEMP: scratch, TMP: scratch,
      npm_config_cache: scratch, npm_config_offline: "true", npm_config_yes: "false"
    }
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
