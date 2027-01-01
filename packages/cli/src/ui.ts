import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ROUTER_PROFILES, VPS_PROFILES, type HostProbeReport, type Locale } from "@vps-smooth/core";
import { sanitizeAlias } from "@vps-smooth/generator";
import {
  applyLocalSshConfig, executeRemoteScript, inspectRemoteViaSsh, inspectRouterViaSsh, normalizeLocalKeyPath,
  parseTargetSpec, pickLocalKeyFile, probeHost, probeMany, removeLocalSshConfig, resetKnownHostKey, SshCommandError,
  validateCount, validateHost, validatePort, validateSshConnection, verifyPostTuningConnectivity,
  type ProbeHostOptions, type SshConnectionInput
} from "@vps-smooth/probe";
import { choice, CLI_VERSION, defaultOs, detectOsLocale, loopbackHost } from "./args.js";
import { localPage, resolveWebAssets } from "./assets.js";
import { isRecord, publicJson } from "./io.js";
import { runTuning, type TuningDependencies, type TuningRequest } from "./tuning.js";

export interface UiDependencies extends TuningDependencies {
  probeMany?: typeof probeMany;
  pickLocalKeyFile?: typeof pickLocalKeyFile;
  applyLocalSshConfig?: typeof applyLocalSshConfig;
  removeLocalSshConfig?: typeof removeLocalSshConfig;
  resetKnownHostKey?: typeof resetKnownHostKey;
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
  const body = publicJson(value);
  res.writeHead(status, { ...securityHeaders, "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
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

function connection(value: unknown): SshConnectionInput {
  if (!isRecord(value)) throw new Error("Missing SSH connection");
  const { user, keyPath, password, timeoutMs, strictHostKeyChecking } = value;
  const authMode = value.authMode === undefined ? undefined : choice(value.authMode, ["agent", "key", "password"]);
  if (user !== undefined && typeof user !== "string") throw new Error("Invalid SSH user");
  if (password !== undefined && typeof password !== "string") throw new Error("Invalid SSH credentials");
  // Only forward the connection fields, never request-controlled runner or script options.
  const conn: SshConnectionInput = { ...endpoint(value), user };
  if (authMode !== undefined) conn.authMode = authMode;
  if (keyPath !== undefined) {
    if (typeof keyPath !== "string" || /[\0\r\n]/.test(keyPath)) throw new Error("Invalid SSH key path");
    conn.keyPath = normalizeLocalKeyPath(keyPath);
    if (!conn.keyPath) throw new Error("Invalid SSH key path");
  }
  if (password !== undefined) conn.password = password;
  if (timeoutMs !== undefined) conn.timeoutMs = fieldNumber(timeoutMs, 10000);
  if (strictHostKeyChecking !== undefined) {
    conn.strictHostKeyChecking = choice(strictHostKeyChecking, ["accept-new", "yes", "no"]);
  }
  validateSshConnection(conn);
  return conn;
}

// Scrub both targets' credentials from untrusted SSH output before it can reach
// a plan or comparison. Never run string replacements over generated scripts.
function protectSsh(deps: UiDependencies, data: Record<string, unknown>): UiDependencies {
  const secrets = [data, data.conn, data.vpsConn, data.routerConn].filter(isRecord)
    .map(conn => conn.password).filter((s): s is string => typeof s === "string" && s.length > 0)
    .sort((a, b) => b.length - a.length);
  if (!secrets.length) return deps;
  // Scrub only resolved values so SshCommandError reaches the HTTP handler unchanged.
  function scrub<T>(value: T): T {
    return JSON.parse(publicJson(value, undefined, secrets));
  }
  return {
    ...deps,
    inspectRemoteViaSsh: async conn => scrub(await (deps.inspectRemoteViaSsh ?? inspectRemoteViaSsh)(conn)),
    inspectRouterViaSsh: async conn => scrub(await (deps.inspectRouterViaSsh ?? inspectRouterViaSsh)(conn)),
    verifyPostTuningConnectivity: async options =>
      scrub(await (deps.verifyPostTuningConnectivity ?? verifyPostTuningConnectivity)(options)),
    executeRemoteScript: async (conn, script, options) =>
      scrub(await (deps.executeRemoteScript ?? executeRemoteScript)(conn, script, options))
  };
}

function optionalFlag(value: unknown) {
  if (value !== undefined && typeof value !== "boolean") throw new Error("Invalid flag");
  return value;
}

function tuningRequest(path: string, item: Record<string, unknown>, defaultLocale: Locale): TuningRequest {
  const mode = path.endsWith("-dual") ? "dual-sync" : path.endsWith("-vps") ? "vps-only" : "router-only";
  const rollback = path.startsWith("/api/rollback-");
  const { locale = defaultLocale, clientOs = defaultOs(), profileId, routerProfileId, bandwidthMbps, openPorts } = item;
  if (bandwidthMbps !== undefined && (typeof bandwidthMbps !== "number" || !Number.isFinite(bandwidthMbps) || bandwidthMbps <= 0)) {
    throw new Error("Invalid bandwidth");
  }
  if (openPorts !== undefined && !Array.isArray(openPorts)) throw new Error("Invalid open ports");
  const vps = mode === "dual-sync" ? item.vpsConn : mode === "vps-only" ? item.conn : undefined;
  const router = mode === "dual-sync" ? item.routerConn : mode === "router-only" ? item.conn : undefined;
  if (vps === undefined && router === undefined) throw new Error("Missing target");
  return {
    mode, rollback, dryRun: optionalFlag(item.dryRun) ?? false,
    vpsConn: vps === undefined ? undefined : connection(vps),
    routerConn: router === undefined ? undefined : connection(router),
    locale: choice(locale, ["zh", "en"]),
    analysis: {
      profileId: profileId === undefined ? undefined : choice(profileId, VPS_PROFILES.map(p => p.id)),
      clientOs: choice(clientOs, ["windows", "macos", "linux"]), bandwidthMbps,
      openPorts: openPorts?.map(port => validatePort(port))
    },
    routerProfileId: routerProfileId === undefined ? undefined : choice(routerProfileId, ROUTER_PROFILES.map(p => p.id)),
    includePmtu: optionalFlag(item.includePmtu), hardenSsh: optionalFlag(item.hardenSsh),
    applyFirewall: optionalFlag(item.applyFirewall)
  };
}

const postRoutes = new Set([
  "/api/probe", "/api/probe-many", "/api/inspect", "/api/inspect-router", "/api/reset-host-key", "/api/pick-key",
  "/api/apply-ssh-config", "/api/remove-ssh-config", "/api/tune-vps", "/api/rollback-vps",
  "/api/tune-router", "/api/rollback-router", "/api/tune-dual", "/api/rollback-dual"
]);

async function liveApi(path: string, item: Record<string, unknown>, deps: UiDependencies, defaultLocale: Locale) {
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
  if (path === "/api/pick-key") {
    const locale = item.locale === undefined ? defaultLocale : choice(item.locale, ["zh", "en"]);
    const device = item.device === undefined ? "vps" : choice(item.device, ["vps", "router"]);
    const title = locale === "zh"
      ? (device === "router" ? "选择路由器 SSH 私钥文件" : "选择 VPS SSH 私钥文件")
      : (device === "router" ? "Select router SSH private key file" : "Select VPS SSH private key file");
    const result = await (deps.pickLocalKeyFile ?? pickLocalKeyFile)({ locale, title });
    return { ok: true, canceled: result.canceled, ...(result.path ? { path: result.path } : {}) };
  }
  if (path === "/api/inspect" || path === "/api/inspect-router") {
    const conn = connection(item);
    const snapshot = path === "/api/inspect" ? await (deps.inspectRemoteViaSsh ?? inspectRemoteViaSsh)(conn) :
      await (deps.inspectRouterViaSsh ?? inspectRouterViaSsh)(conn);
    return { ok: true, snapshot };
  }
  if (path === "/api/reset-host-key") {
    const result = await (deps.resetKnownHostKey ?? resetKnownHostKey)(endpoint(item));
    return { ok: true, target: result.target };
  }
  if (path === "/api/apply-ssh-config" || path === "/api/remove-ssh-config") {
    const { alias, blockContent } = item;
    if (typeof alias !== "string" || alias.length > 253 || sanitizeAlias(alias) !== alias || item.password !== undefined) {
      throw new Error("Invalid SSH entry");
    }
    if (path === "/api/remove-ssh-config") {
      return { ok: true, result: await (deps.removeLocalSshConfig ?? removeLocalSshConfig)({ alias }) };
    }
    if (typeof blockContent !== "string" || !blockContent.trim() || /^\s*#?\s*password[\s=:]/im.test(blockContent)) {
      throw new Error("Invalid SSH config");
    }
    return { ok: true, result: await (deps.applyLocalSshConfig ?? applyLocalSshConfig)({ alias, blockContent }) };
  }
  return runUiTuning(tuningRequest(path, item, defaultLocale), deps);
}

async function runUiTuning(request: TuningRequest, deps: UiDependencies) {
  // runTuning catches command failures so it can finish any required rollback.
  // Keep the first SSH error without interrupting recovery or losing its report.
  let commandError: SshCommandError | undefined;
  const result = await runTuning(request, {
    ...deps,
    executeRemoteScript: async (...args) => {
      try {
        return await (deps.executeRemoteScript ?? executeRemoteScript)(...args);
      } catch (error) {
        if (error instanceof SshCommandError) commandError ??= error;
        throw error;
      }
    }
  });
  if (!commandError) return result;
  if ("autoRolledBack" in result || (request.rollback && request.vpsConn && request.routerConn)) {
    return { ...result, errorCode: commandError.code };
  }
  throw commandError;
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
  const defaultLocale = options.lang ?? detectOsLocale();
  const page = localPage(assets["index.html"], os, options.preloadedReports ?? [], defaultLocale);
  const files = new Map<string, [string, string]>([
    ["/", ["text/html", page]], ["/index.html", ["text/html", page]],
    ["/app.js", ["text/javascript", assets["app.js"]]], ["/styles.css", ["text/css", assets["styles.css"]]]
  ]);
  const names = host === "::1" ? ["[::1]", "localhost"] : ["127.0.0.1", "localhost"];
  const server = createServer(async (req, res) => {
    const path = req.url?.split("?", 1)[0] ?? "";
    const authorities = names.map(name => name + (req.socket.localPort === 80 ? "" : ":" + req.socket.localPort));
    // Check Host even on GET, since the page can contain private imported reports.
    const { host: authority, origin } = req.headers;
    if (!authority || req.headersDistinct.host?.length !== 1 || !authorities.includes(authority) ||
        ((req.method === "POST" || origin !== undefined) && origin !== "http://" + authority)) {
      req.resume();
      return json(res, 403, { ok: false, error: "Forbidden host or origin" });
    }
    if (req.method === "GET") {
      if (path === "/api/health") {
        return json(res, 200, { ok: true, mode: "local", version: CLI_VERSION, os, defaultOs: os, defaultLocale });
      }
      const file = files.get(path);
      if (file) {
        res.writeHead(200, { ...securityHeaders, "Content-Type": file[0] + "; charset=utf-8" });
        res.end(file[1]);
        return;
      }
    }
    if (req.method !== "POST" || !path.startsWith("/api/")) {
      req.resume();
      return json(res, 404, { ok: false, error: "Not found" });
    }
    try {
      const data = await readBody(req);
      if (!postRoutes.has(path)) return json(res, 404, { ok: false, error: "Not found" });
      // A completed auto-rollback carries an ok: false comparison for the workbench.
      json(res, 200, await liveApi(path, data, protectSsh(options, data), defaultLocale));
    } catch (error) {
      req.resume();
      if (error instanceof BodyTooLarge) return json(res, 413, { ok: false, error: "Body exceeds 64 KiB" });
      if (error instanceof SshCommandError) {
        return json(res, 502, { ok: false, errorCode: error.code, error: error.message });
      }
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
