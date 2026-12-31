import { once } from "node:events";
import { createServer } from "node:net";

export async function loopback() {
  const server = createServer(socket => {
    socket.on("error", () => socket.destroy());
    socket.end("SSH-2.0-loopback\r\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing TCP address");
  return {
    host: address.address, port: address.port,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}
