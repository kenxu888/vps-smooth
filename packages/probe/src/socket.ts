import { Socket } from "node:net";
import { performance } from "node:perf_hooks";
import type { TcpProbeSample } from "@vps-smooth/core";

type Failure = NonNullable<TcpProbeSample["error"]>;

export function classifySocketError(code?: string): Failure {
  switch (code) {
    case "ETIMEDOUT": return "timeout";
    case "ECONNREFUSED": return "refused";
    case "ENETUNREACH":
    case "EHOSTUNREACH": return "unreachable";
    case "ECONNRESET": return "reset";
    default: return "other";
  }
}

interface Connection<T> {
  socket: Socket;
  tcpConnectMs: number;
  elapsedMs: () => number;
  finish: (result: T) => void;
}

/** One deadline for both connect and optional reads, even if the peer trickles data. */
export function measureConnection<T extends object>(
  address: string, port: number, family: 4 | 6, timeoutMs: number,
  connected: (connection: Connection<T>) => void,
  failed: (reason: Failure, totalMs: number, tcpConnectMs?: number) => T
): Promise<T> {
  return new Promise(resolve => {
    const socket = new Socket();
    let tcpConnectMs: number | undefined;
    let result: T | undefined;
    const elapsedMs = () => performance.now() - start;
    function finish(value: T) {
      if (result) return;
      result = value;
      clearTimeout(timer);
      socket.destroy();
    }
    function fail(reason: Failure) {
      if (!result) finish(failed(reason, elapsedMs(), tcpConnectMs));
    }
    socket.once("error", (err: NodeJS.ErrnoException) => fail(classifySocketError(err.code)));
    // Capture RTT at connect, but release the caller only after the handle closes.
    socket.once("close", () => {
      clearTimeout(timer);
      resolve(result ?? failed("reset", elapsedMs(), tcpConnectMs));
    });
    socket.once("connect", () => {
      tcpConnectMs = elapsedMs();
      connected({ socket, tcpConnectMs, elapsedMs, finish });
    });
    const timer = setTimeout(() => fail("timeout"), timeoutMs);
    const start = performance.now();
    try {
      socket.connect({ host: address, family, port });
    } catch {
      fail("other");
    }
  });
}
