import { createServer, type Socket } from "node:net";

export async function listen(
  onConnection?: (socket: Socket) => void, host: "127.0.0.1" | "::1" = "127.0.0.1", port = 0
) {
  const peers = new Set<Socket>();
  const server = createServer(socket => {
    peers.add(socket);
    socket.on("error", () => { /* A probe can close before the server finishes writing. */ });
    socket.once("close", () => peers.delete(socket));
    onConnection?.(socket);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host, port, ipv6Only: host === "::1" }, resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP server");
  return {
    port: address.port,
    // close waits for the clients to disconnect. A leak fails the test before cleanup.
    close: () => new Promise<void>((resolve, reject) => {
      const guard = setTimeout(() => {
        reject(new Error("Probe left a socket open"));
        for (const peer of peers) peer.destroy();
      }, 1000);
      server.close(error => {
        clearTimeout(guard);
        if (error) reject(error);
        else resolve();
      });
    })
  };
}

export async function closedPort() {
  const server = await listen();
  await server.close();
  return server.port;
}

/** Let kqueue/epoll flush the final accept() before server.close() drops the listen fd. */
export async function waitForCount(get: () => number, expected: number, timeoutMs = 500) {
  const deadline = performance.now() + timeoutMs;
  while (get() < expected && performance.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
