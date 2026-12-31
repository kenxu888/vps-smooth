import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { HostProbeReport, Locale } from "@vps-smooth/core";
import {
  inspectRemoteViaSsh, parseTargetSpec, probeHost, probeMany, validateCount, validateHost, validatePort,
  type ProbeHostOptions
} from "@vps-smooth/probe";
import { CLI_VERSION, defaultOs, inspectUser, loopbackHost } from "./args.js";
import { localPage, resolveWebAssets } from "./assets.js";
import { isRecord } from "./io.js";

export interface UiDependencies {
  probeHost?: typeof probeHost;
  probeMany?: typeof probeMany;
  inspectRemoteViaSsh?: typeof inspectRemoteViaSsh;
  openBrowser?: (url: string) => Promise<void> | void;
}

export interface UiOptions extends UiDependencies {
  host?: string;
  port?: number;
  lang?: Locale;
  open?: boolean;
  preloadedReports?: readonly HostProbeReport[];
}

export interface UiServer {
  server: Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

const maxBody = 64 * 1024;
const securityHeaders = {
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY", "Cross-Origin-Resource-Policy": "same-origin"
};

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { ...securityHeaders, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

class BodyTooLarge extends Error {}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (Number(req.headers["content-length"]) > maxBody) throw new BodyTooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  // Leave the socket alive long enough to send 413 even for chunked requests.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBody) throw new BodyTooLarge();
    chunks.push(chunk);
  }
  const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!isRecord(data)) throw new Error("Expected a JSON object");
  return data;
}

function fieldNumber(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number") throw new Error("Expected a number");
  return value;
}

function endpoint(item: Record<string, unknown>) {
  if (typeof item.host !== "string") throw new Error("Expected a host");
  return { host: validateHost(item.host), port: validatePort(fieldNumber(item.port, 22)) };
}

function probeTarget(item: Record<string, unknown>, count: number): ProbeHostOptions {
  const { family = "both", includePmtu = false, label } = item;
  if (family !== "both" && family !== 4 && family !== 6 && family !== "4" && family !== "6") {
    throw new Error("Invalid address family");
  }
  if (typeof includePmtu !== "boolean") throw new Error("Invalid PMTU flag");
  if (label !== undefined && (typeof label !== "string" || !label.trim() || label.length > 128 ||
      /[\u0000-\u001f\u007f]/.test(label))) throw new Error("Invalid label");
  return { ...endpoint(item), count, family: family === "4" ? 4 : family === "6" ? 6 : family, includePmtu, label };
}

async function liveApi(path: string, item: Record<string, unknown>, deps: UiDependencies) {
  if (path === "/api/probe") {
    const options = probeTarget(item, validateCount(fieldNumber(item.count, 8)));
    return { ok: true, report: await (deps.probeHost ?? probeHost)(options) };
  }
  if (path === "/api/probe-many") {
    if (!Array.isArray(item.targets) || !item.targets.length || item.targets.length > 12) {
      throw new Error("Expected 1 to 12 targets");
    }
    const count = validateCount(fieldNumber(item.count, 6));
    const targets = item.targets.map(target => {
      if (typeof target === "string") return { ...parseTargetSpec(target), count };
      if (!isRecord(target)) throw new Error("Invalid target");
      return probeTarget(target, count);
    });
    return { ok: true, reports: await (deps.probeMany ?? probeMany)(targets) };
  }
  if (item.user !== undefined && typeof item.user !== "string") throw new Error("Invalid user");
  const user = item.user === undefined ? undefined : inspectUser(item.user);
  const snapshot = await (deps.inspectRemoteViaSsh ?? inspectRemoteViaSsh)({ ...endpoint(item), user });
  return { ok: true, snapshot };
}

function launchBrowser(url: string) {
  const windows = process.platform === "win32";
  const exe = windows ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = windows ? ["url.dll,FileProtocolHandler", url] : [url];
  const child = spawn(exe, args, { shell: false, windowsHide: true, detached: true, stdio: "ignore" });
  // Headless sessions can still use the URL printed by the CLI.
  child.on("error", () => {});
  child.unref();
}

export async function startUiServer(options: UiOptions = {}): Promise<UiServer> {
  const host = loopbackHost(options.host ?? "127.0.0.1");
  const port = options.port ?? 0;
  if (port !== 0) validatePort(port);
  const assets = resolveWebAssets();
  const os = defaultOs();
  const page = localPage(assets["index.html"], os, options.preloadedReports ?? [], options.lang ?? "en");
  const files = new Map<string, [string, string]>([
    ["/", ["text/html", page]], ["/index.html", ["text/html", page]],
    ["/app.js", ["text/javascript", assets["app.js"]]], ["/styles.css", ["text/css", assets["styles.css"]]]
  ]);
  const names = host === "::1" ? ["[::1]", "localhost"] : ["127.0.0.1", "localhost"];
  const server = createServer(async (req, res) => {
    const path = req.url?.split("?", 1)[0] ?? "";
    const authorities = names.map(name => name + (req.socket.localPort === 80 ? "" : ":" + req.socket.localPort));
    // Check Host even on GET, since the page can contain private imported reports.
    if (!authorities.includes(req.headers.host ?? "") ||
        (req.method === "POST" && !authorities.some(a => req.headers.origin === "http://" + a))) {
      req.resume();
      return json(res, 403, { ok: false, error: "Forbidden host or origin" });
    }
    if (req.method === "GET") {
      if (path === "/api/health") return json(res, 200, { ok: true, mode: "local", version: CLI_VERSION, os });
      const file = files.get(path);
      if (file) {
        res.writeHead(200, { ...securityHeaders, "Content-Type": file[0] + "; charset=utf-8" });
        res.end(file[1]);
        return;
      }
    }
    if (req.method !== "POST" || !["/api/probe", "/api/probe-many", "/api/inspect"].includes(path)) {
      req.resume();
      return json(res, 404, { ok: false, error: "Not found" });
    }
    try {
      const data = await readBody(req);
      json(res, 200, await liveApi(path, data, options));
    } catch (error) {
      req.resume();
      if (error instanceof BodyTooLarge) return json(res, 413, { ok: false, error: "Body exceeds 64 KiB" });
      // Do not send raw JSON parse errors, system errors or SSH diagnostics to the browser.
      json(res, 400, { ok: false, error: "Invalid request or operation failed" });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP listener");
  const url = new URL("http://" + names[0] + ":" + address.port).href;
  const close = () => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  try {
    if (options.open ?? !!options.openBrowser) await (options.openBrowser ?? launchBrowser)(url);
  } catch (error) {
    await close();
    throw error;
  }
  return { server, host, port: address.port, url, close };
}
