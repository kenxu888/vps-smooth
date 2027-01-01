import type { Locale } from "@vps-smooth/core";
import { runCommand, type CommandRunner } from "./command.js";

export interface PickKeyFileOptions {
  title?: string;
  locale?: Locale;
  platform?: NodeJS.Platform;
  homeDir?: string;
  runner?: CommandRunner;
}

export interface PickKeyFileResult {
  canceled: boolean;
  path?: string;
}

export function normalizeLocalKeyPath(raw: string): string {
  const path = raw.trim();
  if (path.length >= 2 && (path[0] === '"' || path[0] === "'") && path.at(-1) === path[0]) {
    return path.slice(1, -1).trim();
  }
  return path;
}

function windowsDialog(title: string, homeDir?: string) {
  // PowerShell also treats typographic single quotes as string delimiters.
  const home = homeDir ? `'${homeDir.replace(/['\u2018-\u201b]/g, "$&$&")}'` : "$HOME";
  return [
    "Add-Type -AssemblyName System.Windows.Forms",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "$dialog = New-Object System.Windows.Forms.OpenFileDialog",
    `$dialog.Title = '${title}'`,
    "$dialog.Filter = 'SSH key files (*.key;*.pem;*.ppk;id_*)|*.key;*.pem;*.ppk;id_*|All Files (*.*)|*.*'",
    `$baseDir = ${home}`,
    "$sshDir = Join-Path $baseDir '.ssh'",
    "$dialog.InitialDirectory = if (Test-Path -LiteralPath $sshDir -PathType Container) { $sshDir } " +
      "else { Join-Path $baseDir 'Downloads' }",
    "try { if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) " +
      "{ [Console]::WriteLine($dialog.FileName) } } finally { $dialog.Dispose() }"
  ].join("; ");
}

/** Only request a filename from the desktop. The selected file is never opened here. */
export async function pickLocalKeyFile({
  platform = process.platform, locale, title, homeDir, runner = runCommand
}: PickKeyFileOptions = {}): Promise<PickKeyFileResult> {
  const prompt = title?.replace(/[^\p{L}\p{M}\p{N} _.,:()/-]+/gu, " ").trim() ||
    (locale === "zh" ? "选择 SSH 私钥文件" : "Select SSH private key file");
  const options = { shell: false, timeout: 120000 } as const;
  if (homeDir && /[\0\r\n]/.test(homeDir)) return { canceled: true };

  let result;
  try {
    if (platform === "win32") {
      result = await runner("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-STA", "-Command", windowsDialog(prompt, homeDir)
      ], options);
    } else if (platform === "darwin") {
      result = await runner("osascript", ["-e", `POSIX path of (choose file with prompt "${prompt}")`], options);
    } else if (platform === "linux") {
      // Exit 1 means the user dismissed Zenity. Never open another picker on cancel.
      try {
        result = await runner("zenity", ["--file-selection", `--title=${prompt}`], options);
      } catch (error) {
        if ((error as { code?: number })?.code === 1) return { canceled: true };
      }
      if (!result || (result.code && result.code !== 1)) {
        result = await runner("kdialog", ["--getopenfilename", homeDir ?? "", "*", "--title", prompt], options);
      }
    }
  } catch {
    // Discard native error messages, which may contain local paths.
    return { canceled: true };
  }

  if (!result || result.code) return { canceled: true };
  const line = result.stdout.replace(/\r?\n$/, "");
  if (/[\0\r\n]/.test(line)) return { canceled: true };
  const path = normalizeLocalKeyPath(line);
  return path ? { canceled: false, path } : { canceled: true };
}
