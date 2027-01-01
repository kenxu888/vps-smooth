import { describe, expect, it } from "vitest";
import { probeSshBanner, probeTcpStack } from "../src/index.js";
import { classifySocketError } from "../src/socket.js";
import { closedPort, listen, waitForCount } from "./loopback.js";

const local = "127.0.0.1";

describe("TCP connect sampling", () => {
  it("times sequential samples, spaces them and computes jitter in arrival order", async () => {
    let connections = 0;
    const server = await listen(() => { connections++; });
    try {
      const started = performance.now();
      const stats = await probeTcpStack(local, server.port, 4, { count: 4, intervalMs: 20 });
      expect(performance.now() - started).toBeGreaterThanOrEqual(45);
      expect(stats).toMatchObject({ family: 4, address: local, sent: 4, received: 4, lossRate: 0 });
      expect(stats.samples.map(sample => sample.seq)).toEqual([1, 2, 3, 4]);
      const times = stats.samples.map(sample => sample.rttMs!);
      expect(times.every(time => Number.isFinite(time) && time >= 0)).toBe(true);
      const deltas = times.slice(1).map((time, i) => Math.abs(time - times[i]!));
      expect(stats.jitterMs).toBeCloseTo(deltas.reduce((a, b) => a + b) / 3, 9);
      expect(stats.minMs).toBe(Math.min(...times));
      expect(stats.p95Ms).toBe(Math.max(...times));
      await waitForCount(() => connections, 4);
    } finally {
      await server.close();
    }
    expect(connections).toBe(4);
  });

  it("reports a refused port without fabricating a latency", async () => {
    const port = await closedPort();
    const [stats, banner] = await Promise.all([
      probeTcpStack(local, port, 4, { count: 1 }), probeSshBanner(local, port, 4)
    ]);
    expect(stats).toMatchObject({
      received: 0, lossRate: 1, samples: [{ seq: 1, ok: false, error: "refused" }]
    });
    expect(stats.p50Ms).toBeUndefined();
    expect(banner).toMatchObject({ reachable: false, error: "refused" });
  });

  it.each([
    ["ETIMEDOUT", "timeout"], ["ECONNREFUSED", "refused"], ["ENETUNREACH", "unreachable"],
    ["EHOSTUNREACH", "unreachable"], ["ECONNRESET", "reset"], ["EIO", "other"]
  ])("classifies %s", (code, expected) => expect(classifySocketError(code)).toBe(expected));

  it("rejects invalid options and mismatched families before opening a socket", async () => {
    await expect(probeTcpStack(local, 0, 4)).rejects.toThrow();
    await expect(probeTcpStack(local, 22, 6)).rejects.toThrow();
    await expect(probeTcpStack(local, 22, 4, { count: 31 })).rejects.toThrow();
    await expect(probeTcpStack(local, 22, 4, { intervalMs: -1 })).rejects.toThrow();
    await expect(probeSshBanner(local, 22, 4, { timeoutMs: 199 })).rejects.toThrow();
  });
});

describe("passive SSH identification", () => {
  it("times a delayed split banner, ignores later data and sends no bytes", async () => {
    let bytes = 0;
    const server = await listen(socket => {
      socket.on("data", chunk => { bytes += chunk.length; });
      socket.write("SSH-2.");
      const timer = setTimeout(() => socket.write("0-OpenSSH_9.6p1 Ubuntu-3ubuntu13\r\nignored\n"), 45);
      socket.once("close", () => clearTimeout(timer));
    });
    try {
      const result = await probeSshBanner(local, server.port, 4);
      expect(result).toMatchObject({
        reachable: true, banner: "SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13",
        protocolVersion: "2.0", software: "OpenSSH_9.6p1 Ubuntu-3ubuntu13"
      });
      expect(result.tcpConnectMs).toBeGreaterThanOrEqual(0);
      expect(result.bannerMs! - result.tcpConnectMs!).toBeGreaterThan(20);
      expect(result.totalMs).toBe(result.bannerMs);
    } finally {
      await server.close();
    }
    expect(bytes).toBe(0);
  });

  it("accepts a newline at the exact byte limit", async () => {
    const server = await listen(socket => { socket.write("SSH-2.0-" + "x".repeat(1015) + "\n"); });
    try {
      const result = await probeSshBanner(local, server.port, 4);
      expect(result.banner?.length).toBe(1023);
    } finally {
      await server.close();
    }
  });

  it.each([
    ["HTTP/1.1 200 OK\r\nSSH-2.0-later\n", "invalid"],
    ["SSH-2.0-" + "x".repeat(1016) + "\n", "1024"],
    ["SSH-2.0-abc\0def\n", "invalid"],
    ["SSH-2.0-partial", "incomplete"]
  ])("closes on %s", async (line, error) => {
    const server = await listen(socket => {
      if (error === "incomplete") socket.end(line);
      else socket.write(line);
    });
    try {
      const result = await probeSshBanner(local, server.port, 4);
      expect(result.reachable).toBe(false);
      expect(result.error).toContain(error);
      expect(result.banner).toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("enforces a total deadline even on a slow stream", async () => {
    const server = await listen(socket => {
      const timer = setInterval(() => socket.write("x"), 30);
      socket.once("close", () => clearInterval(timer));
    });
    try {
      const result = await probeSshBanner(local, server.port, 4, { timeoutMs: 200 });
      expect(result).toMatchObject({ reachable: false, error: "timeout" });
      expect(result.totalMs).toBeGreaterThanOrEqual(175);
      expect(result.tcpConnectMs).toBeDefined();
    } finally {
      await server.close();
    }
  });
});
