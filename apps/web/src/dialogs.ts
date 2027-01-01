import type { TuningComparisonReport, TuningMode } from "@vps-smooth/core";
import type { State } from "./state.js";
import { button, escape, finding, heading, icon, type T } from "./ui.js";

function modeName(mode: TuningMode, t: T) {
  if (mode === "dual-sync") return t("VPS + 旁路由双向优调", "VPS + Router sync");
  return mode === "vps-only" ? t("VPS 单端优调", "VPS tuning") : t("旁软路由单端优调", "Router tuning");
}

const technicalNames: Record<string, string> = {
  p50: "P50 RTT", p95: "P95 RTT", routerMtuFix: "mtu_fix", routerRpFilter: "rp_filter",
  routerConntrack: "conntrack", routerQdisc: "qdisc"
};

function metrics(report: TuningComparisonReport, t: T) {
  return `<table class="metrics">
    <thead><tr><th>${t("指标", "Metric")}</th><th>${t("优调前", "Before")}</th><th>${t("优调后", "After")}</th><th>${t("变化", "Change")}</th></tr></thead>
    <tbody>${report.metrics.filter(m => m.key !== "score").map(m => {
      const label = t(technicalNames[m.key] ?? m.labelZh, m.label);
      const tone = m.improved === "better" ? "good" : m.improved === "worse" ? "error" : "neutral";
      return `<tr data-metric="${escape(m.key)}">
        <th scope="row">${escape(label)}</th><td>${escape(m.before)}</td><td>${escape(m.after)}</td>
        <td><span class="badge ${tone}">${escape(m.deltaText)}</span></td>
      </tr>`;
    }).join("")}</tbody>
  </table>`;
}

function comparisonBody(s: State, t: T) {
  const r = s.result!;
  const delta = (r.scoreDelta > 0 ? "+" : "") + r.scoreDelta;
  const tone = r.scoreDelta > 0 ? "good" : r.scoreDelta < 0 ? "error" : "neutral";
  const paths = [r.backups.vpsBackupDir, r.backups.routerBackupDir, r.backups.sshConfigBackup].filter(Boolean);
  return `<div class="scoreHero">
    <div class="row score"><strong>${escape(r.beforeScore)}</strong> → <strong>${escape(r.afterScore)}</strong>
      <span class="badge ${tone}">${escape(delta)} ${t("分", "pts")}</span></div>
    <div class="row grades"><span class="badge neutral">${escape(r.beforeGrade)}</span> →
      <span class="badge ${tone}">${escape(r.afterGrade)}</span></div>
    <div class="resolved">${icon("check")}${t("已解决", "Resolved")} ${r.vpsResolvedCount + r.routerResolvedCount}
      <small>${t("剩余", "Remaining")} ${r.remainingFindings.length}</small></div>
  </div>
  ${metrics(r, t)}
  ${paths.length ? `<div class="backups"><b class="row">${icon("folder")}${t("备份路径", "Backup paths")}</b>
    ${paths.map(path => `<code>${escape(path)}</code>`).join("")}</div>` : ""}`;
}

export function fullComparison(s: State, t: T) {
  const r = s.result!;
  return `<div class="panels">
    <section class="glass panel">
      ${heading("diff", modeName(r.mode, t), button("reset-diff", t("切换到手动对比", "Compare files"), "diff"))}
      <p>${s.local ? t("本地复测", "Local re-probe") : t("离线演练", "Offline simulation")} · ${escape(r.timestamp)}</p>
      ${comparisonBody(s, t)}
      ${button("copy-summary", t("复制对比摘要", "Copy summary"), "copy")}
    </section>
    <div class="two">${[r.resolvedFindings, r.remainingFindings].map((list, i) =>
      `<section class="glass panel">${heading("list", (i ? t("剩余问题", "Remaining findings") : t("已解决的问题", "Resolved findings")) + `<small>${list.length}</small>`)}
        ${list.map(f => finding(s, f)).join("") || `<p>${t("无", "None")}</p>`}</section>`).join("")}</div>
  </div>`;
}

export function dialog(s: State, t: T) {
  const preview = s.preview;
  if (!preview && !(s.showResult && s.result)) return "";
  const title = preview ? t("优调预览 · Dry-Run", "Tuning preview · Dry run") : t("优调前后对比", "Before & after tuning");
  const badge = modeName(preview ? s.mode : s.result!.mode, t);
  const source = preview ? t("尚未写入", "No changes yet") :
    s.local ? t("自动复测", "Auto re-probe") : t("离线演练", "Offline simulation");
  const close = button("close-dialog", preview ? t("取消", "Cancel") : t("完成关闭", "Done"), "check", preview ? "" : "primary");
  return `<dialog class="glass sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
    <div class="row sheetHead">
      <h2 id="sheet-title" tabindex="-1">${title}</h2><span class="badge">${badge}</span><small>${source}</small>
    </div>
    <div class="sheetBody" tabindex="0">${preview ? `<p>${t("确认后将在以下设备执行脚本，并自动复测。", "Confirm to run these scripts on the listed devices and re-probe.")}</p>
      ${preview.scripts.map(({ name, content, target, settings }) =>
        `<article class="script">
          <h3 class="row">${icon("terminal")}${escape(target)}</h3>
          ${settings.length ? `<div class="settings">${settings.map(line => `<code>${escape(line)}</code>`).join("")}</div>` : ""}
          <details${settings.length ? "" : " open"}><summary>${escape(name)} · ${t("查看完整执行脚本", "Review full script")}</summary>
            <div class="code"><pre tabindex="0"><code>${escape(content)}</code></pre></div>
          </details>
        </article>`).join("")}` :
    comparisonBody(s, t)}</div>
    <div class="row sheetActions">
      ${preview ? close + button("confirm", t("确认执行优调", "Confirm tuning"), "spark", "primary") :
        button("full-comparison", t("查看完整调优对比", "Full comparison"), "diff") +
        button("copy-summary", t("复制对比摘要", "Copy summary"), "copy") +
        button("rollback", t("不满意？一键回滚", "Undo tuning"), "reset", "undo") + close}
    </div>
    <div role="status" id="dialog-notice"></div>
  </dialog>`;
}
