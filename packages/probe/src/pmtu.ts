import type { PmtuProbe } from "@vps-smooth/core";
import { runCommand as defaultRunner, type CommandRunner } from "./command.js";
import { validateAddress, validateTimeoutMs } from "./validate.js";

export interface PmtuProbeOptions {
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  runCommand?: CommandRunner;
}

export function classifyPmtuRisk(mtu: number): PmtuProbe["bottleneckRisk"] {
  if (mtu >= 1500) return "none";
  if (mtu >= 1460) return "pppoe";
  if (mtu >= 1400) return "tunnel";
  return "severe";
}

export async function probePmtu(
  address: string, family: 4 | 6,
  { platform = process.platform, timeoutMs = 1000, runCommand = defaultRunner }: PmtuProbeOptions = {}
): Promise<PmtuProbe> {
  const ip = validateAddress(address, family);
  validateTimeoutMs(timeoutMs);
  if ((platform !== "linux" && platform !== "win32" && platform !== "darwin") ||
      (platform === "win32" && family === 6)) {
    return { status: "skipped", bottleneckRisk: "none", detail: "DF ping unavailable on this platform for this family" };
  }

  const seconds = String(Math.ceil(timeoutMs / 1000));
  const file = platform === "darwin" && family === 6 ? "ping6" : "ping";
  async function echo(payload: number): Promise<boolean> {
    const size = String(payload);
    const args = platform === "win32" ? ["-n", "1", "-f", "-l", size, "-w", String(timeoutMs), ip]
      : platform === "darwin" ? ["-c", "1", "-D", "-s", size, "-t", seconds, ip]
      : [...(family === 6 ? ["-6"] : []), "-c", "1", "-M", "do", "-s", size, "-W", seconds, ip];
    try {
      const result = await runCommand(file, args, { timeout: timeoutMs, shell: false });
      // Windows can report success for an ICMP error from an intermediate router.
      return !result.code && !/unreachable|timed out|needs to be fragmented|packet too big|100% loss/i
        .test(result.stdout + "\n" + (result.stderr ?? ""));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT" || code === "EACCES" || code === "EPERM") throw error;
      return false;
    }
  }

  try {
    if (!await echo(56)) {
      return {
        status: "icmp-blocked", bottleneckRisk: "none",
        detail: "ICMP echo appears blocked by firewall/security list"
      };
    }

    const overhead = family === 6 ? 48 : 28;
    // One below the search range is a sentinel for no successful full-size probe.
    let low = 1280 - overhead - 1;
    let high = 1500 - overhead;
    while (low < high) {
      const payload = Math.ceil((low + high) / 2);
      if (await echo(payload)) low = payload;
      else high = payload - 1;
    }
    const mtu = low + overhead;
    if (mtu < 1280) {
      return { status: "error", bottleneckRisk: "none", detail: "No successful DF ping at MTU 1280 or above" };
    }
    return {
      status: "measured", mtu, mss: mtu - (family === 6 ? 60 : 40),
      bottleneckRisk: classifyPmtuRisk(mtu)
    };
  } catch {
    return { status: "error", bottleneckRisk: "none", detail: "Unable to run ping" };
  }
}
