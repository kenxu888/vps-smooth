import { spawnSync } from "node:child_process";

export function runProcess(command, args, cwd = process.cwd()) {
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", windowsHide: true, timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"]
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} exited with ${result.signal ?? result.status}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}
