import { execFile } from "node:child_process";

export interface CommandResult {
  stdout: string;
  stderr?: string;
  /** A resolved result without an exit code indicates success. */
  code?: number;
}

export type CommandRunner = (
  file: string, args: string[], options: { timeout: number; shell: false }
) => Promise<CommandResult>;

export const runCommand: CommandRunner = (file, args, { timeout }) =>
  new Promise((resolve, reject) => {
    execFile(file, args, {
      shell: false, windowsHide: true, timeout, encoding: "utf8", maxBuffer: 64 * 1024
    }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") return reject(error);
      resolve({ stdout, stderr, code: error ? Number(error.code) : 0 });
    });
  });
