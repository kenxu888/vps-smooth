import type { AuditFinding } from "@vps-smooth/core";
import { dialog, fullComparison } from "./dialogs.js";
import { audit } from "./audit.js";
import { compareChart } from "./charts.js";
import { serverView, sshView } from "./config.js";
import { comparison, difference, views, type State } from "./state.js";
import {
  activeClass, button, dropzone, escape, field, finding, heading, icon, num, translate, type Icon, type T
} from "./ui.js";

export const WEB_VERSION = "1.0.1";

function compareView(s: State, t: T) {
  const { rankings, verdict, verdictZh, best } = comparison(s);
  const sample = s.reports.length === 1 || s.source === "preset";
  return `<div class="panels">
    ${s.local ? `<section class="glass panel">
      ${heading("network", t("多节点实测", "Probe multiple nodes"))}
      <div class="targets">
        <label class="field">${t("每行一个目标，最多 12 个", "One target per line, up to 12")}
          <textarea name="targets" rows="3" placeholder="seoul=198.51.100.10:22&#10;tokyo=198.51.100.20:22" spellcheck="false">${escape(s.targets)}</textarea>
        </label>
        ${field("count", t("采样次数", "Samples"), s.count, { min: 1, max: 30 })}
        ${button("probe-many", s.busy === "probe-many" ? t("实测中…", "Probing…") : t("并发实测", "Probe together"), "pulse", "primary", !!s.busy)}
      </div>
    </section>` : ""}
    <section class="glass panel">
      ${heading("chart", t("多节点横评", "Multi-Node") + (sample ? `<span class="badge">${t("预设模拟", "Preset")}</span>` : ""),
        `<div class="row legend"><span class="blue">P50</span><span class="purple">P95</span></div>`)}
      <p>${escape(t(verdictZh, verdict))}</p>
      ${compareChart(rankings)}
    </section>
    <div class="three">${rankings.map(({ rank, label, host, summary: m }) => `<article class="glass panel rank">
      <div class="row spread"><span class="badge ${rank === best?.rank ? "good" : ""}">Rank #${rank}</span><b>${m.score}/100 · ${m.grade}</b></div>
      <h2>${escape(label || host)}</h2>${label ? `<small>${escape(host)}</small>` : ""}
      <p>P50 ${num(m.effectiveRttMs, " ms")} · P95 ${num(m.p95RttMs, " ms")} · ${t("丢包", "Loss")} ${num(m.lossRate * 100, "%")}</p>
      ${button("choose-" + rank, t("选用此节点优化", "Optimize this node"), "arrow", best?.rank === rank ? "primary" : "")}
    </article>`).join("")}</div>
  </div>`;
}

function diffView(s: State, t: T) {
  if (s.result) return fullComparison(s, t);
  const d = difference(s);
  const { summary: a } = d.before, { summary: b } = d.after;
  const delta = (value: number | undefined, unit = "", higher = false) => {
    const tone = value === undefined || !value ? "" : (value > 0) === higher ? "teal" : "red";
    return `<strong class="${tone}">${value && value > 0 ? "+" : ""}${num(value, unit)}</strong>`;
  };
  const metric = (label: string, before?: number, after?: number, change?: number, unit = " ms", diffUnit = unit) =>
    `<article class="reason"><h3>${label}</h3>${delta(change, diffUnit)}<small>${num(before, unit)} → ${num(after, unit)}</small></article>`;
  const list = (title: string, items: AuditFinding[]) =>
    `<section class="glass panel">${heading("list", title + `<small>${items.length}</small>`)}
      ${items.map(f => finding(s, f)).join("") || `<p class="empty">${t("无", "None")}</p>`}</section>`;
  return `<div class="panels">
    <section class="glass panel diff">
      ${heading("diff", t("调优对比", "Before & After"), button("reset-diff", t("恢复示例", "Reset example"), "reset"))}
      <div class="diffInputs">
        ${dropzone(t, "before", t("优化前", "Base") + " · " + escape(s.before.host))}
        <div class="delta">${delta(d.scoreDelta, "", true)}<span>${t("评分", "Score")} ${a.score} → ${b.score}</span></div>
        ${dropzone(t, "after", t("优化后", "Head") + " · " + escape(s.after.host))}
      </div>
      <div class="three">${metric("RTT", a.effectiveRttMs, b.effectiveRttMs, d.rttDeltaMs)}
        ${metric(t("抖动", "Jitter"), a.jitterMs, b.jitterMs, d.jitterDeltaMs)}
        ${metric(t("丢包率", "Loss"), a.lossRate * 100, b.lossRate * 100, d.lossDelta * 100, "%", t(" 个百分点", " pp"))}
      </div>
    </section>
    <div class="two">${list(t("已解决的问题", "Resolved findings"), d.resolvedFindings)}
      ${list(t("剩余问题", "Remaining findings"), d.after.findings)}</div>
  </div>`;
}

export function modeText(s: State) {
  const t = translate(s.locale);
  return s.local ? t("本地实测引擎已连接", "Local probe engine connected") :
    t("100% 浏览器本地离线计算 · 零数据上传", "100% offline in your browser · No data uploaded");
}

export function render(s: State) {
  const t = translate(s.locale);
  const labels = {
    probe: t("链路体检", "Link Audit"), ssh: t("SSH 丝滑配置", "SSH Client"), server: t("双端优调", "Server & Router"),
    compare: t("多节点横评", "Multi-Node"), diff: t("调优对比", "Before & After")
  };
  const icons: Icon[] = ["pulse", "terminal", "server", "chart", "diff"];
  const compactLabels = [t("体检", "Audit"), "SSH", t("双端优调", "Tuning"), t("横评", "Nodes"), t("对比", "Diff")];
  const content = { probe: audit, ssh: sshView, server: serverView, compare: compareView, diff: diffView };
  const light = s.theme === "light";
  const theme = light ? t("深海蓝宝石", "Dark Sapphire") : t("浅色珠光", "Light Pearlescent");
  const help = t("使用说明", "User Guide");
  return `<header class="glass dock row"${s.busy ? " inert" : ""}>
    <div class="brand row"><span class="logo">${icon("pulse")}</span>VPS Smooth<small>v${WEB_VERSION}</small></div>
    <nav class="row" aria-label="${t("工作台", "Workbench")}">
      ${views.map((view, i) => `<button class="row${activeClass(s.view === view)}" data-view="${view}"
        aria-label="${labels[view]}" ${s.view === view ? 'aria-current="page"' : ""}>${icon(icons[i]!)}
        <span>${labels[view]}</span><span class="compact">${compactLabels[i]}</span></button>`).join("")}
    </nav>
    <div class="tools row">
      <span class="status ${s.local ? "good" : ""}">${s.local ? t("本地实测已连接", "Live Probe Ready") : t("本地离线模式", "Offline Mode")}</span>
      <button class="round" data-action="help" title="${help}" aria-label="${help}" aria-haspopup="dialog">${icon("help")}</button>
      <button class="lang row" data-action="locale" aria-label="${t("Switch to English", "切换至中文")}">${icon("globe")}${t("EN", "中")}</button>
      <button class="round" data-action="theme" title="${theme}" aria-label="${theme}">${icon(light ? "moon" : "sun")}</button>
    </div>
  </header>
  <main data-view-name="${s.view}" aria-label="${labels[s.view]}"${s.busy ? ' inert aria-busy="true"' : ""}>${content[s.view](s, t)}</main>
  ${dialog(s, t)}`;
}
