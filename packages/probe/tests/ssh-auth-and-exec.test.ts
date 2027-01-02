import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  REMOTE_INSPECT_SCRIPT, SshCommandError, classifySshStderr, executeRemoteScript, inspectRemoteViaSsh,
  resetKnownHostKey, runSshCommand, validateSshConnection,
  type CommandRunner, type SshConnectionInput, type SshProcessRunner
} from "../src/index.js";

const exec = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async original => ({ ...await original<object>(), execFile: exec, spawn: spawnMock }));

const host = "127.0.0.1";
const script = "printf 'done\\n'\n";
const credential = () => randomUUID() + String.fromCharCode(32, 38, 33, 37, 94, 124, 40, 41, 34, 39, 36, 96, 62);

describe("SSH error classification", () => {
  it("recognizes the Windows OpenSSH changed host warning with CRLF line endings", () => {
    const stderr = [
      "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
      "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @",
      "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
      "IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!",
      "Someone could be eavesdropping on you right now (man-in-the-middle attack)!",
      "It is also possible that a host key has just been changed.",
      "The fingerprint for the ED25519 key sent by the remote host is",
      "[omitted].",
      "Please contact your system administrator.",
      "Add correct host key in C:\\fixtures\\.ssh\\known_hosts to get rid of this message.",
      "Offending ED25519 key in C:\\fixtures\\.ssh\\known_hosts:7",
      "Host key for 192.168.88.252 has changed and you have requested strict checking.",
      "Host key verification failed."
    ].join("\r\n");
    expect(classifySshStderr(stderr, 255)).toBe("host-key-changed");
  });

  it.each([
    ["Remote host identification has changed!", "host-key-changed"],
    ["Host key verification failed.", "host-key-changed"],
    ["Offending ECDSA key in known_hosts:4", "host-key-changed"],
    ["WARNING: UNPROTECTED PRIVATE KEY FILE!", "key-permissions"],
    ["Load key: bad permissions", "key-permissions"],
    ["Permissions 0644 for 'fixture' are too open.", "key-permissions"],
    ["Permission denied (publickey).", "auth-failed"],
    ["Authentication failed.", "auth-failed"],
    ["Too many authentication failures", "auth-failed"],
    ["No more authentication methods to try.", "auth-failed"],
    ["ssh: connect to host router port 22: Connection refused", "connection-refused"],
    ["Operation timed out", "timeout"],
    ["Connection timed out", "timeout"],
    ["Banner exchange TIMED OUT", "timeout"],
    ["No route to host", "host-unreachable"],
    ["Network is unreachable", "host-unreachable"],
    ["Host is down", "host-unreachable"],
    ["Could not resolve hostname router", "host-unreachable"],
    ["Name or service not known", "host-unreachable"],
    ["No address associated with hostname", "host-unreachable"],
    ["Unable to negotiate with 192.168.1.1 port 22: no matching host key type found. Their offer: ssh-rsa", "legacy-algorithm"],
    ["no matching key exchange method found. Their offer: diffie-hellman-group14-sha1", "legacy-algorithm"],
    ["Connection closed by remote host", "unknown"],
    ["", "unknown"]
  ])("classifies %s as %s", (stderr, code) => {
    expect(classifySshStderr(stderr, 255)).toBe(code);
  });

  it("prioritizes specific causes independently of their position in stderr", () => {
    const lines = [
      "No route to host", "Timed out", "Connection refused", "Permission denied",
      "bad permissions", "Host key verification failed"
    ];
    for (const code of ["host-key-changed", "key-permissions", "auth-failed", "connection-refused", "timeout"]) {
      expect(classifySshStderr(lines.join("\n"))).toBe(code);
      lines.pop();
    }
  });
});

describe("OpenSSH execution", () => {
  it("keeps agent authentication noninteractive and normalizes the destination", async () => {
    const runner = vi.fn<SshProcessRunner>(async () => ({ stdout: "ok" }));
    const result = await runSshCommand({ host: "[::1]" }, "uname -r", { runner });
    expect(result).toMatchObject({ ok: true, exitCode: 0, stdout: "ok", stderr: "" });
    expect(result).not.toHaveProperty("errorCode");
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

  it("returns a code for failed SSH commands without putting credentials or diagnostics in the error", async () => {
    const password = credential();
    const runner: SshProcessRunner = async () => ({
      exitCode: 255, stdout: password, stderr: "Permission denied: " + password
    });
    const result = await runSshCommand({ host, authMode: "password", password }, "true", { runner });
    expect(JSON.stringify(result).includes(password)).toBe(false);
    expect(result).toMatchObject({
      ok: false, exitCode: 255, errorCode: "auth-failed", error: "SSH exited with code 255",
      stdout: "[REDACTED]", stderr: "Permission denied: [REDACTED]"
    });
  });

  it("does not infer a cause from an exit code alone", async () => {
    const runner: SshProcessRunner = async () => ({ code: 255, stdout: "" });
    await expect(runSshCommand({ host }, "true", { runner })).resolves.toMatchObject({
      ok: false, errorCode: "unknown", stderr: ""
    });
    expect(new SshCommandError("SSH inspection failed").code).toBe("unknown");
  });

  it("preserves only the safe failure code and message through legacy remote inspection", async () => {
    const runCommand: CommandRunner = async () => ({
      code: 255, stdout: "ARCH=partial", stderr: "ssh: connect to host router port 22: Connection refused"
    });
    const inspection = inspectRemoteViaSsh({ host, runCommand });
    await expect(inspection).rejects.toBeInstanceOf(SshCommandError);
    await expect(inspection).rejects.toMatchObject({ message: "SSH inspection failed", code: "connection-refused" });
    await expect(inspection).rejects.not.toHaveProperty("stderr");
  });

  it("reports a missing SSH executable without forwarding the runner exception", async () => {
    const runner: SshProcessRunner = async () => {
      throw Object.assign(new Error("private diagnostic"), { code: "ENOENT" });
    };
    const command = runSshCommand({ host }, "true", { runner });
    await expect(command).rejects.toBeInstanceOf(SshCommandError);
    await expect(command).rejects.toMatchObject({
      name: "SshCommandError", message: "SSH client not found", code: "ssh-not-found"
    });
    await expect(command).rejects.not.toHaveProperty("cause");
    await expect(inspectRemoteViaSsh({ host, runner })).rejects.toMatchObject({
      message: "SSH client not found", code: "ssh-not-found"
    });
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

  it("closes the real adapter's stdin, detaches password sessions, handles timeouts, and preserves sudo diagnostics", async () => {
    let body = "";
    spawnMock.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn()
      });
      child.stdin.on("data", chunk => { body += chunk; });
      child.stdin.on("finish", () => {
        child.stdin.emit("error", new Error("EPIPE"));
        child.stderr.end("sudo: a password is required");
        child.stdout.end();
        child.emit("close", 1);
      });
      return child;
    });
    const result = await executeRemoteScript({ host, user: "operator" }, script, { timeoutMs: 60000 });
    expect(body).toBe(script);
    expect(spawnMock).toHaveBeenCalledWith("ssh", expect.arrayContaining(["sudo -n bash -s"]),
      expect.objectContaining({ shell: false, windowsHide: true, detached: false }));
    expect(result.error).toContain("需要免密 sudo 或使用 root 账户执行远程优调");

    // Password mode detaches from any controlling console so OpenSSH 8.1 invokes SSH_ASKPASS,
    // and process timeout classifies cleanly as "timeout" instead of "unknown".
    spawnMock.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        kill: vi.fn(() => { child.emit("close", null); })
      });
      return child;
    });
    const timed = await runSshCommand({ host, authMode: "password", password: randomUUID() }, "true", { timeoutMs: 200 });
    expect(spawnMock).toHaveBeenLastCalledWith("ssh", expect.any(Array),
      expect.objectContaining({ shell: false, windowsHide: true, detached: true }));
    expect(timed).toMatchObject({ ok: false, exitCode: 124, errorCode: "timeout" });
  });

  it("retries once with +ssh-rsa when a legacy router only offers ssh-rsa host keys", async () => {
    const runner = vi.fn<SshProcessRunner>()
      .mockResolvedValueOnce({
        code: 255, stdout: "",
        stderr: "Unable to negotiate with 192.168.1.1 port 22: no matching host key type found. Their offer: ssh-rsa"
      })
      .mockResolvedValueOnce({ code: 0, stdout: "OK\n", stderr: "" });
    const result = await runSshCommand({ host, user: "root" }, "echo OK", { runner });
    expect(result.ok).toBe(true);
    expect(runner).toHaveBeenCalledTimes(2);
    expect(runner.mock.calls[1]![1]).toContain("HostKeyAlgorithms=+ssh-rsa");
    expect(runner.mock.calls[1]![1]).toContain("StrictHostKeyChecking=accept-new");
  });

  it.skipIf(process.platform !== "win32")("falls back to node.exe PE preload when Windows OpenSSH rejects .cmd with error:193", async () => {
    const password = randomUUID();
    let secondAskpass = "";
    let secondNodeOptions = "";
    const runner = vi.fn<SshProcessRunner>(async (_file, _args, { env }) => {
      if (runner.mock.calls.length === 1) {
        return { code: 255, stdout: "", stderr: "CreateProcessW failed error:193\r\nssh_askpass: posix_spawnp: Unknown error" };
      }
      secondAskpass = env.SSH_ASKPASS ?? "";
      secondNodeOptions = env.NODE_OPTIONS ?? "";
      return { code: 0, stdout: "OK\n", stderr: "" };
    });
    const result = await runSshCommand({ host, authMode: "password", password }, "echo OK", { runner });
    expect(result.ok).toBe(true);
    expect(runner).toHaveBeenCalledTimes(2);
    expect(secondAskpass).toBe(process.execPath);
    expect(secondNodeOptions).toMatch(/^--require="[^"]+askpass\.cjs"$/);
    expect(runner.mock.calls[1]![2].env.NODE_OPTIONS).toBeUndefined();
  });
});

describe("resetKnownHostKey", () => {
  it.each([
    ["Router.Example", undefined, "router.example"],
    ["192.168.88.252", 22, "192.168.88.252"],
    ["192.168.88.252", 2222, "[192.168.88.252]:2222"],
    ["[2001:DB8::1]", 22, "2001:db8::1"],
    ["2001:db8::1", 2222, "[2001:db8::1]:2222"],
    ["[::1]", 2222, "[::1]:2222"]
  ] as const)("removes exactly the entry for %s on port %s", async (host, port, target) => {
    const runner = vi.fn<CommandRunner>(async () => ({ code: 0, stdout: "updated" }));
    await expect(resetKnownHostKey({ host, port, runner })).resolves.toEqual({ ok: true, target });
    expect(runner).toHaveBeenCalledExactlyOnceWith("ssh-keygen", ["-R", target], {
      shell: false, windowsHide: true, timeout: 5000
    });
  });

  it.each([
    "Host 127.0.0.1 not found in known_hosts",
    "Cannot stat known_hosts: No such file or directory"
  ])("treats an absent entry or file as success (%s)", async stderr => {
    const runner: CommandRunner = async () => ({ code: 1, stdout: "", stderr });
    await expect(resetKnownHostKey({ host, runner })).resolves.toEqual({ ok: true, target: host });
  });

  it("uses the hidden execFile adapter by default", async () => {
    exec.mockImplementationOnce((_file, _args, _options, callback) => callback(null, "", ""));
    await expect(resetKnownHostKey({ host })).resolves.toEqual({ ok: true, target: host });
    expect(exec).toHaveBeenCalledWith("ssh-keygen", ["-R", host],
      expect.objectContaining({ shell: false, windowsHide: true, timeout: 5000 }), expect.any(Function));
  });

  it("rejects invalid hosts and ports before invoking ssh-keygen", async () => {
    const runner = vi.fn<CommandRunner>();
    for (const host of ["-f", "host;rm", "", "host\n", "host:2222", "[::1]:22", "*.example"]) {
      await expect(resetKnownHostKey({ host, runner })).rejects.toThrow(TypeError);
    }
    for (const port of [0, 1.5, 65536, NaN]) {
      await expect(resetKnownHostKey({ host, port, runner })).rejects.toThrow(RangeError);
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it.each([{ code: 1 }, { exitCode: 1 }])("discards diagnostics for a failed reset (%j)", async status => {
    const runner = async () => ({ ...status, stdout: "", stderr: "known_hosts: Permission denied" });
    await expect(resetKnownHostKey({ host, runner })).rejects.toThrow(/^Unable to update known_hosts$/);
  });

  it("distinguishes a missing executable from an absent file", async () => {
    const runner: CommandRunner = async () => {
      throw Object.assign(new Error("No such file or directory"), { code: "ENOENT" });
    };
    await expect(resetKnownHostKey({ host, runner })).rejects.toThrow(/^Unable to update known_hosts$/);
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
