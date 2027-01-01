import type {
  AuditFinding, LinkDuplex, LinkSummary, Locale, MultiNodeComparison, OptimizationPlan, PlanDiffReport, TuningComparisonReport
} from "./types.js";

export function formatNumber(value: number | undefined, unit = "", signed = false): string {
  if (value === undefined) return "—";
  const rounded = Number(value.toFixed(2));
  return (signed && rounded > 0 ? "+" : "") + rounded + unit;
}

export function formatUptime(seconds: number | undefined, locale: Locale = "zh"): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "—";
  const zh = locale === "zh";
  if (seconds < 60) return zh ? `${Math.floor(seconds)} 秒` : `${Math.floor(seconds)}s`;

  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  const parts: string[] = [];
  if (days) parts.push(zh ? `${days} 天` : `${days}d`);
  if (hours) parts.push(zh ? `${hours} 小时` : `${hours}h`);
  if (!days && minutes) parts.push(zh ? `${minutes} 分钟` : `${minutes}m`);
  return parts.join(" ");
}

const virtualNicDriver = /^(?:virtio|vif|veth|hv_netvsc|vmxnet|ena|gve)(?:$|[_-]|\d)/i;

export function formatLinkSpeed(
  speedMbps: number | undefined, duplex: LinkDuplex | undefined, nicDriver: string | undefined, locale: Locale = "zh"
): string {
  const zh = locale === "zh";
  if (speedMbps === undefined && virtualNicDriver.test(nicDriver?.trim() ?? "")) {
    return zh ? "虚拟网卡（云平台动态分配）" : "Virtual NIC (hypervisor-managed)";
  }
  if (speedMbps === undefined || !Number.isFinite(speedMbps) || speedMbps <= 0) {
    return zh ? "未上报" : "Not reported";
  }

  let speed = `${speedMbps} Mbps`;
  if (speedMbps >= 1000) {
    const gbps = `${speedMbps / 1000} Gbps`;
    speed = speedMbps < 10000 ? `${gbps} (${speed})` : gbps;
  }
  if (duplex === "full") return speed + (zh ? " · 全双工" : " · Full duplex");
  if (duplex === "half") return speed + (zh ? " · 半双工" : " · Half duplex");
  return speed;
}

function report(locale: Locale, markdown: boolean) {
  const lines: string[] = [];
  const t = (en: string, zh: string) => locale === "zh" ? zh : en;
  const clean = (value: string) => {
    const line = value.replace(/[\u0000-\u001f\u007f]/g, " ");
    return markdown ? line.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      .replace(/[\\|`*\[\]]/g, "\\$&") : line;
  };
  function heading(text: string) {
    if (lines.length) lines.push("");
    const prefix = lines.length ? "## " : "# ";
    lines.push((markdown ? prefix : "") + clean(text));
    if (markdown) lines.push("");
  }
  function item(text: string) {
    lines.push("- " + clean(text));
  }
  function table(labels: string[], rows: string[][]) {
    const row = (values: string[]) => "| " + values.map(clean).join(" | ") + " |";
    if (markdown) {
      lines.push(row(labels), row(labels.map(() => "---")), ...rows.map(row));
    } else {
      lines.push(...rows.map(values => values.map((v, i) => labels[i] + " " + clean(v)).join(" · ")));
    }
  }
  function findings(items: AuditFinding[]) {
    if (!items.length) item(t("None", "无"));
    for (const f of items) {
      const severity = t(f.severity, { error: "错误", warning: "警告", info: "提示" }[f.severity]);
      item(`${f.ruleId} [${severity}] ${t(f.title, f.titleZh)}` + (f.evidence ? " (" + f.evidence + ")" : ""));
      lines.push("  " + clean(t(f.message, f.messageZh) + " " + t(f.recommendation, f.recommendationZh)));
    }
  }
  return { lines, t, heading, item, table, findings, finish: () => lines.join("\n") };
}

function metrics(s: LinkSummary): string[] {
  return [
    s.score + "/100 (" + s.grade + ")", formatNumber(s.effectiveRttMs, " ms"),
    formatNumber(s.p95RttMs, " ms"), formatNumber(s.jitterMs, " ms"), formatNumber(s.lossRate * 100, "%")
  ];
}

function metricLabels(locale: Locale): string[] {
  return locale === "zh" ? ["评分", "P50", "P95", "抖动", "丢包率"] : ["Score", "P50", "P95", "Jitter", "Loss"];
}

function planReport(plan: OptimizationPlan, locale: Locale, markdown: boolean): string {
  const { lines, t, heading, item, table, findings, finish } = report(locale, markdown);
  const { probe, summary: s, profile, memory: m, sshClient: ssh, firewall } = plan;
  heading("VPS Smooth · " + t("Optimization plan", "优化方案") + " · " + (probe.label ?? probe.host));
  item(`${probe.host} · TCP ${probe.port} · ${t(profile.label, profile.labelZh)} · ${plan.bandwidthMbps} Mbps`);
  const family = s.preferredFamily === "none" ? t("undetermined", "未确定") : "IPv" + s.preferredFamily;
  const mtu = probe.pmtu?.status === "measured" && probe.pmtu.mtu ? "" : t(" (assumed)", "（估计值）");
  item(t("Preferred stack", "首选地址族") + ` ${family} · MTU ${s.effectiveMtu}${mtu} · BDP ${formatNumber(s.bdpMb, " MiB")}`);
  if (markdown) {
    const target = profile.vendor === "oci" ? "OCI VPS" : "Linux VPS";
    lines.push("", "```mermaid", "flowchart LR",
      `  Client --> DualStack["Dual-Stack"] --> VPS["${target}"]`, "```", "");
  }
  table(metricLabels(locale), [metrics(s)]);
  heading(t("Audit findings", "审计结果"));
  item(t(`${s.errorCount} errors · ${s.warningCount} warnings · ${s.infoCount} notes`,
    `${s.errorCount} 个错误 · ${s.warningCount} 个警告 · ${s.infoCount} 条提示`));
  findings(plan.findings);
  heading(t("Kernel settings (sysctl)", "内核参数 (sysctl)"));
  for (const p of plan.sysctl) item(`${p.key} = ${p.value} — ${t(p.reason, p.reasonZh)}`);
  heading(t("Memory and logs", "内存与日志"));
  item(`zram ${m.zramMb} MiB · ${t("New swap file", "新增交换文件")} ${m.swapfileMb} MiB · journald SystemMaxUse=${m.journalMaxUseMb}M`);
  item(t(m.reason, m.reasonZh));
  heading(t("Firewall", "防火墙"));
  item(t("Allow TCP ports", "放行 TCP 端口") + " " + firewall.openPorts.join(", "));
  if (firewall.useSafeIptablesRule) item(t("Insert allows before REJECT.", "在 REJECT 前插入放行规则。"));
  item(t(firewall.neverFlushWarning, firewall.neverFlushWarningZh));
  heading(t("SSH client", "SSH 客户端") + " · " + ssh.clientOs);
  item(`Host ${ssh.hostAlias} · HostName ${ssh.hostName} · User ${ssh.user} · Port ${ssh.port}`);
  item(`AddressFamily ${ssh.addressFamily} · ConnectTimeout ${ssh.connectTimeout} · IPQoS ${ssh.ipQos}`);
  item(`ServerAliveInterval ${ssh.serverAliveInterval} · ServerAliveCountMax ${ssh.serverAliveCountMax} · TCPKeepAlive ${ssh.tcpKeepAlive ? "yes" : "no"}`);
  item(`Compression ${ssh.compression ? "yes" : "no"}` + (ssh.controlMaster ? ` · ControlMaster auto · ControlPersist ${ssh.controlPersist}` : ""));
  if (ssh.proxyJump) item("ProxyJump " + ssh.proxyJump);
  for (const note of ssh.notes) item(t(note.message, note.messageZh));
  return finish();
}

export function formatPlanText(plan: OptimizationPlan, locale: Locale = "en"): string {
  return planReport(plan, locale, false);
}

export function formatPlanMarkdown(plan: OptimizationPlan, locale: Locale = "en"): string {
  return planReport(plan, locale, true);
}

/** Preserve the full bilingual schema for machine consumers. */
export function formatPlanJson(plan: OptimizationPlan): string {
  return JSON.stringify(plan, null, 2);
}

function comparisonReport(comparison: MultiNodeComparison, locale: Locale, markdown: boolean): string {
  const { t, heading, item, table, finish } = report(locale, markdown);
  heading("VPS Smooth · " + t("Node ranking", "节点排名"));
  item(t(comparison.verdict, comparison.verdictZh));
  if (comparison.rankings.length) {
    heading(t("Measurements", "测量结果"));
    table([t("Rank", "排名"), t("Host", "主机"), ...metricLabels(locale)],
      comparison.rankings.map(entry => [String(entry.rank), entry.label ?? entry.host, ...metrics(entry.summary)]));
  }
  return finish();
}

export function formatComparisonText(comparison: MultiNodeComparison, locale: Locale = "en"): string {
  return comparisonReport(comparison, locale, false);
}

export function formatComparisonMarkdown(comparison: MultiNodeComparison, locale: Locale = "en"): string {
  return comparisonReport(comparison, locale, true);
}

function diffReport(diff: PlanDiffReport, locale: Locale, markdown: boolean): string {
  const { t, heading, table, findings, finish } = report(locale, markdown);
  heading("VPS Smooth · " + t("Before and after", "优化前后") + " · " + diff.after.probe.host);
  const a = metrics(diff.before.summary), b = metrics(diff.after.summary);
  const p95a = diff.before.summary.p95RttMs, p95b = diff.after.summary.p95RttMs;
  const p95Delta = p95a !== undefined && p95b !== undefined ? p95b - p95a : undefined;
  const changes = [
    formatNumber(diff.scoreDelta, "", true), formatNumber(diff.rttDeltaMs, " ms", true), formatNumber(p95Delta, " ms", true),
    formatNumber(diff.jitterDeltaMs, " ms", true), formatNumber(diff.lossDelta * 100, t(" pp", " 个百分点"), true)
  ];
  table([t("Metric", "指标"), t("Before", "优化前"), t("After", "优化后"), t("Change", "变化")],
    metricLabels(locale).map((label, i) => [label, a[i]!, b[i]!, changes[i]!]));
  heading(t("Resolved findings", "已解决问题"));
  findings(diff.resolvedFindings);
  heading(t("New findings", "新增问题"));
  findings(diff.newFindings);
  return finish();
}

export function formatDiffText(diff: PlanDiffReport, locale: Locale = "en"): string {
  return diffReport(diff, locale, false);
}

export function formatDiffMarkdown(diff: PlanDiffReport, locale: Locale = "en"): string {
  return diffReport(diff, locale, true);
}

export function formatTuningComparisonMarkdown(comparison: TuningComparisonReport, locale: Locale = "zh"): string {
  const { lines, t, heading, item, table, finish } = report(locale, true);
  const { connectivity, beforeIssues, backups } = comparison;
  const mode = {
    "vps-only": t("VPS tuning", "VPS 单端优调"),
    "router-only": t("Router tuning", "旁软路由单端优调"),
    "dual-sync": t("VPS + Router sync", "VPS + 旁软路由双向优调")
  }[comparison.mode];
  const status = {
    "verified-delivered": t("Intranet & Internet verified · Delivered safely", "内/外网双检通过 · 已安全交付"),
    "rolled-back-on-check-failure": t("Connectivity check failed · Automatically rolled back", "内/外网验收未通过 · 已自动回滚保护"),
    "rollback-failed": t("Connectivity check failed · Automatic rollback failed", "内/外网验收未通过 · 自动回滚失败（请手动检查备份）"),
    "offline-demo": t("Offline simulation report", "离线演练示例报告")
  }[comparison.deliveryStatus];
  heading(`VPS Smooth · ${t("Tuning Comparison", "优调前后对比")} · ${mode} · ${comparison.timestamp}`);
  lines.push(`> **${t("Delivery Status", "交付状态")} · ${status}**`);

  heading(t("Score and Grade", "评分与等级"));
  const before = `${comparison.beforeScore}/100 (${comparison.beforeGrade})`;
  const after = `${comparison.afterScore}/100 (${comparison.afterGrade})`;
  const resolved = comparison.resolvedFindings.length, remaining = comparison.remainingFindings.length;
  lines.push(`**${before} → ${after} (${formatNumber(comparison.scoreDelta, "", true)})**`, "");
  item(t(`${resolved} resolved · ${remaining} remaining`, `已修复 ${resolved} 项 · 仍需关注 ${remaining} 项`));

  if (connectivity) {
    heading(t("Connectivity Verification", "内外网连通性验收"));
    item(t(connectivity.summaryText, connectivity.summaryTextZh));
    lines.push("");
    table([t("Scope", "范围"), t("Check Item", "检查项"), t("Result", "结果"), t("Latency (ms)", "延迟 (ms)"), t("Detail", "详情")],
      connectivity.checks.map(check => [
        check.scope === "intranet" ? t("Intranet", "内网") : t("Internet", "外网"),
        `${t(check.label, check.labelZh)} (${check.target})`,
        check.passed === true ? t("PASS", "通过") : t("FAIL", "失败"),
        formatNumber(check.latencyMs),
        t(check.detail ?? check.detailZh ?? "—", check.detailZh ?? check.detail ?? "—")
      ]));
  }

  heading(t("Issues Detected Before Tuning", "优调前发现的问题清单"));
  if (beforeIssues.length) {
    const severity = { error: t("Error", "严重"), warning: t("Warning", "警告"), info: t("Info", "提示") };
    table([
      t("Source", "来源"), t("Severity", "严重程度"), t("Rule ID", "规则 ID"), t("Problem", "问题"),
      t("Detail", "详情"), t("Suggested Fix", "修复建议"), t("Post-Tuning Status", "优调后状态")
    ], beforeIssues.map(({ source, finding, status }) => [
      source === "vps" ? "VPS" : t("Router", "旁软路由"), severity[finding.severity], finding.ruleId,
      t(finding.title, finding.titleZh), t(finding.message, finding.messageZh),
      t(finding.recommendation, finding.recommendationZh),
      status === "resolved" ? t("Resolved", "已修复") : t("Remaining", "仍需关注")
    ]));
  } else {
    item(t("No issues were detected before tuning.", "优调前未发现问题。"));
  }

  heading(t("Before vs After Metrics", "优调前后指标对比"));
  table([t("Metric", "指标"), t("Before", "优调前"), t("After", "优调后"), t("Delta", "变化")],
    comparison.metrics.map(metric => [t(metric.label, metric.labelZh), metric.before, metric.after, metric.deltaText]));

  if (backups.sshConfigBackup || backups.vpsBackupDir || backups.routerBackupDir) {
    heading(t("Backup Paths", "备份路径"));
    if (backups.sshConfigBackup) item(t("SSH config", "SSH 配置") + " · " + backups.sshConfigBackup);
    if (backups.vpsBackupDir) item("VPS · " + backups.vpsBackupDir);
    if (backups.routerBackupDir) item(t("Router", "旁软路由") + " · " + backups.routerBackupDir);
  }
  return finish();
}
