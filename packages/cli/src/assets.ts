import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ClientOs, HostProbeReport, Locale } from "@vps-smooth/core";
import { CLI_VERSION } from "./args.js";
import { publicJson } from "./io.js";

const names = ["index.html", "app.js", "styles.css"] as const;
export type WebAssets = Record<typeof names[number], string>;
type Embedded = Partial<Record<keyof WebAssets, string | Uint8Array>>;

declare global {
  var __VPS_SMOOTH_WEB_ASSETS__: Embedded | undefined;
}

function webDirectories(): string[] {
  const roots = new Set<string>();
  if (typeof __dirname === "string") roots.add(resolve(__dirname, "../../.."));
  // Node ESM entry points also work when launched via a symlink outside the repo.
  const entry = process.argv[1];
  if (entry && existsSync(entry)) {
    const dir = dirname(realpathSync(entry));
    if (/[\\/]packages[\\/]cli[\\/](?:dist|src)$/.test(dir)) roots.add(resolve(dir, "../../.."));
  }
  roots.add(process.cwd());
  if (/[\\/]packages[\\/]cli$/.test(process.cwd())) roots.add(resolve(process.cwd(), "../.."));
  return Array.from(roots, root => join(root, "apps", "web", "dist"));
}

export function resolveWebAssets(): WebAssets {
  const embedded = globalThis.__VPS_SMOOTH_WEB_ASSETS__;
  const assets = {} as WebAssets;
  let directories: string[] | undefined;
  for (const name of names) {
    const value = embedded?.[name];
    if (value !== undefined) {
      assets[name] = typeof value === "string" ? value : Buffer.from(value).toString("utf8");
      continue;
    }
    directories ??= webDirectories();
    const dir = directories.find(root => names.every(file => existsSync(join(root, file))));
    assets[name] = dir ? readFileSync(join(dir, name), "utf8") : fallback[name];
  }
  return assets;
}

export function localPage(html: string, defaultOs: ClientOs, preloadedReports: readonly HostProbeReport[], lang: Locale) {
  const data = publicJson({
    mode: "local", apiBase: "", version: CLI_VERSION, defaultLocale: lang, defaultOs, preloadedReports
  }).replaceAll("<", "\\u003c");
  const bootstrap = `<script id="vps-smooth-bootstrap" type="application/json">${data}</script>`;
  const page = html.replace(/connect-src\s+'none'/gi, "connect-src 'self'")
    .replace(/(<html\b[^>]*\slang=)["'][^"']*["']/i, '$1"' + lang + '"');
  // Replacement callbacks keep dollar sequences inside imported labels literal.
  return /<\/body>/i.test(page) ? page.replace(/<\/body>/i, () => bootstrap + "</body>") : page + bootstrap;
}

// A source checkout can run before the separate web workspace has been built.
const fallback: WebAssets = {
  "index.html": `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'">
<title>VPS Smooth</title><link rel="stylesheet" href="/styles.css"><script defer src="/app.js"></script>
</head><body><main>
<h1>VPS Smooth</h1><p id="intro"></p>
<form><label><span id="target"></span><input name="host" required placeholder="127.0.0.1"></label>
<label><span id="port"></span><input name="port" type="number" min="1" max="65535" value="22" required></label>
<button></button></form>
<section aria-live="polite"><p id="status"></p><div id="reports"></div></section>
</main></body></html>`,
  "app.js": `"use strict";
const byId = id => document.getElementById(id);
const local = JSON.parse(byId("vps-smooth-bootstrap").textContent);
const zh = document.documentElement.lang === "zh";
const form = document.querySelector("form"), button = form.querySelector("button");
byId("intro").textContent = zh ? "本地工作台 · 仅探测获授权的主机" : "Local workbench · Probe only hosts you manage.";
byId("target").textContent = zh ? "主机" : "Host";
byId("port").textContent = zh ? "端口" : "Port";
button.textContent = zh ? "开始探测" : "Probe";
function show(report) {
  const details = document.createElement("details"), summary = document.createElement("summary");
  const stats = report["ipv" + report.preferredFamily];
  summary.textContent = [report.label || report.host, "TCP " + report.port, stats ?
    "IPv" + stats.family + " · " + (stats.p50Ms ?? "—") + " ms · " + stats.received + "/" + stats.sent :
    (zh ? "不可达" : "Unreachable")].join(" · ");
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify(report, null, 2);
  details.append(summary, pre);
  byId("reports").prepend(details);
}
local.preloadedReports.forEach(show);
form.addEventListener("submit", async event => {
  event.preventDefault();
  button.disabled = true;
  byId("status").textContent = zh ? "正在测量…" : "Measuring…";
  try {
    const fields = new FormData(form);
    const response = await fetch("/api/probe", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host: fields.get("host"), port: Number(fields.get("port")) })
    });
    const data = await response.json();
    if (!data.ok) throw new Error(data.error);
    show(data.report);
    byId("status").textContent = "";
  } catch (error) { byId("status").textContent = error.message; }
  finally { button.disabled = false; }
});`,
  "styles.css": `*{box-sizing:border-box}body{margin:0;color:#effaff;font:16px/1.5 system-ui,sans-serif;min-height:100vh;
background:radial-gradient(ellipse at 25% 0,#186271,transparent 60%),linear-gradient(150deg,#101c37,#321854)}
main{width:min(92%,48rem);margin:10vh auto;padding:clamp(1rem,4vw,3rem);border-radius:2rem;border:1px solid #ffffff42;
background:#ffffff10;backdrop-filter:blur(20px);box-shadow:0 24px 60px #04152652}
h1{margin:0;letter-spacing:-.04em}p{color:#c8eef0}form{display:flex;gap:.75rem;align-items:end;flex-wrap:wrap}
label:first-child{flex:1 1 13rem}input,button{display:block;font:inherit;padding:.65rem 1rem;border-radius:.85rem;
background:#10183280;color:inherit;border:1px solid #ffffff55}input{width:100%}button{background:#93f6e0;color:#06383e;
cursor:pointer;font-weight:600}button:disabled{opacity:.6}details{border-top:1px solid #ffffff40;padding:1rem 0}
summary{cursor:pointer;overflow-wrap:anywhere}pre{overflow:auto;max-height:40vh}`
};
