import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandResult } from "./command.js";
import { validateHost, validatePort, validateTimeoutMs } from "./validate.js";

export interface SshConnectionInput {
  host: string;
  port?: number;
  user?: string;
  authMode?: "agent" | "key" | "password";
  keyPath?: string;
  password?: string;
  timeoutMs?: number;
  strictHostKeyChecking?: "accept-new" | "yes" | "no";
}

export type SshProcessRunner = (
  file: string, args: string[],
  /** Only the per-invocation SSH environment overrides are supplied. */
  options: { timeout: number; shell: false; env: NodeJS.ProcessEnv; stdin?: string }
) => Promise<CommandResult & { exitCode?: number }>;

export interface SshExecResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  error?: string;
}

export function validateSshConnection({
  host, user, port = 22, authMode = "agent", keyPath, password,
  timeoutMs = 10000, strictHostKeyChecking = "accept-new"
}: SshConnectionInput) {
  const address = validateHost(host);
  validatePort(port);
  validateTimeoutMs(timeoutMs);
  if (user !== undefined && (typeof user !== "string" || !/^[a-zA-Z0-9._][a-zA-Z0-9._-]{0,63}$/.test(user))) {
    throw new TypeError("Invalid SSH user");
  }
  if (!["accept-new", "yes", "no"].includes(strictHostKeyChecking)) {
    throw new TypeError("Invalid StrictHostKeyChecking mode");
  }
  if (!["agent", "key", "password"].includes(authMode)) throw new TypeError("Invalid SSH auth mode");
  if (authMode === "key" && (typeof keyPath !== "string" || !keyPath.trim() || /[\0\r\n]/.test(keyPath))) {
    throw new TypeError("Invalid SSH keyPath");
  }
  if (authMode === "password" && (typeof password !== "string" || !password || /[\0\r\n]/.test(password))) {
    throw new TypeError("A single-line SSH password is required");
  }
  return { host: address, user, port, authMode, timeoutMs, strictHostKeyChecking };
}

const runProcess: SshProcessRunner = (file, args, { timeout, env, stdin }) =>
  new Promise((resolve, reject) => {
    const childEnv = { ...process.env };
    for (const key of Object.keys(childEnv)) {
      if (/^(VPS_SMOOTH_SSH_SECRET|SSH_ASKPASS|SSH_ASKPASS_REQUIRE)$/i.test(key)) delete childEnv[key];
    }
    let writeFailed = false;
    const child = execFile(file, args, {
      shell: false, windowsHide: true, timeout, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
      env: Object.assign(childEnv, env)
    }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") return reject(error);
      if (!error && writeFailed) return reject(new Error("Incomplete SSH stdin"));
      resolve({ stdout, stderr, code: error ? Number(error.code) : 0 });
    });
    // An early sudo/SSH rejection may close the pipe before the whole script is written.
    child?.stdin?.on("error", () => { writeFailed = true; });
    child?.stdin?.end(stdin);
  });

// Delayed expansion keeps Windows command metacharacters in the value literal.
const askpass = process.platform === "win32"
  ? "@setlocal EnableDelayedExpansion\r\n@echo(!VPS_SMOOTH_SSH_SECRET!\r\n"
  : "#!/bin/sh\nprintf '%s\\n' \"$VPS_SMOOTH_SSH_SECRET\"\n";

/** remoteCommand is trusted remote shell code. Pass script bodies via stdin. */
export async function runSshCommand(
  conn: SshConnectionInput, remoteCommand: string,
  { stdin, timeoutMs, runner = runProcess }: {
    stdin?: string; timeoutMs?: number; runner?: SshProcessRunner;
  } = {}
): Promise<SshExecResult> {
  const { host, user, port, authMode, strictHostKeyChecking, timeoutMs: connectMs } = validateSshConnection(conn);
  const { keyPath, password } = conn;
  const timeout = timeoutMs ?? connectMs;
  if (!Number.isInteger(timeout) || timeout < 200 || timeout > 2147483647) {
    throw new RangeError("Invalid SSH process timeoutMs");
  }
  if (typeof remoteCommand !== "string" || !remoteCommand.trim() || remoteCommand.includes("\0")) {
    throw new TypeError("Invalid remote command");
  }
  const args = [
    "-o", `ConnectTimeout=${Math.ceil(Math.min(timeout, connectMs) / 1000)}`,
    "-o", `StrictHostKeyChecking=${strictHostKeyChecking}`, "-p", String(port)
  ];
  if (authMode === "password") {
    args.push("-o", "BatchMode=no", "-o", "NumberOfPasswordPrompts=1",
      "-o", "PreferredAuthentications=password,keyboard-interactive");
  } else {
    args.push("-o", "BatchMode=yes");
    if (authMode === "key") args.push("-o", "IdentitiesOnly=yes", "-i", keyPath!);
  }
  args.push("--", user === undefined ? host : `${user}@${host}`, remoteCommand);

  const start = performance.now();
  const env: NodeJS.ProcessEnv = {};
  let dir: string | undefined;
  try {
    if (authMode === "password") {
      dir = await mkdtemp(join(tmpdir(), "vps-smooth-askpass-"));
      const helper = join(dir, process.platform === "win32" ? "askpass.cmd" : "askpass.sh");
      await writeFile(helper, askpass, { flag: "wx", mode: 0o700 });
      if (process.platform !== "win32") await chmod(helper, 0o700);
      env.SSH_ASKPASS = helper;
      env.SSH_ASKPASS_REQUIRE = "force";
      env.DISPLAY = "vps-smooth:0";
      env.VPS_SMOOTH_SSH_SECRET = password;
    }
    const result = await runner("ssh", args, { timeout, shell: false, env, stdin });
    const exitCode = result.exitCode ?? result.code ?? 0;
    const scrub = (text: string) => password ? text.replaceAll(password, "[REDACTED]") : text;
    return {
      ok: exitCode === 0, exitCode, stdout: scrub(result.stdout), stderr: scrub(result.stderr ?? ""),
      durationMs: performance.now() - start,
      ...(exitCode === 0 ? {} : { error: scrub(`SSH exited with code ${exitCode}`) })
    };
  } catch {
    // execFile errors can include the full command, output and other sensitive context.
    throw new Error("Unable to complete SSH command");
  } finally {
    delete env.VPS_SMOOTH_SSH_SECRET;
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
