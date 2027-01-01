import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PRESET_SCENARIOS, ROUTER_PRESETS, analyzeDualSyncPlan, buildTuningComparison, type TuningMode } from "@vps-smooth/core";
import { generateDualOptimizationBundle } from "@vps-smooth/generator";

const dist = new URL("../dist/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, dist), "utf8");
beforeAll(() => {
  execFileSync(process.execPath, ["scripts/build.mjs"], { cwd: new URL("../", import.meta.url) });
});

describe("static distribution", () => {
  it("ships only the four self-contained files with relative URLs and strict CSP", () => {
    expect(readdirSync(dist).sort()).toEqual([".nojekyll", "app.js", "index.html", "styles.css"]);
    const html = read("index.html");
    const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
    expect(html).toContain(`http-equiv="Content-Security-Policy" content="${csp}"`);
    expect(html).toContain('lang="zh" data-theme="light"');
    expect(html).toContain("<title>VPS Smooth v1.0.0</title>");
    expect(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version).toBe("1.0.0");
    expect(html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g)).toEqual(['<script src="./app.js" defer></script>']);
    expect(html).toContain('href="./styles.css"');
    expect(html).not.toContain("vps-smooth-bootstrap");
    expect(html).toContain('href="https://github.com/kenxu888/vps-smooth"');
    expect(html).toContain('href="https://linux.do/"');
    expect(html).toContain("LINUX DO");
    expect(html).not.toMatch(/(?:src|href)="(?:https?:)?\/\/(?!linux\.do\/|github\.com\/)/);
    expect(read("app.js")).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
    expect(html).toContain("100% 浏览器本地离线计算 · 零数据上传");
    expect(html + read("app.js")).not.toMatch(/\sstyle\s*=|<style\b|\son(?:load|click|change|error)\s*=/i);
  });

  it("uses system fonts, native selects, responsive glass and both themes", () => {
    const css = read("styles.css");
    expect(css).not.toMatch(/@import|@font-face|url\(/);
    expect(css).toMatch(/select\s*\{[^}]*line-height:\s*normal/);
    expect(css).not.toMatch(/\bselect\s*\{[^}]*display:\s*block/);
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain("backdrop-filter: blur");
    expect(css).toContain("@media (max-width: 620px)");
  });

  it.each([false, true])("mounts the bundled app and toggles theme and language (local=%s)", async local => {
    const handlers: Record<string, (event: unknown) => Promise<void>> = {};
    const app = {
      innerHTML: "", querySelector: () => null,
      addEventListener(type: string, handler: (event: unknown) => Promise<void>) { handlers[type] = handler; }
    };
    const documentElement = { lang: local ? "en" : "zh", dataset: { theme: "light" } };
    const mode = { textContent: "" };
    const elements: Record<string, unknown> = { app, mode, notice: {} };
    if (local) elements["vps-smooth-bootstrap"] = {
      textContent: JSON.stringify({ mode: "local", defaultOs: "linux", apiBase: "", preloadedReports: [] })
    };
    const document = { documentElement, getElementById: (id: string) => elements[id] ?? null };
    const fetch = vi.fn();
    runInNewContext(read("app.js"), { document, fetch, navigator: { language: local ? "en-US" : "zh-CN" }, window: { addEventListener() {} } });
    expect(app.innerHTML).toContain(local ? "Live Probe Ready" : "本地离线模式");
    expect(mode.textContent).toBe(local ? "Local probe engine connected" : "100% 浏览器本地离线计算 · 零数据上传");
    const click = (action: string) => handlers.click!({ target: { closest: () => ({ dataset: { action } }) } });
    await click("theme");
    expect(documentElement.dataset.theme).toBe("dark");
    await click("locale");
    expect(documentElement.lang).toBe(local ? "zh" : "en");
    expect(app.innerHTML).toContain(local ? "一键实测" : "Offline Mode");
    expect(app.innerHTML).not.toMatch(/\sstyle=|<script/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

function mountBundle(local: boolean, mode: TuningMode, language = "en-US") {
  const handlers: Record<string, (event: unknown) => Promise<void>> = {};
  const showModal = vi.fn();
  const app = {
    innerHTML: "",
    querySelector(selector: string) {
      if (selector === "dialog" && this.innerHTML.includes("<dialog")) return { showModal, addEventListener() {} };
      return null;
    },
    querySelectorAll: () => [],
    addEventListener(type: string, handler: (event: unknown) => Promise<void>) { handlers[type] = handler; }
  };
  const pair = PRESET_SCENARIOS.find(p => p.id === "oci-before-after")!.reports;
  const [beforeDual, afterDual] = pair.map((probe, i) => analyzeDualSyncPlan({
    mode, probe, routerSnapshot: ROUTER_PRESETS[i]!.snapshot
  }));
  const dualBundle = generateDualOptimizationBundle(beforeDual!);
  const comparison = buildTuningComparison({
    mode, beforeVps: beforeDual!.vps, afterVps: afterDual!.vps,
    beforeRouter: beforeDual!.router, afterRouter: afterDual!.router,
    backups: {
      ...(beforeDual!.vps && { vpsBackupDir: "/var/backups/vps-smooth/check" }),
      ...(beforeDual!.router && { routerBackupDir: "/etc/vps-smooth-backup/check" })
    }
  });
  const reply = mode === "dual-sync" ? { beforeDual, afterDual, dualBundle } : mode === "vps-only" ?
    { beforePlan: beforeDual!.vps, afterPlan: afterDual!.vps, bundle: dualBundle.vps } :
    { beforeRouter: beforeDual!.router, afterRouter: afterDual!.router, routerBundle: dualBundle.router };
  const fetch = vi.fn(async (path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (path.includes("rollback")) return Response.json({ ok: true });
    return Response.json({ ok: true, ...reply, ...(body.dryRun ? { dryRun: true } : { comparison }) });
  });
  const elements: Record<string, unknown> = { app, mode: {}, notice: {} };
  if (local) elements["vps-smooth-bootstrap"] = {
    textContent: JSON.stringify({ mode: "local", apiBase: "", defaultLocale: "zh", defaultOs: "linux", preloadedReports: [pair[0]] })
  };
  const documentElement = { lang: "zh", dataset: {} };
  const document = { documentElement, getElementById: (id: string) => elements[id] ?? null };
  const writeText = vi.fn();
  const navigator = { language, languages: [language], clipboard: { writeText } };
  const window = { addEventListener() {}, scrollTo() {}, setTimeout() {} };
  class Input {
    validity = { valid: true };
    constructor(readonly name: string, readonly value: string, readonly type: string, readonly device: string) {}
    closest() { return { dataset: { device: this.device } }; }
  }
  runInNewContext(read("app.js"), { document, navigator, window, fetch, HTMLInputElement: Input, clearTimeout() {} });
  const click = (dataset: Record<string, string>, device?: string) =>
    handlers.click!({ target: { closest: () => ({ dataset, closest: () => ({ dataset: { device } }) }) } });
  return {
    app, fetch, click, documentElement, writeText, showModal, comparison, dualBundle,
    action: (action: string) => click({ action }),
    input: (device: string, name: string, value: string, type = "text") =>
      handlers.input!({ target: new Input(name, value, type, device) }),
    escape: () => handlers.keydown!({ key: "Escape", preventDefault() {} })
  };
}

describe("bundled one-click workflow", () => {
  it("cancels a preview without executing and clears password memory on target or auth change", async () => {
    const { click, action, input, escape, fetch, app } = mountBundle(true, "vps-only");
    await click({ auth: "password" }, "vps");
    await input("vps", "", crypto.randomUUID(), "password");
    await action("preview");
    expect(app.innerHTML).toContain("net.ipv4.tcp_mtu_probing");
    await escape();
    expect(app.innerHTML).not.toContain("<dialog");
    expect(fetch).toHaveBeenCalledOnce();
    await input("vps", "host", "changed.example.invalid");
    await action("preview");
    expect(fetch).toHaveBeenCalledOnce();
    await input("vps", "", crypto.randomUUID(), "password");
    await click({ auth: "agent" }, "vps");
    await click({ auth: "password" }, "vps");
    await action("preview");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(["zh-CN", "en-US"])("detects %s, switches modes and runs the offline dialog without fetch", async language => {
    const { app, documentElement, fetch, click, action, escape, showModal, writeText } = mountBundle(false, "dual-sync", language);
    const zh = language.startsWith("zh");
    expect(documentElement.lang).toBe(zh ? "zh" : "en");
    await action("locale");
    expect(documentElement.lang).toBe(zh ? "en" : "zh");
    await click({ view: "server" });
    await click({ mode: "router-only" });
    expect(app.innerHTML).not.toContain("data-profile=");
    await click({ routerProfile: "linux-gateway" });
    expect(app.innerHTML).toContain('data-router-profile="linux-gateway" aria-pressed="true"');
    await click({ mode: "dual-sync" });
    for (const tab of ["routerApplyScript", "routerRollbackScript", "dualAuditPlanMarkdown"]) {
      await click({ tab });
      expect(app.innerHTML).toContain(`data-tab="${tab}" aria-pressed="true"`);
    }
    await action("simulate");
    expect(showModal).toHaveBeenCalledOnce();
    for (const item of ['role="dialog"', 'aria-modal="true"', "P50 RTT", "P95 RTT", "conntrack",
      "/var/backups/vps-smooth/demo", "/etc/vps-smooth-backup/demo"]) expect(app.innerHTML).toContain(item);
    expect(app.innerHTML).not.toMatch(/\sstyle=|<script/);
    await action("copy-summary");
    expect(writeText).toHaveBeenCalledOnce();
    await escape();
    expect(app.innerHTML).not.toContain("<dialog");
    await action("simulate");
    await action("close-dialog");
    expect(app.innerHTML).not.toContain("<dialog");
    await action("simulate");
    await action("full-comparison");
    expect(app.innerHTML).toContain('data-view-name="diff"');
    expect(app.innerHTML).toContain('data-metric="routerQdisc"');
    expect(app.innerHTML).not.toContain("<dialog");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["vps-only", "router-only", "dual-sync"] as const)("previews, confirms, compares and rolls back %s", async mode => {
    const { app, click, action, input, documentElement, fetch, comparison, dualBundle, showModal, writeText } = mountBundle(true, mode);
    expect(documentElement.lang).toBe("zh");
    expect(app.innerHTML).toContain("v1.0.0");
    if (mode === "dual-sync") await click({ view: "server" });
    await click({ mode });
    const vps = mode !== "router-only", router = mode !== "vps-only";
    const memoryOnly = crypto.randomUUID();
    if (router) {
      await input("router", "host", "router.example.invalid");
      await click({ auth: "password" }, "router");
      await input("router", "", memoryOnly, "password");
    }
    await action("preview");
    expect(fetch).toHaveBeenCalledOnce();
    expect(app.innerHTML.includes(memoryOnly)).toBe(false);
    expect(app.innerHTML).toContain("Dry-Run");
    expect(app.innerHTML).not.toContain('class="scoreHero"');
    for (const script of [dualBundle.vps?.applyScript, dualBundle.router?.routerApplyScript]) {
      if (script) expect(app.innerHTML).toContain(script.split("\n")[0]);
    }
    await action("confirm");
    expect(showModal).toHaveBeenCalledTimes(2);
    const sheet = app.innerHTML.slice(app.innerHTML.indexOf("<dialog"));
    expect(sheet).toContain('role="dialog" aria-modal="true"');
    expect(sheet).toContain(`<strong>${comparison.beforeScore}</strong> → <strong>${comparison.afterScore}</strong>`);
    expect(sheet).toContain(`+${comparison.scoreDelta} 分`);
    expect(sheet).toContain("已解决");
    for (const m of comparison.metrics.slice(1)) expect(sheet).toContain(`data-metric="${m.key}"`);
    for (const path of Object.values(comparison.backups)) expect(sheet).toContain(path);
    expect(sheet.includes(memoryOnly)).toBe(false);
    await action("copy-summary");
    expect(writeText).toHaveBeenCalledWith(comparison.summaryTextZh);
    await action("rollback");
    expect(app.innerHTML).not.toContain("<dialog");
    const suffix = mode.split("-")[0];
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([`/api/tune-${suffix}`, `/api/tune-${suffix}`, `/api/rollback-${suffix}`]);
    const bodies = fetch.mock.calls.map(([, options]) => {
      expect(options.method).toBe("POST");
      expect(options.redirect).toBe("error");
      const body = JSON.parse(String(options.body));
      if (router) {
        const conn = mode === "dual-sync" ? body.routerConn : body.conn;
        expect(conn.password === memoryOnly).toBe(true);
        delete conn.password;
      }
      return body;
    });
    const vpsConn = { host: "seoul-amd.example.invalid", port: 22, user: "ubuntu", authMode: "agent" };
    const routerConn = { host: "router.example.invalid", port: 22, user: "root", authMode: "password" };
    const base = { locale: "zh", ...(mode === "dual-sync" ? { vpsConn, routerConn } : { conn: vps ? vpsConn : routerConn }) };
    const params = {
      ...base, ...(router && { routerProfileId: "openwrt-arm-side" }),
      ...(vps && { profileId: "oci-amd-micro", bandwidthMbps: expect.any(Number), clientOs: "linux", openPorts: [],
        hardenSsh: false, applyFirewall: true, includePmtu: false })
    };
    expect(bodies[0]).toEqual({ ...params, dryRun: true });
    expect(bodies[1]).toEqual({ ...params, dryRun: false });
    expect(bodies[2]).toEqual(mode === "dual-sync" ? base :
      { ...base, ...(vps ? { profileId: params.profileId } : { routerProfileId: params.routerProfileId }) });
  });
});
