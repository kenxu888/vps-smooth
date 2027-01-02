import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { classifyPmtuRisk, inspectRemoteViaSsh, probePmtu, type CommandRunner } from "../src/index.js";

vi.mock("node:child_process", () => ({
  execFile: vi.fn((
    file: string, _args: string[], _options: object,
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ) => {
    if (file === "ssh") callback(null, "ARCH=aarch64\n", "");
    else callback(Object.assign(new Error(), { code: 1 }), "", "");
  }),
  spawn: vi.fn(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn()
    });
    queueMicrotask(() => {
      child.stdout.end("ARCH=aarch64\n");
      child.stderr.end();
      child.emit("close", 0);
    });
    return child;
  })
}));

const local = "127.0.0.1";

function pathWithMtu(mtu: number, overhead = 28) {
  const sizes: number[] = [];
  const runCommand = vi.fn<CommandRunner>(async (_file, args) => {
    const flag = args.includes("-l") ? "-l" : "-s";
    const size = Number(args[args.indexOf(flag) + 1]);
    sizes.push(size);
    return { stdout: "", code: size + overhead <= mtu ? 0 : 1 };
  });
  return { runCommand, sizes };
}

describe("DF ping", () => {
  it("passes the deadline and shell isolation through the default adapters", async () => {
    expect(vi.isMockFunction(execFile)).toBe(true);
    expect(vi.isMockFunction(spawn)).toBe(true);
    expect((await probePmtu(local, 4, { platform: "linux" })).status).toBe("icmp-blocked");
    expect(await inspectRemoteViaSsh({ host: local })).toEqual({ arch: "aarch64" });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile).toHaveBeenNthCalledWith(1, "ping", expect.any(Array),
      expect.objectContaining({ shell: false, timeout: 1000, windowsHide: true }), expect.any(Function));
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenNthCalledWith(1, "ssh", expect.arrayContaining(["--", local, "22"]),
      expect.objectContaining({ shell: false, windowsHide: true, detached: false }));
  });

  it.each([
    ["win32", ["-n", "1", "-f", "-l", "56", "-w", "1250", local]],
    ["linux", ["-c", "1", "-M", "do", "-s", "56", "-W", "2", local]],
    ["darwin", ["-c", "1", "-D", "-s", "56", "-t", "2", local]]
  ] as const)("uses the %s ping dialect without a shell", async (platform, expected) => {
    const { runCommand } = pathWithMtu(1492);
    const result = await probePmtu(local, 4, { platform, timeoutMs: 1250, runCommand });
    expect(runCommand).toHaveBeenNthCalledWith(1, "ping", expected, { timeout: 1250, shell: false });
    expect(result.mtu).toBe(1492);
    for (const [file, args, options] of runCommand.mock.calls) {
      expect(file).toBe("ping");
      expect(args.at(-1)).toBe(local);
      expect(options.shell).toBe(false);
    }
  });

  it.each([
    [1500, "none"], [1492, "pppoe"], [1460, "pppoe"], [1459, "tunnel"],
    [1420, "tunnel"], [1400, "tunnel"], [1399, "severe"], [1360, "severe"], [1280, "severe"]
  ] as const)("converges exactly at MTU %i", async (mtu, risk) => {
    const { runCommand, sizes } = pathWithMtu(mtu);
    expect(await probePmtu(local, 4, { platform: "linux", runCommand })).toEqual({
      status: "measured", mtu, mss: mtu - 40, bottleneckRisk: risk
    });
    expect(classifyPmtuRisk(mtu)).toBe(risk);
    expect(sizes[0]).toBe(56);
    expect(sizes.slice(1).every(size => size >= 1252 && size <= 1472)).toBe(true);
    expect(sizes).toContain(mtu - 28);
    expect(sizes.length).toBeLessThanOrEqual(9);
  });

  it.each(["linux", "darwin"] as const)("accounts for IPv6 headers on %s", async platform => {
    const { runCommand, sizes } = pathWithMtu(1500, 48);
    const result = await probePmtu("[::1]", 6, { platform, runCommand });
    expect(result).toEqual({ status: "measured", mtu: 1500, mss: 1440, bottleneckRisk: "none" });
    expect(Math.max(...sizes)).toBe(1452);
    const [file, args] = runCommand.mock.calls[0]!;
    expect(file).toBe(platform === "darwin" ? "ping6" : "ping");
    expect(args.at(-1)).toBe("::1");
    if (platform === "linux") expect(args).toContain("-6");
  });

  it("stops after a failed, timed out or unreachable baseline", async () => {
    for (const runner of [
      async () => ({ code: 1, stdout: "" }),
      async () => { throw new Error("timeout"); },
      async () => ({ code: 0, stdout: "Destination host unreachable." })
    ]) {
      const runCommand = vi.fn(runner);
      expect(await probePmtu(local, 4, { platform: "win32", runCommand })).toEqual({
        status: "icmp-blocked", bottleneckRisk: "none",
        detail: "ICMP echo appears blocked by firewall/security list"
      });
      expect(runCommand).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps missing ping and out-of-range paths distinct from measured results", async () => {
    const missing = await probePmtu(local, 4, {
      platform: "darwin", runCommand: async () => { throw Object.assign(new Error(), { code: "ENOENT" }); }
    });
    const small = await probePmtu(local, 4, { platform: "linux", runCommand: pathWithMtu(1279).runCommand });
    for (const result of [missing, small]) {
      expect(result.status).toBe("error");
      expect(result.mtu).toBeUndefined();
    }
  });

  it("does not launch a command for unsupported DF options or invalid inputs", async () => {
    const { runCommand } = pathWithMtu(1500);
    expect((await probePmtu("::1", 6, { platform: "win32", runCommand })).status).toBe("skipped");
    expect((await probePmtu(local, 4, { platform: "freebsd", runCommand })).status).toBe("skipped");
    await expect(probePmtu("-n", 4, { runCommand })).rejects.toThrow();
    await expect(probePmtu("::1", 4, { runCommand })).rejects.toThrow();
    await expect(probePmtu(local, 4, { timeoutMs: 50, runCommand })).rejects.toThrow();
    expect(runCommand).not.toHaveBeenCalled();
  });
});
