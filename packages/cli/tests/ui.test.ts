import { request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSimulatedProbe } from "@vps-smooth/core";
import { defaultOs } from "../src/args.js";
import { startUiServer, type UiOptions, type UiServer } from "../src/ui.js";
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
});

function post(ui: UiServer, path: string, data: unknown, origin: string | null = new URL(ui.url).origin) {
  return fetch(new URL(path, ui.url), {
    method: "POST", headers: { "Content-Type": "application/json", ...(origin === null ? {} : { Origin: origin }) },
    body: JSON.stringify(data)
  });
}

const report = createSimulatedProbe({ host: "node.invalid", sampleCount: 2 });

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
      expect(JSON.parse(match![1]!)).toEqual({ mode: "local", apiBase: "", defaultOs: defaultOs(), preloadedReports });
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
    expect(await health.json()).toEqual({ ok: true, mode: "local", version: "0.1.0", os: defaultOs() });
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

  it("accepts both target forms, validates the full batch and inspects via the injected reader", async () => {
    const probeMany = vi.fn(async () => [report, report]);
    const inspectRemoteViaSsh = vi.fn(async () => ({ ramMb: 4096 }));
    const ui = await listen({ probeMany, inspectRemoteViaSsh });
    const targets = ["east=[::1]:2200", { host: "node.invalid", label: "west", port: 2222 }];
    const result = await post(ui, "/api/probe-many", { targets, count: 2 }, "http://localhost:" + ui.port);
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

  it("rejects non-loopback listeners, foreign Host and missing or wrong origins", async () => {
    for (const host of ["0.0.0.0", "::", "127.0.0.2", "localhost.invalid"]) {
      await expect(listen({ host })).rejects.toThrow(/loopback/i);
    }
    const probeHost = vi.fn(async () => report);
    const ui = await listen({ probeHost });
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
      "http://localhost:" + (ui.port + 1), "http://127.0.0.1:" + ui.port + "/"]) {
      for (const path of ["/api/probe", "/api/probe-many", "/api/inspect", "/other"]) {
        const response = await post(ui, path, { host: "127.0.0.1" }, origin);
        expect(response.status).toBe(403);
      }
    }
    expect(probeHost).not.toHaveBeenCalled();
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
    expect((await fetch(url, { method: "POST", headers, body: body + " " })).status).toBe(413);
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
