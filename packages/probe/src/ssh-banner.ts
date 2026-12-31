import type { SshBannerProbe } from "@vps-smooth/core";
import { measureConnection } from "./socket.js";
import { validateAddress, validatePort, validateTimeoutMs } from "./validate.js";

export interface SshBannerOptions {
  timeoutMs?: number;
}

export async function probeSshBanner(
  address: string, port: number, family: 4 | 6, { timeoutMs = 3000 }: SshBannerOptions = {}
): Promise<SshBannerProbe> {
  const ip = validateAddress(address, family);
  validatePort(port);
  validateTimeoutMs(timeoutMs);
  return measureConnection<SshBannerProbe>(
    ip, port, family, timeoutMs,
    ({ socket, tcpConnectMs, elapsedMs, finish }) => {
      const buffer = Buffer.alloc(1024);
      let used = 0;
      const rejectLine = (error: string) =>
        finish({ reachable: false, tcpConnectMs, totalMs: elapsedMs(), error });

      socket.once("end", () => rejectLine("incomplete SSH banner"));
      socket.on("data", (chunk: Buffer) => {
        const part = chunk.subarray(0, buffer.length - used);
        const newline = part.indexOf(10);
        used += part.copy(buffer, used, 0, newline < 0 ? part.length : newline);
        if (newline < 0) {
          if (used === buffer.length) rejectLine("SSH banner exceeds 1024 bytes");
          return;
        }
        const bannerMs = elapsedMs();
        const banner = buffer.toString("latin1", 0, used).replace(/\r$/, "");
        const match = banner.match(/^SSH-(2\.0|1\.99)-([!-~][ -~]*)$/);
        if (!match) return rejectLine("invalid SSH banner");
        finish({
          reachable: true, banner, tcpConnectMs, bannerMs, totalMs: bannerMs,
          protocolVersion: match[1], software: match[2]
        });
      });
    },
    (error, totalMs, tcpConnectMs) => ({ reachable: false, tcpConnectMs, totalMs, error })
  );
}
