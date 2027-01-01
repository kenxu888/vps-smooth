import type { ConnectivityVerificationReport, TuningComparisonReport, TuningMode } from "@vps-smooth/core";
import type { ComparisonResult, State } from "./state.js";
import { button, deliveryWarning, escape, finding, heading, icon, severityLabel, type Icon, type T } from "./ui.js";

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

function deliveryBanner(report: ComparisonResult, t: T) {
  const banner = (tone: string, symbol: Icon, label: string) =>
    `<div class="row delivery badge ${tone}">${icon(symbol)}${label}</div>`;
  const warning = deliveryWarning(report, t);
  if (warning) return banner("warning", "help", warning);
  switch (report.deliveryStatus) {
    case "verified-delivered":
      return banner("good", "shield", t("内/外网双检通过 · 已安全交付", "Intranet & Internet verified · Delivered safely"));
    case "rolled-back-on-check-failure":
      return banner("warning", "reset", t("内/外网验收未通过 · 已自动回滚保护", "Connectivity check failed · Auto-rolled back"));
    case "rollback-failed":
      return banner("error", "cross", t("内/外网验收未通过 · 自动回滚失败（请检查备份）", "Connectivity check failed · Auto-rollback failed"));
    case "offline-demo":
      return banner("info", "spark", t("离线演练 · 内/外网双检验收示例", "Offline demo · Verification preview"));
  }
}

function verification(report: ConnectivityVerificationReport, t: T) {
  const result = (passed: boolean) => passed ? t("通过", "Passed") : t("未通过", "Failed");
  return `<div class="two verification">${(["intranet", "internet"] as const).map(scope => {
    const lan = scope === "intranet";
    const passed = lan ? report.intranetPassed : report.internetPassed;
    const title = lan ? t("内网连通验收", "Intranet Verification") : t("外网连通验收", "Internet Verification");
    const checks = report.checks.filter(check => check.scope === scope);
    return `<section class="reason" data-scope="${scope}">
      <div class="row spread"><h3 class="row">${icon(lan ? "network" : "globe")}${title}</h3>
        <span class="badge ${passed ? "good" : "error"}">${result(passed)}</span></div>
      <ul>${checks.map(check => {
        const detail = t(check.detailZh ?? check.detail ?? "", check.detail ?? check.detailZh ?? "");
        return `<li>
          <span class="${check.passed ? "teal" : "red"}" role="img" aria-label="${result(check.passed)}">${icon(check.passed ? "check" : "cross")}</span>
          <strong>${escape(t(check.labelZh, check.label))}</strong>
          ${check.latencyMs != null ? `<small>${escape(check.latencyMs)} ms</small>` : ""}
          ${detail ? `<p>${escape(detail)}</p>` : ""}
        </li>`;
      }).join("")}</ul>
      ${checks.length ? "" : `<p>${t("未返回检查项", "No checks reported")}</p>`}
    </section>`;
  }).join("")}</div>`;
}

function beforeIssues(report: TuningComparisonReport, t: T) {
  const issues = report.beforeIssues ?? [];
  return `<section class="beforeIssues">
    <h3 class="row">${icon("list")}${t("优调前发现的问题", "Issues detected before tuning")}<small>${issues.length}</small></h3>
    ${issues.length ? `<ul class="reason">${issues.map(({ source, finding: f, status }) => {
      const resolved = status === "resolved";
      return `<li>
        <div class="row">
          <span class="badge neutral">${source === "vps" ? "VPS" : t("旁软路由", "Router")}</span>
          <span class="badge ${escape(f.severity)}">${severityLabel(t, f.severity)}</span>
          <small>${escape(f.ruleId)}</small>
          <strong>${escape(t(f.titleZh, f.title))}</strong>
          <span class="badge ${resolved ? "good" : "warning"}">${resolved ? t("已修复", "Resolved") : t("仍需关注", "Remaining")}</span>
        </div>
        <p>${escape(t(f.messageZh, f.message))}</p>
      </li>`;
    }).join("")}</ul>` : `<p>${t("报告中未列出优调前的问题。", "No pre-tuning issues listed in this report.")}</p>`}
  </section>`;
}

function comparisonBody(s: State, t: T) {
  const r = s.result!;
  const delta = (r.scoreDelta > 0 ? "+" : "") + r.scoreDelta;
  const tone = r.scoreDelta > 0 ? "good" : r.scoreDelta < 0 ? "error" : "neutral";
  const paths = [r.backups.vpsBackupDir, r.backups.routerBackupDir, r.backups.sshConfigBackup].filter(Boolean);
  return `${deliveryBanner(r, t)}
  ${r.connectivity ? verification(r.connectivity, t) : ""}
  <div class="scoreHero">
    <div class="row score"><strong>${escape(r.beforeScore)}</strong> → <strong>${escape(r.afterScore)}</strong>
      <span class="badge ${tone}">${escape(delta)} ${t("分", "pts")}</span></div>
    <div class="row grades"><span class="badge neutral">${escape(r.beforeGrade)}</span> →
      <span class="badge ${tone}">${escape(r.afterGrade)}</span></div>
    <div class="resolved">${icon("check")}${t("已解决", "Resolved")} ${r.vpsResolvedCount + r.routerResolvedCount}
      <small>${t("剩余", "Remaining")} ${r.remainingFindings.length}</small></div>
  </div>
  ${beforeIssues(r, t)}
  <h3 class="row">${icon("diff")}${t("优调前后指标", "Before & after metrics")}</h3>
  ${metrics(r, t)}
  ${paths.length ? `<div class="backups"><b class="row">${icon("folder")}${t("备份路径", "Backup paths")}</b>
    ${paths.map(path => `<code>${escape(path)}</code>`).join("")}</div>` : ""}`;
}

function reportActions(t: T) {
  return button("copy-summary", t("复制完整报告", "Copy full report"), "copy") +
    button("export-report", t("导出报告 .md", "Export report .md"), "download");
}

export function fullComparison(s: State, t: T) {
  const r = s.result!;
  return `<div class="panels">
    <section class="glass panel">
      ${heading("diff", modeName(r.mode, t), `<div class="row">${reportActions(t)}
        ${button("reset-diff", t("切换到手动对比", "Compare files"), "diff")}</div>`)}
      <p>${s.local ? t("本地复测", "Local re-probe") : t("离线演练", "Offline simulation")} · ${escape(r.timestamp)}</p>
      ${comparisonBody(s, t)}
    </section>
    <div class="two">${[r.resolvedFindings, r.remainingFindings].map((list, i) =>
      `<section class="glass panel">${heading("list", (i ? t("剩余问题", "Remaining findings") : t("已解决的问题", "Resolved findings")) + `<small>${list.length}</small>`)}
        ${list.map(f => finding(s, f)).join("") || `<p>${t("无", "None")}</p>`}</section>`).join("")}</div>
  </div>`;
}

function sheet(title: string, body: string, actions: string, meta = "") {
  return `<dialog class="glass sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
    <div class="row sheetHead">
      <h2 id="sheet-title" tabindex="-1">${title}</h2>${meta}
    </div>
    <div class="sheetBody" tabindex="0">${body}</div>
    <div class="row sheetActions">${actions}</div>
    <div role="status" id="dialog-notice"></div>
  </dialog>`;
}

function guide(t: T) {
  return `<div class="two guide">
    <section class="reason">
      <h3 class="row">${icon("terminal")}${t("三种认证方式怎么选", "Choosing SSH Authentication")}</h3>
      <ul>
        <li><b>${t("本机免密（SSH Agent）", "SSH Agent")}</b> · ${t("已配置 ssh-agent 或 ~/.ssh 密钥时，直接复用，无需输入密码。", "Reuse keys from ssh-agent or ~/.ssh without entering a password.")}</li>
        <li><b>${t("私钥文件", "Key file")}</b> · ${t("使用甲骨文云（OCI）时，填写本机 .key 或 .pem 文件的路径。", "For OCI, enter the local path to your .key or .pem file.")}</li>
        <li><b>${t("密码", "Password")}</b> · ${t("输入 VPS 或 OpenWrt 密码。仅保存在内存中，不写入磁盘。", "Enter your VPS or OpenWrt password. It stays in memory and is never saved to disk.")}</li>
      </ul>
    </section>
    <section class="reason">
      <h3 class="row">${icon("layers")}${t("三种优调模式", "Three Tuning Modes")}</h3>
      <ul>
        <li><b>${t("仅调 VPS", "VPS only")}</b> · ${t("只调整云服务器的网络参数。", "Tune the server’s network settings.")}</li>
        <li><b>${t("仅调旁·软路由", "Router only")}</b> · ${t("适用于 OpenWrt、ImmortalWrt 或 Linux 网关。", "Tune an OpenWrt, ImmortalWrt or Linux gateway.")}</li>
        <li><b>${t("VPS + 旁软路由双向优调", "VPS + Router sync")}</b> · ${t("两端都可管理时，协同调整 MTU、队列和保活时间。", "Align MTU, queuing and keepalive settings when you manage both devices.")}</li>
      </ul>
    </section>
    <section class="reason">
      <h3 class="row">${icon("shield")}${t("五步安全优调与内/外网双检验收", "5-Step Safe Workflow & Intranet/Internet Verification")}</h3>
      <ol>
        <li>${t("选择「一键实测」，记录当前链路和设备状态。", "Select Probe now to record baseline measurements.")}</li>
        <li>${t("预览 Dry-Run，核对设备、参数和脚本，此时尚未写入。", "Review the dry run. Check the targets, settings and scripts before any changes.")}</li>
        <li>${t("确认执行一键优调。", "Confirm tuning to apply the changes.")}</li>
        <li>${t("自动检测内网与外网，两项均通过才交付。任一项异常会触发自动回滚，请核对回滚结果。", "Delivery requires both intranet and internet checks to pass. Any failure triggers automatic rollback. Check the result.")}</li>
        <li>${t("查看优调前后完整对比报告，可复制或导出为 Markdown。", "Review the full before and after report, then copy or export it as Markdown.")}</li>
      </ol>
    </section>
    <section class="reason">
      <h3 class="row">${icon("reset")}${t("常见提示与一键回滚", "Tips & Instant Rollback")}</h3>
      <ul>
        <li>${t("先在 OpenWrt 开启 SSH，确认本机能从内网连接管理端口。", "Enable SSH on OpenWrt and check access from your LAN.")}</li>
        <li>${t("甲骨文云可能屏蔽 ICMP，ping 超时时可再检查 SSH 端口。", "Oracle Cloud may block ICMP. If ping times out, check the SSH port.")}</li>
        <li>${t("如需恢复备份，可随时选择「一键远程回滚」，完成后重新实测。", "Use Remote rollback at any time to restore the backup, then probe again.")}</li>
      </ul>
    </section>
  </div>`;
}

export function dialog(s: State, t: T) {
  if (s.showHelp) return sheet(t("VPS Smooth 使用说明", "VPS Smooth User Guide"), guide(t),
    button("close-dialog", t("关闭", "Close"), "check", "primary"));
  const preview = s.preview;
  if (!preview && !(s.showResult && s.result)) return "";
  const badge = modeName(preview ? s.mode : s.result!.mode, t);
  const source = preview ? t("尚未写入", "No changes yet") :
    s.local ? t("自动复测", "Auto re-probe") : t("离线演练", "Offline simulation");
  const meta = `<span class="badge">${badge}</span><small>${source}</small>`;
  if (preview) {
    const body = `<p>${t("确认后将在以下设备执行脚本，并自动复测。", "Confirm to run these scripts on the listed devices and re-probe.")}</p>
      ${preview.scripts.map(({ name, content, target, settings }) =>
        `<article class="script">
          <h3 class="row">${icon("terminal")}${escape(target)}</h3>
          ${settings.length ? `<div class="settings">${settings.map(line => `<code>${escape(line)}</code>`).join("")}</div>` : ""}
          <details${settings.length ? "" : " open"}><summary>${escape(name)} · ${t("查看完整执行脚本", "Review full script")}</summary>
            <div class="code"><pre tabindex="0"><code>${escape(content)}</code></pre></div>
          </details>
        </article>`).join("")}`;
    return sheet(t("优调预览 · Dry-Run", "Tuning preview · Dry run"), body,
      button("close-dialog", t("取消", "Cancel"), "check") +
      button("confirm", t("确认执行优调", "Confirm tuning"), "spark", "primary"), meta);
  }
  const actions = button("full-comparison", t("查看完整调优对比", "Full comparison"), "diff") +
    reportActions(t) + button("rollback", t("不满意？一键回滚", "Undo tuning"), "reset", "undo") +
    button("close-dialog", t("完成关闭", "Done"), "check", "primary");
  return sheet(t("优调前后对比", "Before & after tuning"), comparisonBody(s, t), actions, meta);
}
