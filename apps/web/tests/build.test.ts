import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  PRESET_SCENARIOS, ROUTER_PRESETS, analyzeDualSyncPlan, buildTuningComparison,
  evaluateConnectivityVerification, formatTuningComparisonMarkdown, type TuningMode
} from "@vps-smooth/core";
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
    expect(html).toContain("<title>VPS Smooth v1.0.2</title>");
    expect(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version).toBe("1.0.2");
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
    expect(css).toMatch(/\.connError\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;/);
    expect(css).toMatch(/\.connError \.btn\s*\{[^}]*max-width:\s*100%/);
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
  const focus = vi.fn();
  const updates = {
    vps: { innerHTML: "", remove: vi.fn() },
    router: { innerHTML: "", remove: vi.fn() }
  };
  const app = {
    innerHTML: "",
    querySelector(selector: string) {
      if (selector === "dialog" && this.innerHTML.includes("<dialog")) return { showModal, addEventListener() {} };
      if (selector === "#sheet-title" || selector === '[data-action="help"]') return { focus: () => focus(selector) };
      for (const device of ["vps", "router"] as const) {
        if (selector === `[data-device="${device}"]`) return {
          querySelector: (part: string) => [".connectionActions", ".deviceSpecs, .connError"].includes(part) ? updates[device] : null
        };
      }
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
    connectivity: evaluateConnectivityVerification([
      { id: "lan", scope: "intranet", target: "gateway", label: "Gateway", labelZh: "内网网关", passed: true, latencyMs: 0 },
      { id: "wan", scope: "internet", target: "example.com", label: "Public DNS", labelZh: "公网解析", passed: true, latencyMs: 14 }
    ]),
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
  const notice = { textContent: "" };
  const elements: Record<string, unknown> = { app, mode: {}, notice };
  if (local) elements["vps-smooth-bootstrap"] = {
    textContent: JSON.stringify({ mode: "local", apiBase: "", defaultLocale: "zh", defaultOs: "linux", preloadedReports: [pair[0]] })
  };
  const documentElement = { lang: "zh", dataset: {} };
  const link = { href: "", download: "", click: vi.fn() };
  const createObjectURL = vi.fn((_blob: Blob) => "blob:report");
  const document = { documentElement, getElementById: (id: string) => elements[id] ?? null, createElement: () => link };
  const writeText = vi.fn();
  const navigator = { language, languages: [language], clipboard: { writeText } };
  const window = { addEventListener() {}, scrollTo() {}, setTimeout() {} };
  class Input {
    validity = { valid: true };
    constructor(readonly name: string, public value: string, readonly type: string, readonly device: string) {}
    closest() { return { dataset: { device: this.device } }; }
  }
  runInNewContext(read("app.js"), {
    document, navigator, window, fetch, HTMLInputElement: Input, HTMLSelectElement: class {}, clearTimeout() {},
    Blob, URL: { createObjectURL, revokeObjectURL() {} }, setTimeout: window.setTimeout
  });
  const click = (dataset: Record<string, string>, device?: string) =>
    handlers.click!({ target: { closest: () => ({ dataset, closest: () => ({ dataset: { device } }) }) } });
  return {
    app, fetch, click, documentElement, writeText, showModal, comparison, dualBundle, focus, link, createObjectURL, updates, notice,
    action: (action: string) => click({ action }),
    input: (device: string, name: string, value: string, type = "text", event = "input") => {
      const target = new Input(name, value, type, device);
      handlers[event]!({ target });
      return target;
    },
    enter: (target: Input, isComposing = false) => handlers.keydown!({ key: "Enter", target, isComposing, preventDefault() {} }),
    escape: () => handlers.keydown!({ key: "Escape", preventDefault() {} })
  };
}

describe("bundled device connections", () => {
  function card(html: string, device: string) {
    return html.split(`data-device="${device}"`)[1]!.split("</article>")[0]!;
  }

  it.each([
    ["router", "zh", "/api/inspect-router"], ["vps", "zh", "/api/inspect"],
    ["router", "en", "/api/inspect-router"], ["vps", "en", "/api/inspect"]
  ])("clears only the %s host key and reconnects in one click (%s)", async (device, locale, inspect) => {
    const { app, fetch, click, input, action, notice } = mountBundle(true, "dual-sync");
    await click({ mode: "dual-sync" });
    const zh = locale === "zh";
    if (!zh) {
      await action("locale");
      await action("theme");
    }
    const host = device + ".example.invalid";
    const port = device === "vps" ? 2022 : 2222;
    input(device, "host", ` ${host} `);
    input(device, "port", String(port), "number");
    await click({ auth: "password" }, device);
    const ephemeral = crypto.randomUUID();
    input(device, "password", ephemeral, "password");
    fetch.mockResolvedValueOnce(Response.json({ ok: false, errorCode: "host-key-changed", error: ephemeral }, { status: 409 }));
    await action("connect-" + device);
    const failed = card(app.innerHTML, device);
    const other = device === "router" ? "vps" : "router";
    const untouched = card(app.innerHTML, other);
    const retry = "reset-host-key-" + device;
    expect(failed).toContain('class="connError error"');
    expect(failed).toContain(`data-action="${retry}"`);
    expect(failed).toContain(zh ? "清除旧指纹并重连" : "Reset host key & retry");
    expect(untouched).not.toContain("reset-host-key-");
    expect(app.innerHTML.includes(ephemeral)).toBe(false);
    expect(app.innerHTML).not.toMatch(/\sstyle\s*=|<style\b|<script\b|\son\w+=/i);

    fetch.mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: true, snapshot: { cpuModel: "Intel N100", ramMb: 4096 } }));
    const pending = action(retry);
    expect(app.innerHTML).toContain('aria-busy="true"');
    await action(retry);
    await pending;
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      [inspect, "POST"], ["/api/reset-host-key", "POST"], [inspect, "POST"]
    ]);
    expect(JSON.parse(String(fetch.mock.calls[1]![1].body))).toEqual({ host, port });
    expect(fetch.mock.calls[2]![1].body === fetch.mock.calls[0]![1].body).toBe(true);
    expect(JSON.parse(String(fetch.mock.calls[2]![1].body)).password === ephemeral).toBe(true);
    const connected = card(app.innerHTML, device);
    expect(connected).toContain("connBadge good");
    expect(connected).toContain(zh ? "已连接" : "Connected");
    expect(connected).not.toContain("connError");
    expect(connected).toContain('class="deviceSpecs"');
    expect(connected.match(/class="specTile"/g)).toHaveLength(6);
    expect(connected).toContain("Intel N100");
    expect(card(app.innerHTML, other)).toBe(untouched);
    expect(notice.textContent).toBe(zh ? "旧指纹已清理，连接成功" : "Host key updated and connected");
    expect(app.innerHTML.includes(ephemeral)).toBe(false);
    expect(app.innerHTML).not.toMatch(/\sstyle\s*=|<style\b|<script\b|\son\w+=/i);
  });

  it("keeps the reset action on reset failure and shows the new diagnosis if the retry fails", async () => {
    const { app, fetch, action, notice } = mountBundle(true, "vps-only");
    fetch.mockResolvedValueOnce(Response.json({ ok: false, errorCode: "host-key-changed" }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: false, errorCode: "auth-failed" }));
    await action("connect-vps");
    await action("reset-host-key-vps");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(notice.textContent).toContain("旧指纹清理失败");
    expect(card(app.innerHTML, "vps")).toContain('data-action="reset-host-key-vps"');
    await action("reset-host-key-vps");
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(notice.textContent).toContain("旧指纹已清理，重连失败");
    const failed = card(app.innerHTML, "vps");
    expect(failed).toContain("SSH 身份验证被拒绝");
    expect(failed).not.toMatch(/reset-host-key-|deviceSpecs/);
    expect(app.innerHTML).not.toContain('aria-busy="true"');
  });

  it("allows overlapping logins on different cards and discards a response after editing its target", async () => {
    const { app, click, input, action, fetch } = mountBundle(true, "dual-sync");
    await click({ mode: "dual-sync" });
    input("router", "host", "192.168.1.1");
    let finish!: (response: Response) => void;
    fetch.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
    const pending = action("connect-vps");
    await action("connect-vps");
    fetch.mockResolvedValueOnce(Response.json({ ok: true, snapshot: { distro: "OpenWrt" } }));
    await action("connect-router");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/inspect", "/api/inspect-router"]);
    expect(card(app.innerHTML, "vps")).toContain("连接中…");
    expect(card(app.innerHTML, "router")).toContain("已连接");
    input("vps", "host", "next.example.invalid");
    finish(Response.json({ ok: true, snapshot: { hostname: "old-target" } }));
    await pending;
    await action("theme");
    expect(card(app.innerHTML, "router")).toContain("已连接");
    expect(card(app.innerHTML, "vps")).toContain("未连接");
    expect(app.innerHTML).not.toContain("old-target");
  });

  it("browses for a local file, cleans pasted paths, and connects a VPS with the selected path", async () => {
    const { app, click, input, action, fetch, updates } = mountBundle(true, "dual-sync");
    await click({ mode: "dual-sync" });
    for (const device of ["vps", "router"]) {
      const initial = card(app.innerHTML, device);
      expect(initial).toContain("未连接");
      expect(initial).toContain("连接登录");
      expect(initial).toContain(`data-action="connect-${device}"`);
    }
    await click({ os: "windows" });
    await click({ auth: "key" }, "vps");
    const key = card(app.innerHTML, "vps");
    expect(key).toContain("例如 C:\\Users\\你的名字\\Downloads\\oci.key");
    expect(key).toContain("浏览…");
    expect(key).toContain("复制文件地址");
    expect(key).toContain('data-action="pick-key-vps"');
    expect(card(app.innerHTML, "router")).not.toContain("浏览…");
    const path = "C:\\Local Files\\oci.key";
    expect(input("vps", "keyPath", '"' + path + '"').value).toBe(path);
    expect(input("vps", "keyPath", "'~/.ssh/local.pem'", "text", "change").value).toBe("~/.ssh/local.pem");
    fetch.mockResolvedValueOnce(Response.json({ ok: true, path: ' "' + path + '" ' }));
    await action("pick-key-vps");
    const [url, options] = fetch.mock.calls[0]!;
    expect([url, options.method, JSON.parse(String(options.body))]).toEqual(["/api/pick-key", "POST", { locale: "zh", device: "vps" }]);
    expect(card(app.innerHTML, "vps")).toContain(`value="${path}"`);
    input("vps", "host", "node.example.invalid");
    input("vps", "port", "2202", "number");
    input("vps", "user", "ubuntu");
    fetch.mockResolvedValueOnce(Response.json({ ok: true, snapshot: {
      distro: "Ubuntu 24.04", kernel: "6.8.0", uptimeSec: 3600, cpuModel: "Ampere Altra", cpuCores: 4,
      ramUsedMb: 1434, ramMb: 24576, swapUsedMb: 512, swapMb: 1024, diskUsedGb: 8, diskTotalGb: 40,
      netIface: "ens3", linkSpeedMbps: 1000, linkDuplex: "full", sshDaemon: "openssh"
    } }));
    const task = action("connect-vps");
    expect(card(app.innerHTML, "vps")).toContain("连接中…");
    expect(card(app.innerHTML, "router")).toContain("未连接");
    await task;
    const [inspect, request] = fetch.mock.calls[1]!;
    expect([inspect, request.method]).toEqual(["/api/inspect", "POST"]);
    expect(JSON.parse(String(request.body))).toEqual({
      host: "node.example.invalid", port: 2202, user: "ubuntu", authMode: "key", keyPath: path
    });
    const vps = card(app.innerHTML, "vps");
    for (const value of ["已连接", "重新连接", "设备硬件与网络参数", "Ubuntu 24.04", "6.8.0", "1 小时", "OpenSSH",
      "Ampere Altra", "4 核", "1.4 / 24.0 GiB", "0.5 / 1.0 GiB", "8.0 / 40.0 GiB · 20%",
      "ens3", "1 Gbps (1000 Mbps) · 全双工"]) expect(vps).toContain(value);
    expect(vps.match(/<progress\b/g)).toHaveLength(3);
    expect(vps).not.toMatch(/\sstyle\s*=|<style\b|<script\b|\son\w+=/i);
    fetch.mockResolvedValueOnce(Response.json({ ok: true, canceled: true }));
    await action("pick-key-vps");
    expect(card(app.innerHTML, "vps")).toContain(`value="${path}"`);
    expect(card(app.innerHTML, "vps")).toContain("已连接");
    input("vps", "host", "next.example.invalid");
    expect(updates.vps.innerHTML).toContain("未连接");
    expect(updates.vps.remove).toHaveBeenCalledOnce();
    expect(updates.router.remove).not.toHaveBeenCalled();
    await action("theme");
    expect(card(app.innerHTML, "vps")).not.toContain("deviceSpecs");
  });

  it("inspects the router independently, displays OpenWrt counters, and scopes failures to the VPS", async () => {
    const { app, fetch, click, input, action, updates } = mountBundle(true, "dual-sync");
    await click({ mode: "dual-sync" });
    await click({ auth: "key" }, "router");
    input("router", "host", "192.168.1.1");
    fetch.mockResolvedValueOnce(Response.json({ ok: true, path: "'~/.ssh/router.pem'" }));
    await action("pick-key-router");
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({ locale: "zh", device: "router" });
    fetch.mockResolvedValueOnce(Response.json({ ok: true, snapshot: {
      osFamily: "openwrt", distro: "OpenWrt 24.10", cpuModel: "Intel N100", sshDaemon: "dropbear",
      overlayAvailMb: 268, linkSpeedMbps: 2500, linkDuplex: "full", netIface: "br-lan",
      conntrackCount: 237, conntrackMax: 131072, firewallBackend: "fw4-nftables"
    } }));
    await action("connect-router");
    const [url, request] = fetch.mock.calls[1]!;
    expect([url, request.method]).toEqual(["/api/inspect-router", "POST"]);
    expect(JSON.parse(String(request.body))).toEqual({
      host: "192.168.1.1", port: 22, user: "root", authMode: "key", keyPath: "~/.ssh/router.pem"
    });
    const router = card(app.innerHTML, "router");
    for (const value of ["已连接", "OpenWrt 24.10", "Intel N100", "Dropbear", "/overlay", "268 MiB",
      "2.5 Gbps (2500 Mbps)", "conntrack", "237 / 131072", "fw4-nftables"]) expect(router).toContain(value);
    await click({ auth: "password" }, "vps");
    const ephemeral = crypto.randomUUID();
    input("vps", "", ephemeral, "password");
    fetch.mockResolvedValueOnce(Response.json({ ok: false, error: ephemeral }, { status: 400 }));
    await action("connect-vps");
    expect(JSON.parse(String(fetch.mock.calls[2]![1].body)).password === ephemeral).toBe(true);
    expect(app.innerHTML.includes(ephemeral)).toBe(false);
    const vps = card(app.innerHTML, "vps");
    expect(vps).toContain('connBadge error');
    expect(vps).toContain("登录失败");
    expect(vps).toContain('role="alert"');
    expect(vps).toContain("请检查 IP、端口、用户名");
    expect(card(app.innerHTML, "router")).toBe(router);
    expect(app.innerHTML).not.toMatch(/\sstyle\s*=|<style\b|<script\b|\son\w+=/i);
    input("vps", "", crypto.randomUUID(), "password");
    expect(updates.vps.innerHTML).toContain("未连接");
    expect(updates.vps.remove).toHaveBeenCalledOnce();
    await click({ auth: "agent" }, "router");
    expect(card(app.innerHTML, "router")).toContain("未连接");
    expect(card(app.innerHTML, "router")).not.toContain("deviceSpecs");
  });

  it.each(["host", "port", "user", "keyPath", "password"])("connects with Enter from %s and clears status on edit", async name => {
    const { app, click, fetch, input, enter, updates } = mountBundle(true, "router-only");
    await click({ mode: "router-only" });
    input("router", "host", "192.168.1.1");
    if (name === "password" || name === "keyPath") await click({ auth: name === "password" ? name : "key" }, "router");
    const values = { host: "router.example.invalid", port: "2222", user: "root", keyPath: "~/.ssh/local.pem", password: crypto.randomUUID() };
    const type = name === "password" ? name : name === "port" ? "number" : "text";
    const edit = (value: string) => input("router", name === "password" ? "" : name, value, type);
    const field = edit(values[name as keyof typeof values]);
    await enter(field, true);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(Response.json({ ok: true, snapshot: { osFamily: "openwrt" } }));
    await enter(field);
    expect(fetch.mock.calls[0]![0]).toBe("/api/inspect-router");
    expect(card(app.innerHTML, "router")).toContain("已连接");
    edit(name === "port" ? "22" : "");
    expect(updates.router.innerHTML).toContain("未连接");
    expect(updates.router.remove).toHaveBeenCalledOnce();
  });
});

describe("bundled one-click workflow", () => {
  it.each(["zh-CN", "en-US"])("opens the %s guide and restores focus on Escape or Close", async language => {
    const { app, action, showModal, escape, focus, fetch } = mountBundle(false, "vps-only", language);
    const zh = language.startsWith("zh");
    const label = zh ? "使用说明" : "User Guide";
    const dockButton = app.innerHTML.match(/<button[^>]*data-action="help"[^>]*>/)?.[0];
    expect(dockButton).toContain(`title="${label}"`);
    expect(dockButton).toContain(`aria-label="${label}"`);
    await action("help");
    expect(showModal).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenLastCalledWith("#sheet-title");
    const sheet = app.innerHTML.slice(app.innerHTML.indexOf("<dialog"));
    expect(sheet).toContain(`VPS Smooth ${label}`);
    expect(sheet.match(/<section /g)).toHaveLength(4);
    const headings = zh ? ["三种认证方式怎么选", "三种优调模式", "五步安全优调与内/外网双检验收", "常见提示与一键回滚"] :
      ["Choosing SSH Authentication", "Three Tuning Modes", "5-Step Safe Workflow & Intranet/Internet Verification", "Tips & Instant Rollback"];
    for (const text of [...headings, "ssh-agent", "~/.ssh", ".key", ".pem", "ImmortalWrt", "ICMP", 'data-action="close-dialog"']) {
      expect(sheet).toContain(text);
    }
    expect(sheet.match(/<ol>([\s\S]*?)<\/ol>/)?.[1]?.match(/<li>/g)).toHaveLength(5);
    expect(sheet).not.toMatch(/\sstyle=|<script|data-action="confirm"/);
    await escape();
    expect(app.innerHTML).not.toContain("<dialog");
    expect(focus).toHaveBeenLastCalledWith('[data-action="help"]');
    await action("help");
    await action("close-dialog");
    expect(app.innerHTML).not.toContain("<dialog");
    expect(focus).toHaveBeenLastCalledWith('[data-action="help"]');
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves device passwords and connections across mode switches and reports specific errors", async () => {
    const { app, click, action, input, fetch, notice } = mountBundle(true, "router-only");
    await click({ mode: "router-only" });
    input("router", "host", "192.168.1.252");
    await click({ auth: "password" }, "router");
    const routerSecret = crypto.randomUUID();
    input("router", "", routerSecret, "password");
    fetch.mockResolvedValueOnce(Response.json({ ok: true, snapshot: { osFamily: "openwrt", distro: "ImmortalWrt", nicDriver: "virtio_net" } }));
    await action("connect-router");
    expect(app.innerHTML).toContain("已连接");
    expect(app.innerHTML).toContain("虚拟网卡（宿主机动态分配）");

    // Switching to dual-sync and back to router-only must NOT wipe the router password.
    await click({ mode: "dual-sync" });
    await click({ mode: "router-only" });
    await action("preview");
    const previewCall = fetch.mock.calls.at(-1)!;
    expect(previewCall[0]).toBe("/api/tune-router");
    expect(JSON.parse(String(previewCall[1].body)).conn.password === routerSecret).toBe(true);
    await action("close-dialog");

    // Missing password on VPS shows an actionable message rather than the generic toast.
    await click({ mode: "vps-only" });
    await click({ auth: "password" }, "vps");
    await action("preview");
    expect(notice.textContent).toContain("密码未输入或已清空");

    // Missing key path shows key guidance.
    await click({ auth: "key" }, "vps");
    await action("preview");
    expect(notice.textContent).toContain("私钥完整路径");

    // SSH ApiError during preview surfaces the exact localized SSH diagnosis.
    await click({ auth: "agent" }, "vps");
    fetch.mockResolvedValueOnce(Response.json({ ok: false, errorCode: "auth-failed", error: "denied" }, { status: 502 }));
    await action("preview");
    expect(notice.textContent).toContain("SSH 身份验证被拒绝");
  });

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

  it.each(["zh", "en"] as const)("copies and downloads identical full %s Markdown in both comparison views", async locale => {
    const { app, action, comparison, writeText, link, createObjectURL } = mountBundle(true, "vps-only");
    if (locale === "en") await action("locale");
    await action("preview");
    await action("confirm");
    const markdown = formatTuningComparisonMarkdown(comparison, locale);
    for (const page of ["modal", "full"]) {
      if (page === "full") await action("full-comparison");
      const html = page === "modal" ? app.innerHTML.slice(app.innerHTML.indexOf("<dialog")) : app.innerHTML;
      for (const text of locale === "zh" ? ["内/外网双检通过 · 已安全交付", "内网连通验收", "外网连通验收", "复制完整报告", "导出报告 .md"] :
        ["Intranet & Internet verified · Delivered safely", "Intranet Verification", "Internet Verification", "Copy full report", "Export report .md"]) {
        expect(html).toContain(text);
      }
      expect(html).toContain("0 ms");
      expect(html).toContain('data-action="copy-summary"');
      expect(html).toContain('data-action="export-report"');
      await action("copy-summary");
      expect(writeText).toHaveBeenLastCalledWith(markdown);
      await action("export-report");
      expect(link.download).toBe("vps-smooth-report.md");
      expect(link.href).toBe("blob:report");
      expect(await createObjectURL.mock.lastCall![0].text()).toBe(markdown);
    }
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(link.click).toHaveBeenCalledTimes(2);
  });

  it.each(["vps-only", "router-only", "dual-sync"] as const)("opens the failed %s verification report after automatic rollback", async mode => {
    const { app, click, action, input, fetch, comparison, showModal, writeText } = mountBundle(true, mode);
    await click({ mode });
    if (mode !== "vps-only") await input("router", "host", "router.example.invalid");
    await action("preview");
    const connectivity = evaluateConnectivityVerification([
      comparison.connectivity!.checks[0]!,
      { ...comparison.connectivity!.checks[1]!, passed: false, latencyMs: undefined, detailZh: "解析超时", detail: "Lookup timed out" }
    ], { autoRolledBack: true, rollbackSucceeded: true });
    const failed = { ...comparison, deliveryStatus: "rolled-back-on-check-failure" as const, connectivity };
    fetch.mockResolvedValueOnce(Response.json({
      ok: false, errorCode: "timeout", comparison: failed, exec: { ok: false, exitCode: 1 }
    }, { status: mode === "dual-sync" ? 409 : 200 }));
    await action("confirm");
    expect(showModal).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
    const sheet = app.innerHTML.slice(app.innerHTML.indexOf("<dialog"));
    expect(sheet).toContain("内/外网验收未通过 · 已自动回滚保护");
    expect(sheet).toContain("公网解析");
    expect(sheet).toContain("解析超时");
    expect(sheet).toContain('class="badge error">未通过');
    expect(sheet).not.toContain("已安全交付");
    await action("copy-summary");
    expect(writeText).toHaveBeenCalledWith(formatTuningComparisonMarkdown(failed, "zh"));
    await action("full-comparison");
    expect(app.innerHTML).toContain("内/外网验收未通过 · 已自动回滚保护");
    expect(app.innerHTML).toContain("解析超时");
  });

  it.each([true, false])("keeps legacy reports readable without claiming delivery after execution failure (failed=%s)", async failed => {
    const { app, action, fetch, comparison, writeText } = mountBundle(true, "vps-only");
    await action("preview");
    const legacy = {
      ...comparison, connectivity: undefined, beforeIssues: undefined,
      deliveryStatus: failed ? "verified-delivered" : undefined
    };
    fetch.mockResolvedValueOnce(Response.json({ ok: !failed, comparison: legacy }));
    await action("confirm");
    const warning = failed ? "优调执行异常" : "未提供交付状态";
    const sheet = app.innerHTML.slice(app.innerHTML.indexOf("<dialog"));
    expect(sheet).toContain(warning);
    expect(sheet).toContain("报告中未列出优调前的问题");
    expect(sheet).not.toMatch(/undefined|已安全交付|data-scope=/);
    await action("copy-summary");
    const markdown = writeText.mock.calls[0]![0];
    expect(markdown).toContain(warning);
    expect(markdown).toContain("优调前后指标对比");
    expect(markdown).not.toMatch(/undefined|已安全交付/);
  });

  it.each(["vps-only", "router-only", "dual-sync"] as const)("previews, confirms, compares and rolls back %s", async mode => {
    const { app, click, action, input, documentElement, fetch, comparison, dualBundle, showModal, writeText } = mountBundle(true, mode);
    expect(documentElement.lang).toBe("zh");
    expect(app.innerHTML).toContain("v1.0.2");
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
    expect(writeText).toHaveBeenCalledWith(formatTuningComparisonMarkdown(comparison, "zh"));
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
