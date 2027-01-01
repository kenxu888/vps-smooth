import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildTuningComparison, createSimulatedProbe } from "@vps-smooth/core";
import { SshCommandError, type RemoteScriptResult, type SshConnectionInput } from "@vps-smooth/probe";
import { defaultOs, detectOsLocale } from "../src/args.js";
import { startUiServer, type UiOptions, type UiServer } from "../src/ui.js";
import { verification } from "./connectivity.js";
import { loopback } from "./loopback.js";

const listeners = new Set<UiServer>();
async function listen(options: UiOptions = {}) {
  const ui = await startUiServer(options);
  listeners.add(ui);
  return ui;
}
afterEach(async () => {
  for (const ui of listeners) if (ui.server.listening) await ui.close();
  listeners.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function post(ui: UiServer, path: string, data: unknown, origin: string | null = new URL(ui.url).origin) {
  return fetch(new URL(path, ui.url), {
    method: "POST", headers: { "Content-Type": "application/json", ...(origin === null ? {} : { Origin: origin }) },
    body: JSON.stringify(data)
  });
}

const report = createSimulatedProbe({ host: "node.invalid", sampleCount: 2 });
const routes = ["probe", "probe-many", "inspect", "inspect-router", "reset-host-key", "pick-key",
  "apply-ssh-config", "remove-ssh-config", "tune-vps", "tune-router", "tune-dual",
  "rollback-vps", "rollback-router", "rollback-dual"].map(s => "/api/" + s);
const vpsConn = { host: report.host, user: "dev", port: 22, authMode: "password", password: randomUUID() } as const;
const routerConn = { host: "router.invalid", user: "root", port: 2222, authMode: "password", password: randomUUID() } as const;
const router = { osFamily: "openwrt", isSideRouter: true, rpFilter: 1, mtuFixEnabled: false } as const;
const exec: RemoteScriptResult = { ok: true, exitCode: 0, durationMs: 1, stdout: "", stderr: "", backupDir: "/backup/vps" };

async function api(ui: UiServer, path: string, body: unknown, status = 200) {
  const response = await post(ui, "/api/" + path, body);
  expect(response.status).toBe(status);
  const text = await response.text();
  for (const conn of [vpsConn, routerConn]) expect(text.includes(conn.password)).toBe(false);
  expect(/"password"\s*:/i.test(text)).toBe(false);
  return JSON.parse(text);
}

describe("loopback workbench", () => {
  it("uses embedded SEA assets, rewrites CSP and safely round-trips the bootstrap JSON", async () => {
    vi.stubGlobal("__VPS_SMOOTH_WEB_ASSETS__", {
      "index.html": `<html lang="en"><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'none'"></head><body></body></html>`,
      "app.js": Buffer.from("/* embedded */"),
      "styles.css": "body{margin:0}"
    });
    const preloadedReports = [{ ...report, label: "</script><div>$& $1" }];
    const openBrowser = vi.fn();
    const ui = await listen({ host: "localhost", preloadedReports, openBrowser, lang: "zh" });
    expect(ui.host).toBe("127.0.0.1");
    expect(openBrowser).toHaveBeenCalledOnce();
    expect(openBrowser).toHaveBeenCalledWith(ui.url);
    for (const path of ["", "index.html?x=1"]) {
      const response = await fetch(ui.url + path);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      const page = await response.text();
      expect(page).toContain("connect-src 'self'");
      expect(page).not.toContain("connect-src 'none'");
      expect(page).not.toContain("</script><div>");
      expect(page).toContain("\\u003c/script>");
      expect(page).toContain('lang="zh"');
      const match = page.match(/<script id="vps-smooth-bootstrap" type="application\/json">(.*?)<\/script><\/body>/);
      expect(JSON.parse(match![1]!)).toEqual({
        mode: "local", apiBase: "", version: "1.0.1", defaultOs: defaultOs(), defaultLocale: "zh", preloadedReports
      });
    }
    expect(await (await fetch(ui.url + "app.js")).text()).toBe("/* embedded */");
    expect(await (await fetch(ui.url + "styles.css")).text()).toBe("body{margin:0}");
    expect((await fetch(ui.url + "package.json")).status).toBe(404);
    await ui.close();
    expect(ui.server.listening).toBe(false);
  });

  it("reports health and probes an ephemeral TCP service", async () => {
    const ui = await listen();
    const health = await fetch(ui.url + "api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true, mode: "local", version: "1.0.1", os: defaultOs(), defaultOs: defaultOs(), defaultLocale: detectOsLocale()
    });
    const target = await loopback();
    try {
      const response = await post(ui, "/api/probe", {
        host: target.host, port: target.port, count: 1, includePmtu: false, family: 4, label: "local"
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, report: {
        host: target.host, port: target.port, label: "local", preferredFamily: 4, ipv4: { sent: 1, received: 1 },
        sshBanner: { reachable: true }
      } });
    } finally {
      await target.close();
    }
  });

  it("keeps automatic and explicit locales in sync in the page and health response", async () => {
    vi.stubEnv("LC_MESSAGES", "zh_CN.UTF-8");
    for (const lang of [undefined, "en"] as const) {
      const ui = await listen({ lang });
      const html = await (await fetch(ui.url)).text();
      const data = JSON.parse(html.match(/id="vps-smooth-bootstrap" type="application\/json">(.*?)<\/script>/)![1]!);
      const expected = { version: "1.0.1", defaultLocale: lang ?? "zh", defaultOs: defaultOs() };
      expect(data).toMatchObject(expected);
      expect(await (await fetch(ui.url + "api/health")).json()).toMatchObject(expected);
    }
  });

  it("accepts both target forms, validates the full batch and inspects via the injected reader", async () => {
    const probeMany = vi.fn(async () => [report, report]);
    const inspectRemoteViaSsh = vi.fn(async () => ({ ramMb: 4096 }));
    const ui = await listen({ probeMany, inspectRemoteViaSsh });
    const targets = ["east=[::1]:2200", { host: "node.invalid", label: "west", port: 2222 }];
    const result = await post(ui, "/api/probe-many", { targets, count: 2 });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, reports: [report, report] });
    expect(probeMany).toHaveBeenCalledWith([
      { host: "::1", port: 2200, label: "east", count: 2 },
      expect.objectContaining({ host: "node.invalid", port: 2222, label: "west", count: 2 })
    ]);
    for (const batch of [[], new Array(13).fill("a"), ["a", "host:0"], ["a", { host: "b", label: 5 }]]) {
      expect((await post(ui, "/api/probe-many", { targets: batch })).status).toBe(400);
    }
    expect(probeMany).toHaveBeenCalledOnce();
    const options = { host: "node.invalid", user: "dev", port: 2222 };
    const inspected = await post(ui, "/api/inspect", options);
    expect(await inspected.json()).toEqual({ ok: true, snapshot: { ramMb: 4096 } });
    expect(inspectRemoteViaSsh).toHaveBeenCalledWith(options);
    expect((await post(ui, "/api/inspect", { ...options, user: "-bad" })).status).toBe(400);
    expect(inspectRemoteViaSsh).toHaveBeenCalledOnce();
  });

  it("returns only the selected path and uses the server locale for the VPS picker by default", async () => {
    const path = String.raw`C:\SSH Keys\oci.key`;
    const pickLocalKeyFile = vi.fn(async () => ({ canceled: false, path, extra: "ignored" }));
    const ui = await listen({ lang: "zh", pickLocalKeyFile });
    expect(await api(ui, "pick-key", { title: "ignored" })).toEqual({ ok: true, canceled: false, path });
    expect(pickLocalKeyFile).toHaveBeenCalledExactlyOnceWith({ locale: "zh", title: "选择 VPS SSH 私钥文件" });
  });

  it("omits the path when the localized router picker is canceled", async () => {
    const pickLocalKeyFile = vi.fn(async () => ({ canceled: true }));
    const ui = await listen({ lang: "zh", pickLocalKeyFile });
    expect(await api(ui, "pick-key", { locale: "en", device: "router" })).toEqual({ ok: true, canceled: true });
    expect(pickLocalKeyFile).toHaveBeenCalledExactlyOnceWith({ locale: "en", title: "Select router SSH private key file" });
  });

  it("rejects invalid picker options before opening a dialog", async () => {
    const pickLocalKeyFile = vi.fn();
    const ui = await listen({ pickLocalKeyFile });
    for (const input of [{ locale: "fr" }, { locale: null }, { device: "desktop" }, { device: 1 }]) {
      await api(ui, "pick-key", input, 400);
    }
    expect(pickLocalKeyFile).not.toHaveBeenCalled();
  });

  it("normalizes Windows Copy as path quotes before SSH inspection", async () => {
    const inspectRemoteViaSsh = vi.fn(async () => ({ ramMb: 4096 }));
    const ui = await listen({ inspectRemoteViaSsh });
    const keyPath = String.raw`C:\Users\demo\.ssh\oci.key`;
    const conn = { host: "node.invalid", user: "dev", port: 22, authMode: "key" };
    expect(await api(ui, "inspect", { ...conn, keyPath: `"${keyPath}"` })).toEqual({ ok: true, snapshot: { ramMb: 4096 } });
    await api(ui, "inspect", { ...conn, keyPath: '"  "' }, 400);
    expect(inspectRemoteViaSsh).toHaveBeenCalledExactlyOnceWith({ ...conn, keyPath });
  });

  it("passes only the managed alias and block to the local config handlers", async () => {
    const result = { ok: true, alias: "lab", configPath: "config", backupPath: "backup", action: "created" } as const;
    const applyLocalSshConfig = vi.fn(async () => result);
    const removeLocalSshConfig = vi.fn(async () => ({ ...result, action: "removed" as const }));
    const ui = await listen({ applyLocalSshConfig, removeLocalSshConfig });
    const block = { alias: "lab", blockContent: "Host lab\n  HostName node.invalid\n" };
    expect(await api(ui, "apply-ssh-config", { ...block, configPath: "ignored" })).toEqual({ ok: true, result });
    expect(await api(ui, "remove-ssh-config", { alias: "lab", configPath: "ignored" }))
      .toEqual({ ok: true, result: { ...result, action: "removed" } });
    await api(ui, "apply-ssh-config", { alias: "lab" }, 400);
    await api(ui, "apply-ssh-config", { ...block, password: vpsConn.password }, 400);
    await api(ui, "apply-ssh-config", { ...block, blockContent: block.blockContent + "  Password " + vpsConn.password }, 400);
    await api(ui, "remove-ssh-config", { alias: "*" }, 400);
    expect(applyLocalSshConfig).toHaveBeenCalledExactlyOnceWith(block);
    expect(removeLocalSshConfig).toHaveBeenCalledExactlyOnceWith({ alias: "lab" });
  });

  it("forwards SSH authentication only to inspection and scrubs reflected data and errors", async () => {
    let received = false;
    const inspectRouterViaSsh = vi.fn(async () => router);
    const ui = await listen({
      inspectRemoteViaSsh: async conn => {
        received = conn.authMode === "password" && conn.password === vpsConn.password && !conn.runner;
        return { ramMb: 4096, kernel: "echo " + conn.password, nested: { password: conn.password } };
      },
      inspectRouterViaSsh
    });
    const inspected = await api(ui, "inspect", { ...vpsConn, runner: "ignored" });
    expect(received).toBe(true);
    expect(inspected.snapshot).toEqual({ ramMb: 4096, kernel: "echo [REDACTED]", nested: {} });
    const conn = { host: "router.invalid", port: 222, user: "root", authMode: "key", keyPath: "router-file" };
    expect(await api(ui, "inspect-router", conn)).toEqual({ ok: true, snapshot: router });
    expect(inspectRouterViaSsh).toHaveBeenCalledExactlyOnceWith(conn);
    const fail = await listen({ inspectRouterViaSsh: async conn => { throw new Error(conn.password); } });
    expect(await api(fail, "inspect-router", routerConn, 400)).toEqual({
      ok: false, error: "Invalid request or operation failed"
    });
  });

  it.each([
    { path: "inspect-router", conn: routerConn, message: "SSH router inspection failed" },
    { path: "inspect", conn: vpsConn, message: "SSH inspection failed" }
  ])("reports a changed host key on $path without exposing credentials or resetting it", async ({ path, conn, message }) => {
    const failure = Object.assign(new SshCommandError(message, "host-key-changed"), { stderr: "diagnostics " + conn.password });
    const inspect = vi.fn().mockRejectedValue(failure);
    const resetKnownHostKey = vi.fn();
    const ui = await listen({ inspectRemoteViaSsh: inspect, inspectRouterViaSsh: inspect, resetKnownHostKey });
    expect(await api(ui, path, conn, 502)).toEqual({ ok: false, errorCode: "host-key-changed", error: message });
    expect(resetKnownHostKey).not.toHaveBeenCalled();
  });

  it.each(["auth-failed", "connection-refused", "timeout", "host-unreachable", "key-permissions", "ssh-not-found"] as const)(
    "preserves the SSH error code %s without password authentication", async code => {
      const message = "SSH inspection failed";
      const ui = await listen({ inspectRemoteViaSsh: async () => { throw new SshCommandError(message, code); } });
      expect(await api(ui, "inspect", { host: report.host }, 502)).toEqual({ ok: false, errorCode: code, error: message });
    }
  );

  it.each([
    { port: undefined, target: "node.invalid" },
    { port: 22, target: "node.invalid" },
    { port: 2222, target: "[node.invalid]:2222" }
  ])("resets only the validated host and port for $target (port $port)", async ({ port, target }) => {
    const resetKnownHostKey = vi.fn(async () => ({ ok: true, target, extra: "ignored" }));
    const ui = await listen({ resetKnownHostKey });
    const result = await api(ui, "reset-host-key", { host: "NODE.invalid", port, runner: "ignored" });
    expect(result).toEqual({ ok: true, target });
    expect(resetKnownHostKey).toHaveBeenCalledExactlyOnceWith({ host: "node.invalid", port: port ?? 22 });
  });

  it("rejects invalid endpoints before attempting a host key reset", async () => {
    const resetKnownHostKey = vi.fn();
    const ui = await listen({ resetKnownHostKey });
    const host = report.host;
    for (const input of [{}, { host: "-bad" }, { host: "bad host" }, { host, port: 0 }, { host, port: 65536 },
      { host, port: 1.5 }, { host, port: "22" }]) {
      await api(ui, "reset-host-key", input, 400);
    }
    expect(resetKnownHostKey).not.toHaveBeenCalled();
  });

  it("preserves a thrown SSH command error during rollback without returning diagnostics", async () => {
    const failure = new SshCommandError("SSH client not found", "ssh-not-found");
    const executeRemoteScript = vi.fn().mockRejectedValue(Object.assign(failure, { stderr: vpsConn.password }));
    const ui = await listen({ executeRemoteScript });
    expect(await api(ui, "rollback-vps", { conn: vpsConn }, 502)).toEqual({
      ok: false, errorCode: "ssh-not-found", error: failure.message
    });
  });

  it("still restores the router if the VPS command throws during a manual dual rollback", async () => {
    const executeRemoteScript = vi.fn().mockRejectedValueOnce(new SshCommandError("SSH command failed", "auth-failed"))
      .mockResolvedValueOnce(exec);
    const ui = await listen({ executeRemoteScript });
    expect(await api(ui, "rollback-dual", { vpsConn, routerConn })).toMatchObject({
      ok: false, errorCode: "auth-failed", vpsExec: { ok: false }, routerExec: { ok: true }
    });
    expect(executeRemoteScript).toHaveBeenCalledTimes(2);
  });

  it("keeps both rollback results and the SSH code if a dual apply throws after the router write", async () => {
    const executeRemoteScript = vi.fn().mockResolvedValueOnce(exec)
      .mockRejectedValueOnce(new SshCommandError("SSH command failed", "timeout")).mockResolvedValue(exec);
    const ui = await listen({
      probeHost: async () => report, inspectRemoteViaSsh: async () => ({}),
      inspectRouterViaSsh: async () => router, executeRemoteScript
    });
    expect(await api(ui, "tune-dual", { vpsConn, routerConn })).toMatchObject({
      ok: false, errorCode: "timeout", autoRolledBack: true, rollbackSucceeded: true,
      vpsRollbackExec: { ok: true }, routerRollbackExec: { ok: true }
    });
    expect(executeRemoteScript).toHaveBeenCalledTimes(4);
  });

  it("validates connections and tuning inputs before any probe, inspection or write", async () => {
    const deps = { probeHost: vi.fn(), inspectRemoteViaSsh: vi.fn(), inspectRouterViaSsh: vi.fn(), executeRemoteScript: vi.fn() };
    const ui = await listen(deps);
    for (const conn of [{}, { host: "-bad" }, { host: "a", user: true }, { host: "a", authMode: "bad" },
      { host: "a", authMode: "key" }, { host: "a", authMode: "password" }, { host: "a", timeoutMs: 0 },
      { host: "a", strictHostKeyChecking: "invalid" }, { host: "a", port: null }]) {
      await api(ui, "inspect", conn, 400);
      await api(ui, "inspect-router", conn, 400);
      await api(ui, "rollback-dual", { vpsConn, routerConn: conn }, 400);
    }
    for (const fields of [{ dryRun: "true" }, { dryRun: null }, { openPorts: [0] }, { openPorts: "22" },
      { bandwidthMbps: 0 }, { clientOs: "bad" }, { profileId: "unknown" }, { hardenSsh: 1 }, { applyFirewall: "no" },
      { includePmtu: null }, { locale: "fr" }]) {
      await api(ui, "tune-vps", { conn: vpsConn, ...fields }, 400);
    }
    await api(ui, "tune-router", { conn: routerConn, routerProfileId: "generic-1g" }, 400);
    await api(ui, "tune-dual", { vpsConn }, 400);
    await api(ui, "rollback-dual", {}, 400);
    for (const mock of Object.values(deps)) expect(mock).not.toHaveBeenCalled();
  });

  it("previews VPS tuning without execution even if optional SSH inspection fails", async () => {
    const probeHost = vi.fn(async () => report);
    const executeRemoteScript = vi.fn();
    const ui = await listen({
      probeHost, inspectRemoteViaSsh: async conn => { throw new Error(conn.password); }, executeRemoteScript
    });
    const result = await api(ui, "tune-vps", {
      conn: vpsConn, dryRun: true, profileId: "generic-4g", bandwidthMbps: 50, clientOs: "linux",
      openPorts: [443], hardenSsh: true, applyFirewall: true, includePmtu: true, locale: "zh"
    });
    expect(result).toMatchObject({
      ok: true, dryRun: true, beforePlan: {
        profile: { id: "generic-4g" }, bandwidthMbps: 50, sshClient: { user: "dev", clientOs: "linux" }
      }, bundle: { safety: { passed: true } }
    });
    expect(result.bundle.sshConfig).toContain("客户端系统");
    expect(result.bundle.applyScript).toContain("PasswordAuthentication no");
    expect(result.bundle.applyScript).toContain("ensure_accept -p tcp --dport 443");
    expect(probeHost).toHaveBeenCalledExactlyOnceWith({ host: report.host, port: 22, count: 8, includePmtu: true });
    expect(executeRemoteScript).not.toHaveBeenCalled();
  });

  it("executes the generated VPS script then returns the complete before/after comparison", async () => {
    const order: string[] = [];
    let script = "";
    const ui = await listen({
      verifyPostTuningConnectivity: async () => { order.push("verify"); return verification(); },
      probeHost: async () => { order.push("probe"); return report; },
      inspectRemoteViaSsh: async () => {
        order.push("inspect");
        return { swapMb: script ? 2048 : 0, congestionControl: script ? "bbr" : "cubic" };
      },
      executeRemoteScript: async (conn, input, opts) => {
        order.push(conn.host + " " + opts?.shell);
        script = input;
        return { ...exec, stdout: "echo " + conn.password, password: conn.password };
      }
    });
    const result = await api(ui, "tune-vps", { conn: vpsConn });
    expect(order).toEqual(["probe", "inspect", report.host + " bash", "verify", "probe", "inspect"]);
    expect(result.ok).toBe(true);
    expect(script === result.bundle.applyScript).toBe(true);
    expect(result.exec.stdout).toBe("echo [REDACTED]");
    expect(result.beforePlan.probe.remote.swapMb).toBe(0);
    expect(result.afterPlan.probe.remote.swapMb).toBe(2048);
    expect(result.comparison).toEqual(buildTuningComparison({
      mode: "vps-only", beforeVps: result.beforePlan, afterVps: result.afterPlan,
      connectivity: verification(),
      backups: { vpsBackupDir: exec.backupDir }, timestamp: result.comparison.timestamp
    }));
  });

  it("returns failed execution diagnostics safely without making a second VPS probe", async () => {
    const probeHost = vi.fn(async () => report);
    const ui = await listen({
      probeHost, inspectRemoteViaSsh: async () => ({}),
      executeRemoteScript: async conn => ({
        ...exec, ok: false, exitCode: 1, stderr: "failure " + conn.password, error: "failed " + conn.password
      })
    });
    const result = await api(ui, "tune-vps", { conn: vpsConn, dryRun: false });
    expect(result).toMatchObject({ ok: false, exec: { ok: false, stderr: "failure [REDACTED]" }, error: "failed [REDACTED]" });
    expect(result.beforePlan).toBeDefined();
    expect(result.bundle).toBeDefined();
    expect(result.comparison).toBeUndefined();
    expect(probeHost).toHaveBeenCalledOnce();
  });

  it("preserves generated scripts and comparison keys when the credential overlaps ordinary text", async () => {
    let executed = "";
    const ui = await listen({
      verifyPostTuningConnectivity: async () => verification(),
      probeHost: async () => report, inspectRemoteViaSsh: async () => ({}),
      executeRemoteScript: async (conn, script) => {
        executed = script;
        return { ...exec, stdout: conn.password ?? "" };
      }
    });
    const conn = { ...vpsConn, password: String.fromCharCode(97) };
    const data = await api(ui, "tune-vps", { conn });
    expect(data.exec.stdout).toBe("[REDACTED]");
    expect(data.comparison.mode).toBe("vps-only");
    expect(data.bundle.applyScript === executed).toBe(true);
  });

  it("previews router changes, executes sh, and compares independently inspected snapshots", async () => {
    let applied = false;
    const actions: string[] = [];
    const ui = await listen({
      verifyPostTuningConnectivity: async () => { actions.push("verify"); return verification(); },
      inspectRouterViaSsh: async () => {
        actions.push("inspect");
        return applied ? { ...router, rpFilter: 0, mtuFixEnabled: true } : router;
      },
      executeRemoteScript: async (conn, input, opts) => {
        actions.push(conn.host + " " + opts?.shell);
        applied = input === preview.routerBundle.routerApplyScript;
        return { ...exec, backupDir: "/backup/router" };
      }
    });
    const request = { conn: routerConn, routerProfileId: "openwrt-arm-side" };
    const preview = await api(ui, "tune-router", { ...request, dryRun: true });
    expect(preview).toMatchObject({ dryRun: true, beforeRouter: { profile: { id: request.routerProfileId } } });
    expect(actions).toEqual(["inspect"]);
    const result = await api(ui, "tune-router", request);
    expect(actions).toEqual(["inspect", "inspect", "router.invalid sh", "verify", "inspect"]);
    expect(result.ok).toBe(true);
    expect(result.comparison.routerResolvedCount).toBeGreaterThan(0);
    expect(result.comparison).toEqual(buildTuningComparison({
      mode: "router-only", beforeRouter: result.beforeRouter, afterRouter: result.afterRouter,
      connectivity: verification(),
      backups: { routerBackupDir: "/backup/router" }, timestamp: result.comparison.timestamp
    }));
  });

  it("applies dual-sync in router then VPS order, measures both again and reports both backups", async () => {
    const order: string[] = [];
    const scripts: string[] = [];
    const ui = await listen({
      verifyPostTuningConnectivity: async () => { order.push("verify"); return verification(); },
      probeHost: async () => { order.push("probe"); return report; },
      inspectRemoteViaSsh: async () => { order.push("vps"); return { swapMb: scripts.length ? 2048 : 0 }; },
      inspectRouterViaSsh: async () => { order.push("router"); return { ...router, mtuFixEnabled: !!scripts.length }; },
      executeRemoteScript: async (conn, script, opts) => {
        order.push(conn.host + " " + opts?.shell);
        scripts.push(script);
        return { ...exec, backupDir: "/backup/" + opts?.shell, stderr: vpsConn.password + routerConn.password };
      }
    });
    const request = { vpsConn, routerConn, profileId: "generic-4g", routerProfileId: "openwrt-arm-side",
      bandwidthMbps: 75, openPorts: [443], applyFirewall: false, locale: "en" };
    const preview = await api(ui, "tune-dual", { ...request, dryRun: true });
    expect(preview).toMatchObject({ ok: true, dryRun: true, beforeDual: { mode: "dual-sync",
      vps: { bandwidthMbps: 75, profile: { id: "generic-4g" } }, router: { profile: { id: "openwrt-arm-side" } } },
      dualBundle: { safety: { passed: true } } });
    expect(preview.dualBundle.vps.applyScript).not.toContain("ensure_accept -p tcp --dport 443");
    expect(order.splice(0)).toEqual(["probe", "vps", "router"]);
    const result = await api(ui, "tune-dual", request);
    expect(order).toEqual(["probe", "vps", "router", "router.invalid sh", report.host + " bash",
      "verify", "probe", "vps", "router"]);
    expect(result.ok).toBe(true);
    expect(scripts).toEqual([result.dualBundle.router.routerApplyScript, result.dualBundle.vps.applyScript]);
    expect(result.comparison).toEqual(buildTuningComparison({
      mode: "dual-sync", beforeVps: result.beforeDual.vps, afterVps: result.afterDual.vps,
      connectivity: verification(),
      beforeRouter: result.beforeDual.router, afterRouter: result.afterDual.router,
      backups: { vpsBackupDir: "/backup/bash", routerBackupDir: "/backup/sh" }, timestamp: result.comparison.timestamp
    }));
  });

  it.each(["tune-vps", "tune-dual"])("returns HTTP 200 and scrubbed comparisons on success and recovery for %s", async path => {
    const request = path === "tune-vps" ? { conn: vpsConn } : { vpsConn, routerConn };
    for (const failed of [undefined, "internet"] as const) {
      const ui = await listen({
        probeHost: async () => report,
        inspectRemoteViaSsh: async () => ({ congestionControl: "cubic" }),
        inspectRouterViaSsh: async () => router,
        executeRemoteScript: async conn => ({ ...exec, stdout: conn.password ?? "" }),
        verifyPostTuningConnectivity: async options => {
          const detail = [options.vpsConn?.password, options.routerConn?.password].filter(Boolean).join(" ");
          return verification(failed, detail);
        }
      });
      const result = await api(ui, path, request, 200);
      expect(result.ok).toBe(!failed);
      expect(result.comparison.deliveryStatus).toBe(failed ? "rolled-back-on-check-failure" : "verified-delivered");
      expect(result.comparison.beforeIssues.length).toBeGreaterThan(0);
      expect(result.comparison.connectivity).toEqual(result.connectivity);
      const redacted = path === "tune-vps" ? "[REDACTED]" : "[REDACTED] [REDACTED]";
      expect(result.connectivity).toMatchObject({
        allPassed: !failed, intranetPassed: true, internetPassed: !failed,
        checks: [{ detail: redacted }, { detailZh: redacted, passed: !failed }]
      });
      if (failed) {
        expect(result).toMatchObject({ autoRolledBack: true, rollbackSucceeded: true,
          connectivity: { autoRolledBack: true, rollbackSucceeded: true } });
        expect(result.error).toBe(result.connectivity.summaryText);
      }
    }
  });

  it("uses clean rollback scripts for single or selected dual targets without inspection", async () => {
    const calls: Array<[string, string, string | undefined]> = [];
    const deps = { probeHost: vi.fn(), inspectRemoteViaSsh: vi.fn(), inspectRouterViaSsh: vi.fn() };
    const ui = await listen({
      ...deps,
      executeRemoteScript: async (conn: SshConnectionInput, script, opts) => {
        calls.push([conn.host, script, opts?.shell]);
        return { ...exec, ok: conn.host === report.host, stdout: "echo " + conn.password };
      }
    });
    const vps = await api(ui, "rollback-vps", { conn: vpsConn, profileId: "generic-4g" });
    expect(vps).toMatchObject({ ok: true, exec: { ok: true } });
    const gateway = await api(ui, "rollback-router", { conn: routerConn, routerProfileId: "openwrt-arm-side" });
    expect(gateway).toMatchObject({ ok: false, exec: { ok: false } });
    const both = await api(ui, "rollback-dual", { vpsConn, routerConn });
    expect(both).toMatchObject({ ok: false, vpsExec: { ok: true }, routerExec: { ok: false } });
    const one = await api(ui, "rollback-dual", { vpsConn });
    expect(one.ok).toBe(true);
    expect(one.routerExec).toBeUndefined();
    const other = await api(ui, "rollback-dual", { routerConn });
    expect(other.ok).toBe(false);
    expect(other.vpsExec).toBeUndefined();
    expect(calls).toHaveLength(6);
    for (const [host, script, shell] of calls) {
      expect(script).toContain("$BACKUP_ROOT/latest");
      expect(script).toContain(host === report.host ? "/var/backups/vps-smooth" : "/etc/vps-smooth-backup");
      expect(shell).toBe(host === report.host ? "bash" : "sh");
    }
    for (const mock of Object.values(deps)) expect(mock).not.toHaveBeenCalled();
  });

  it("retains execution and backup information if the router becomes unreachable after apply", async () => {
    const ui = await listen({
      verifyPostTuningConnectivity: async () => verification(),
      inspectRouterViaSsh: vi.fn().mockResolvedValueOnce(router).mockRejectedValueOnce(new Error(routerConn.password)),
      executeRemoteScript: async () => exec
    });
    const result = await api(ui, "tune-router", { conn: routerConn });
    expect(result).toMatchObject({ ok: true, exec, comparisonError: expect.any(String) });
    expect(result.connectivity).toEqual(verification());
    expect(result.comparison).toBeUndefined();
  });

  it("rejects non-loopback listeners, foreign Host and missing or wrong origins", async () => {
    for (const host of ["0.0.0.0", "::", "127.0.0.2", "localhost.invalid"]) {
      await expect(listen({ host })).rejects.toThrow(/loopback/i);
    }
    const probeHost = vi.fn(async () => report);
    const pickLocalKeyFile = vi.fn();
    const resetKnownHostKey = vi.fn();
    const ui = await listen({ probeHost, pickLocalKeyFile, resetKnownHostKey });
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(ui.url, { headers: { Host: "evil.example:" + ui.port } }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
    for (const origin of [null, "null", "https://evil.example", "https://127.0.0.1:" + ui.port,
      "http://localhost:" + ui.port,
      "http://localhost:" + (ui.port + 1), "http://127.0.0.1:" + ui.port + "/"]) {
      for (const path of [...routes, "/other"]) {
        const response = await post(ui, path, { host: "127.0.0.1" }, origin);
        expect(response.status).toBe(403);
      }
    }
    expect(probeHost).not.toHaveBeenCalled();
    expect(pickLocalKeyFile).not.toHaveBeenCalled();
    expect(resetKnownHostKey).not.toHaveBeenCalled();
  });

  it("requires an allowed Host even when the Origin matches and accepts the exact localhost pair", async () => {
    const pickLocalKeyFile = vi.fn();
    const resetKnownHostKey = vi.fn();
    const ui = await listen({ inspectRouterViaSsh: async () => router, pickLocalKeyFile, resetKnownHostKey });
    function send(path: string, host: string) {
      return new Promise<number | undefined>((resolve, reject) => {
        const req = request(new URL(path, ui.url), { method: "POST", headers: { Host: host, Origin: "http://" + host } }, res => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("error", reject);
        req.end(JSON.stringify({ host: "node.invalid" }));
      });
    }
    for (const path of routes) expect(await send(path, "localhost.invalid:" + ui.port)).toBe(403);
    expect(pickLocalKeyFile).not.toHaveBeenCalled();
    expect(resetKnownHostKey).not.toHaveBeenCalled();
    expect(await send("/api/inspect-router", "localhost:" + ui.port)).toBe(200);
  });

  it("rejects malformed fields before probing and does not disclose operation errors", async () => {
    const probeHost = vi.fn(async () => { throw new Error("internal diagnostics"); });
    const ui = await listen({ probeHost });
    for (const data of [null, [], {}, { host: "-bad" }, { host: "ok", count: 0 }, { host: "ok", count: "8" },
      { host: "ok", port: true }, { host: "ok", includePmtu: 1 }, { host: "ok", label: "a\nb" },
      { host: "ok", family: 3 }]) {
      expect((await post(ui, "/api/probe", data)).status).toBe(400);
    }
    const invalid = await fetch(ui.url + "api/probe", {
      method: "POST", headers: { Origin: new URL(ui.url).origin }, body: "{"
    });
    expect(invalid.status).toBe(400);
    expect(probeHost).not.toHaveBeenCalled();
    const failed = await post(ui, "/api/probe", { host: "localhost" });
    expect(failed.status).toBe(400);
    expect(await failed.json()).toEqual({ ok: false, error: expect.not.stringContaining("internal diagnostics") });
  });

  it("enforces 64 KiB for fixed-length and chunked bodies without resetting the connection", async () => {
    const probeHost = vi.fn(async () => report);
    const ui = await listen({ probeHost });
    const body = JSON.stringify({ host: "localhost" }).padEnd(65536);
    const headers = { Origin: new URL(ui.url).origin, "Content-Type": "application/json" };
    const url = ui.url + "api/probe";
    expect((await fetch(url, { method: "POST", headers, body })).status).toBe(200);
    for (const path of [...routes, "/api/unknown"]) {
      expect((await fetch(new URL(path, ui.url), { method: "POST", headers, body: body + " " })).status).toBe(413);
    }
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(url, { method: "POST", headers }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.write(body);
      req.end(" ");
    });
    expect(status).toBe(413);
    expect(probeHost).toHaveBeenCalledOnce();
    expect((await fetch(ui.url + "api/health")).status).toBe(200);
  });
});
