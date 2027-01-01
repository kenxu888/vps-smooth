import { runSshCommand, type SshConnectionInput, type SshExecResult, type SshProcessRunner } from "./ssh-auth.js";

export interface RemoteScriptResult extends SshExecResult {
  backupDir?: string;
}

function findBackupDir(output: string) {
  const marker = output.match(/^[ \t]*VPS_SMOOTH_BACKUP_DIR=["']?(\/[\w./:+-]+)["']?[ \t]*$/m);
  const path = marker?.[1] ?? output.match(/\/(?:var\/backups\/vps-smooth|etc\/vps-smooth-backup)\/[\w.+:-]+/)?.[0];
  if (path && !path.split("/").some(part => part === "." || part === "..")) return path;
}

/** For trusted apply/rollback scripts. The firewall guard catches accidental flushes. */
export async function executeRemoteScript(
  conn: SshConnectionInput, script: string,
  { shell = "bash", useSudo = true, timeoutMs, runner }: {
    shell?: "bash" | "sh"; useSudo?: boolean; timeoutMs?: number; runner?: SshProcessRunner;
  } = {}
): Promise<RemoteScriptResult> {
  if (typeof script !== "string" || !script.trim() || /[\r\0]/.test(script)) {
    throw new TypeError("Expected a non-empty script with LF line endings and no NUL bytes");
  }
  if (shell !== "bash" && shell !== "sh") throw new TypeError("Invalid remote shell");
  const commands = script.replace(/\\\n/g, "").replace(/['"\\]/g, "");
  if (/\bip6?tables(?:-legacy|-nft)?\b[^;&|\n]*\s-F/.test(commands) || /--flush\b/.test(commands)) {
    throw new TypeError("Refusing unsafe iptables flush");
  }

  const sudo = conn.user !== "root" && useSudo !== false;
  const command = `${sudo ? "sudo -n " : ""}${shell} -s`;
  const start = performance.now();
  let result;
  try {
    result = await runSshCommand(conn, command, {
      stdin: script, timeoutMs: timeoutMs ?? conn.timeoutMs ?? 120000, runner
    });
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) throw error;
    return {
      ok: false, exitCode: -1, stdout: "", stderr: "", durationMs: performance.now() - start,
      error: "Unable to complete remote script over SSH"
    };
  }
  if (!result.ok && sudo && /sudo[^\n]*(?:password|no tty|需要密码)|password (?:is )?required/i.test(result.stderr)) {
    result.error = "Passwordless sudo or root required. 需要免密 sudo 或使用 root 账户执行远程优调";
  }
  const backupDir = findBackupDir(result.stdout + "\n" + result.stderr);
  return backupDir ? { ...result, backupDir } : result;
}
