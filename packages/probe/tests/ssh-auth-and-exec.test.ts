import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  REMOTE_INSPECT_SCRIPT, executeRemoteScript, inspectRemoteViaSsh, runSshCommand, validateSshConnection,
  type SshConnectionInput, type SshProcessRunner
} from "../src/index.js";

const exec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async original => ({ ...await original<object>(), execFile: exec }));

const host = "127.0.0.1";
const script = "printf 'done\\n'\n";
const credential = () => randomUUID() + String.fromCharCode(32, 38, 33, 37, 94, 124, 40, 41, 34, 39, 36, 96, 62);

describe("OpenSSH execution", () => {
  it("keeps agent authentication noninteractive and normalizes the destination", async () => {
    const runner = vi.fn<SshProcessRunner>(async () => ({ stdout: "ok" }));
    const result = await runSshCommand({ host: "[::1]" }, "uname -r", { runner });
    expect(result).toMatchObject({ ok: true, exitCode: 0, stdout: "ok", stderr: "" });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(runner).toHaveBeenCalledExactlyOnceWith("ssh", [
      "-o", "ConnectTimeout=10", "-o", "StrictHostKeyChecking=accept-new", "-p", "22",
      "-o", "BatchMode=yes", "--", "::1", "uname -r"
    ], { shell: false, timeout: 10000, env: {}, stdin: undefined });
  });

  it("passes a private key path with spaces as a single argument, including during inspection", async () => {
    const keyPath = "fixtures/test keys/node (1)";
    const conn = {
      host, port: 2222, user: "9-Node", authMode: "key", keyPath, strictHostKeyChecking: "yes", timeoutMs: 2300
    } as const;
    const runner = vi.fn<SshProcessRunner>(async () => ({ stdout: "ARCH=aarch64" }));
    expect(await inspectRemoteViaSsh({ ...conn, runner })).toEqual({ arch: "aarch64" });
    expect(runner).toHaveBeenCalledExactlyOnceWith("ssh", [
      "-o", "ConnectTimeout=3", "-o", "StrictHostKeyChecking=yes", "-p", "2222",
      "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-i", keyPath,
      "--", "9-Node@127.0.0.1", REMOTE_INSPECT_SCRIPT
    ], expect.objectContaining({ shell: false, timeout: 2300, env: {} }));
  });

  it("rejects malformed fields before creating helpers or launching commands", async () => {
    const runner = vi.fn<SshProcessRunner>();
    expect(validateSshConnection({ host, user: "a".repeat(64) }).port).toBe(22);
    for (const overrides of [
      { host: "-F" }, { port: 0 }, { user: "-n" }, { user: "a".repeat(65) }, { user: "a@b" },
      { authMode: "key" }, { authMode: "key", keyPath: "   " }, { authMode: "key", keyPath: "a\0b" },
      { authMode: "key", keyPath: "a\nb" }, { authMode: "key", keyPath: "a\rb" },
      { authMode: "password" }, { authMode: "password", password: "\n" }, { authMode: "other" },
      { strictHostKeyChecking: "anything" }, { timeoutMs: 0 }
    ]) {
      await expect(runSshCommand({ host, ...overrides } as SshConnectionInput, "true", { runner })).rejects.toThrow();
    }
    await expect(runSshCommand({ host }, "\0", { runner })).rejects.toThrow();
    await expect(runSshCommand({ host }, "true", { timeoutMs: 0, runner })).rejects.toThrow();
    expect(runner).not.toHaveBeenCalled();
  });

  it("uses a private, executable, environment-only askpass helper and scrubs both streams", async () => {
    const password = credential();
    const parent = process.env.VPS_SMOOTH_SSH_SECRET;
    let helper = "";
    let overrides: NodeJS.ProcessEnv = {};
    const runner: SshProcessRunner = async (file, args, { env, stdin, shell }) => {
      overrides = env;
      helper = env.SSH_ASKPASS!;
      expect(file).toBe("ssh");
      expect(shell).toBe(false);
      expect(args.join(" ").includes(password)).toBe(false);
      expect(args).toEqual([
        "-o", "ConnectTimeout=10", "-o", "StrictHostKeyChecking=accept-new", "-p", "22",
        "-o", "BatchMode=no", "-o", "NumberOfPasswordPrompts=1",
        "-o", "PreferredAuthentications=password,keyboard-interactive", "--", host, "sh -s"
      ]);
      expect(stdin).toBe(script);
      expect(env.SSH_ASKPASS_REQUIRE).toBe("force");
      expect(env.DISPLAY).toBe("vps-smooth:0");
      expect(env.VPS_SMOOTH_SSH_SECRET === password).toBe(true);
      expect(process.env.VPS_SMOOTH_SSH_SECRET === parent).toBe(true);
      const source = await readFile(helper, "utf8");
      expect(source.includes(password)).toBe(false);
      expect(source.includes("VPS_SMOOTH_SSH_SECRET")).toBe(true);
      const win = process.platform === "win32";
      expect(extname(helper)).toBe(win ? ".cmd" : ".sh");
      if (!win) expect((await stat(helper)).mode & 0o777).toBe(0o700);
      const output = execFileSync(win ? "cmd.exe" : helper, win ? ["/d", "/q", "/c", basename(helper)] : [], {
        cwd: dirname(helper), env, shell: false, windowsHide: true, encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      });
      expect(output.replace(/\r?\n$/, "") === password).toBe(true);
      return { code: 255, stdout: password + password, stderr: "failure " + password };
    };
    const result = await runSshCommand({ host, authMode: "password", password }, "sh -s", { stdin: script, runner });
    expect(JSON.stringify(result).includes(password)).toBe(false);
    expect(result).toMatchObject({ ok: false, exitCode: 255, stdout: "[REDACTED][REDACTED]", stderr: "failure [REDACTED]" });
    expect(overrides.VPS_SMOOTH_SSH_SECRET === undefined).toBe(true);
    await expect(stat(helper)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(dirname(helper))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("cleans up distinct helpers after concurrent success and exceptions without propagating diagnostics", async () => {
    const paths = new Set<string>();
    await Promise.all([true, false].map(async fail => {
      const password = credential();
      const conn = { host, authMode: "password", password } as const;
      const runner: SshProcessRunner = async (_file, _args, { env }) => {
        paths.add(env.SSH_ASKPASS!);
        if (env.VPS_SMOOTH_SSH_SECRET !== password) throw new Error("wrong environment");
        if (fail) throw new Error(password);
        return { stdout: "ARCH=x86_64" };
      };
      const inspection = inspectRemoteViaSsh({ ...conn, runner });
      if (fail) await expect(inspection).rejects.toThrow(/^Unable to complete SSH inspection$/);
      else expect(await inspection).toEqual({ arch: "x86_64" });
    }));
    expect(paths.size).toBe(2);
    for (const path of paths) await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("discards sensitive runner exceptions and reports a failed script without an exit status", async () => {
    const password = credential();
    const conn = { host, authMode: "password", password } as const;
    const runner: SshProcessRunner = async () => { throw new Error(password); };
    await expect(runSshCommand(conn, "true", { runner })).rejects.toThrow(/^Unable to complete SSH command$/);
    const result = await executeRemoteScript(conn, script, { runner });
    expect(JSON.stringify(result).includes(password)).toBe(false);
    expect(result).toMatchObject({ ok: false, exitCode: -1, stdout: "", stderr: "" });
  });

  it("closes the real adapter's stdin and preserves sudo diagnostics after a broken pipe", async () => {
    let body = "";
    exec.mockImplementationOnce((file, args, options, callback) => {
      const stdin = new PassThrough();
      stdin.on("data", chunk => { body += chunk; });
      stdin.on("finish", () => {
        stdin.emit("error", new Error("EPIPE"));
        callback({ code: 1 }, "", "sudo: a password is required");
      });
      return { stdin };
    });
    const result = await executeRemoteScript({ host, user: "operator" }, script, { timeoutMs: 60000 });
    expect(body).toBe(script);
    expect(exec).toHaveBeenCalledWith("ssh", expect.arrayContaining(["sudo -n bash -s"]),
      expect.objectContaining({ shell: false, windowsHide: true, timeout: 60000 }), expect.any(Function));
    expect(result.error).toContain("需要免密 sudo 或使用 root 账户执行远程优调");
  });
});

describe("remote apply and rollback", () => {
  it.each([
    ["root", "sh", true, "sh -s"],
    ["root", "bash", true, "bash -s"],
    ["operator", "bash", true, "sudo -n bash -s"],
    ["operator", "sh", true, "sudo -n sh -s"],
    ["operator", "sh", false, "sh -s"]
  ] as const)("streams LF input as %s using %s (sudo=%s)", async (user, shell, useSudo, command) => {
    const runner = vi.fn<SshProcessRunner>(async () => ({ stdout: "VPS_SMOOTH_BACKUP_DIR=/srv/backups/today\n" }));
    const result = await executeRemoteScript({ host, user }, script, { shell, useSudo, runner, timeoutMs: 45000 });
    expect(runner.mock.calls[0]![1].slice(-3)).toEqual(["--", user + "@" + host, command]);
    expect(runner.mock.calls[0]![2]).toMatchObject({ stdin: script, timeout: 45000, shell: false });
    expect(result).toMatchObject({ ok: true, exitCode: 0, backupDir: "/srv/backups/today" });
  });

  it.each(["/var/backups/vps-smooth/20270101-010101", "/etc/vps-smooth-backup/previous"])(
    "recognizes backup paths in diagnostics at %s", async backupDir => {
      const result = await executeRemoteScript({ host }, script, {
        runner: async () => ({ exitCode: 2, stdout: "", stderr: "Backup directory " + backupDir + "\n" })
      });
      expect(result).toMatchObject({ ok: false, exitCode: 2, backupDir });
    }
  );

  it("never resends the SSH credential to sudo and returns bilingual guidance", async () => {
    const password = credential();
    let attempts = 0;
    const result = await executeRemoteScript({ host, user: "operator", authMode: "password", password }, script, {
      runner: async (_file, args, { stdin }) => {
        attempts++;
        expect(args.at(-1)).toBe("sudo -n bash -s");
        expect(stdin === script).toBe(true);
        return { code: 1, stderr: "sudo: a password is required\n" + password, stdout: "" };
      }
    });
    expect(attempts).toBe(1);
    expect(JSON.stringify(result).includes(password)).toBe(false);
    expect(result.error).toMatch(/passwordless sudo.*需要免密 sudo 或使用 root 账户执行远程优调/i);
  });

  it("blocks empty, CR, NUL, unsafe shell and firewall flush inputs before invoking SSH", async () => {
    const runner = vi.fn<SshProcessRunner>();
    for (const unsafe of [
      " ", "true\r\n", "true\0", "iptables -F", "/sbin/iptables -t nat --flush INPUT",
      "sudo ip6tables -w -F", "iptables-legacy -t filter '-F'", "iptables \\\n --flush"
    ]) await expect(executeRemoteScript({ host }, unsafe, { runner })).rejects.toThrow();
    await expect(executeRemoteScript({ host }, script, { runner, shell: "bad;" as "sh" })).rejects.toThrow();
    expect(runner).not.toHaveBeenCalled();
  });
});
