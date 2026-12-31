import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
    expect(html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g)).toEqual(['<script src="./app.js" defer></script>']);
    expect(html).toContain('href="./styles.css"');
    expect(html).not.toContain("vps-smooth-bootstrap");
    expect(html).toContain('href="https://github.com/kenxu888/vps-smooth"');
    expect(html).toContain('href="https://linux.do/"');
    expect(html).toContain("LINUX DO");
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
    runInNewContext(read("app.js"), { document, fetch });
    expect(app.innerHTML).toContain(local ? "Live Probe Ready" : "本地离线模式");
    expect(mode.textContent).toBe(local ? "Local probe engine connected" : "100% 浏览器本地离线计算 · 零数据上传");
    const click = (action: string) => handlers.click!({ target: { closest: () => ({ dataset: { action } }) } });
    await click("theme");
    expect(documentElement.dataset.theme).toBe("dark");
    await click("locale");
    expect(documentElement.lang).toBe(local ? "zh" : "en");
    expect(app.innerHTML).toContain(local ? "开始实测" : "Offline Mode");
    expect(app.innerHTML).not.toMatch(/\sstyle=|<script/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
