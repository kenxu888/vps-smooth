import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import {
  analyzeLinkAndPlan, analyzeRouterAndPlan, auditSshConfigText, auditSysctlText, formatComparisonMarkdown, formatComparisonText,
  formatLinkSpeed, formatPlanMarkdown, formatPlanText, formatTuningComparisonMarkdown, formatUptime, rankNodes, RULE_CATALOG,
  type AuditFinding, type HostProbeReport, type Locale, type OptimizationPlan, type RemoteSystemSnapshot,
  type RouterPlan, type RouterSystemSnapshot, type Severity
} from "@vps-smooth/core";
import { generateSshConfig, sanitizeAlias } from "@vps-smooth/generator";
import {
  applyLocalSshConfig, inspectRemoteViaSsh, inspectRouterViaSsh, probeHost, probeMany, removeLocalSshConfig, validateHost,
  type LocalSshConfigResult, type RemoteScriptResult
} from "@vps-smooth/probe";
import { CLI_VERSION, defaultOs, helpText, parseArgs, type FailOn, type Format, type ParsedArgs } from "./args.js";
import { parseReports, publicJson, readReportIfPresent, writeBundle, writeUtf8 } from "./io.js";
import { runTuning, type TuningResult } from "./tuning.js";
import { startUiServer, type UiDependencies } from "./ui.js";

export interface CliOverrides extends UiDependencies {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  startUiServer?: typeof startUiServer;
}

function threshold(findings: AuditFinding[], failOn: FailOn): number {
  const ranks: Record<Severity, number> = { info: 1, warning: 2, error: 3 };
  return failOn !== "none" && findings.some(f => ranks[f.severity] >= ranks[failOn]) ? 2 : 0;
}

function renderPlan(plan: OptimizationPlan, format: Format, lang: Locale): string {
  if (format === "json") return publicJson(plan, 2);
  return format === "markdown" ? formatPlanMarkdown(plan, lang) : formatPlanText(plan, lang);
}

function displayText(value: string, format: Format): string {
  const line = value.replace(/[\u0000-\u001f\u007f]/g, " ");
  return format === "markdown" ? line.replace(/[\\`*_{}[\]()<>#|]/g, "\\$&") : line;
}

function renderTelemetry(
  snapshot: RemoteSystemSnapshot | RouterSystemSnapshot, format: Format, lang: Locale,
  disk: { used?: number; total?: number; available?: number; unit: "GiB" | "MiB" }
): string[] {
  const zh = lang === "zh";
  const { cpuModel, cpuCores, uptimeSec, ramMb, ramUsedMb, swapMb, diskUsedPct,
    netIface, linkSpeedMbps, linkDuplex, nicDriver } = snapshot;
  const lines: string[] = [];
  if (cpuModel || cpuCores !== undefined) {
    const cores = cpuCores === undefined ? "" : cpuCores + (zh ? " 核" : cpuCores === 1 ? " core" : " cores");
    lines.push("- CPU · " + [cpuModel && displayText(cpuModel, format), cores].filter(Boolean).join(" · "));
  }
  if (uptimeSec !== undefined) lines.push("- " + (zh ? "运行时间" : "Uptime") + " · " + formatUptime(uptimeSec, lang));
  if (ramMb !== undefined) lines.push("- RAM · " + ramMb + " MiB");
  if (ramUsedMb !== undefined) {
    const usage = ramMb === undefined ? ramUsedMb : `${ramUsedMb}/${ramMb}`;
    lines.push("- " + (zh ? "已用内存" : "RAM used") + " · " + usage + " MiB");
  }
  if (swapMb !== undefined) lines.push("- Swap · " + swapMb + " MiB");
  if (diskUsedPct !== undefined) lines.push("- " + (zh ? "磁盘使用率" : "Disk used") + " · " + diskUsedPct + "%");
  const space: string[] = [];
  if (disk.used !== undefined) {
    const usage = disk.total === undefined ? disk.used : `${disk.used}/${disk.total}`;
    space.push(usage + " " + disk.unit + (zh ? " 已用" : " used"));
  } else if (disk.total !== undefined) {
    space.push(disk.total + " " + disk.unit + (zh ? " 总计" : " total"));
  }
  if (disk.available !== undefined) space.push(disk.available + " " + disk.unit + (zh ? " 可用" : " free"));
  if (space.length) lines.push("- " + (zh ? "磁盘" : "Disk") + " · " + space.join(" · "));
  if (netIface || linkSpeedMbps !== undefined || nicDriver) {
    const speed = formatLinkSpeed(linkSpeedMbps, linkDuplex, nicDriver, lang);
    lines.push("- " + (zh ? "网卡" : "NIC") + " · " + [netIface, speed].filter(Boolean).join(" · "));
  }
  return lines;
}

function renderRouter(plan: RouterPlan, format: Format, lang: Locale): string {
  if (format === "json") return publicJson(plan, 2);
  const zh = lang === "zh";
  const heading = format === "markdown" ? "# " : "";
  const { profile, summary, snapshot } = plan;
  return [
    heading + (zh ? "路由器调优方案" : "Router tuning plan"),
    (zh ? profile.labelZh : profile.label) + " · " + summary.score + "/100 (" + summary.grade + ")",
    [snapshot.distro, snapshot.arch, snapshot.sshDaemon].filter(Boolean).join(" · "),
    ...renderTelemetry(snapshot, format, lang, {
      used: snapshot.diskUsedMb, total: snapshot.diskTotalMb, available: snapshot.diskAvailMb, unit: "MiB"
    }),
    ...(snapshot.overlayAvailMb === undefined ? [] :
      ["- " + (zh ? "Overlay 可用" : "Overlay free") + " · " + snapshot.overlayAvailMb + " MiB"]),
    ...plan.findings.map(f => "- " + f.ruleId + " " + (zh ? f.titleZh : f.title)),
    "", heading + (zh ? "建议设置" : "Proposed settings"),
    ...plan.sysctl.map(p => "- " + p.key + " = " + p.value),
    ...plan.uciChanges.map(p => "- " + p.section + "." + p.option + " = " + p.value)
  ].join("\n");
}

function renderTuning(tuning: TuningResult, args: Extract<ParsedArgs, { command: "tune" }>): string {
  const { mode, lang, dryRun, rollback } = args;
  const result = { mode, dryRun, rollback, ...tuning };
  if (args.format === "json") return publicJson(result, 2);
  const comparison = "comparison" in result ? result.comparison : undefined;
  if (args.format === "markdown" && comparison) return formatTuningComparisonMarkdown(comparison, lang);
  const zh = lang === "zh";
  const action = rollback ? (zh ? "回滚" : "Rollback") : (zh ? "调优" : "Tuning");
  const lines = [action + " · " + mode];
  if (dryRun) {
    lines.push(zh ? "仅预览，未执行脚本。添加 --yes 执行。" : "Dry run. No scripts executed. Use --yes to proceed.");
    if ("beforePlan" in result && result.beforePlan) lines.push(renderPlan(result.beforePlan, "text", lang));
    if ("beforeRouter" in result && result.beforeRouter) lines.push(renderRouter(result.beforeRouter, "text", lang));
    if ("beforeDual" in result && result.beforeDual) {
      const { router, vps, alignment } = result.beforeDual;
      if (router) lines.push(renderRouter(router, "text", lang));
      if (vps) lines.push(renderPlan(vps, "text", lang));
      if (alignment) lines.push(zh ? alignment.rationaleZh : alignment.rationale);
    }
    if (rollback) lines.push(zh ? "从目标主机上的最新备份恢复。" : "Restore the latest backup on each target.");
    if (args.routerConn) lines.push((zh ? "路由器 " : "Router ") + args.routerConn.host);
    if (args.vpsConn) lines.push("VPS " + args.vpsConn.host);
    return lines.join("\n");
  }
  const status = (name: string, exec?: RemoteScriptResult) => {
    if (!exec) return;
    const message = exec.ok ? (zh ? "成功" : "OK") : (zh ? "失败" : "Failed") + " (" + exec.exitCode + ")";
    lines.push([name, message, exec.backupDir].filter(Boolean).join(" · "));
  };
  const router = zh ? "路由器" : "Router";
  if ("exec" in result) status(mode === "vps-only" ? "VPS" : router, result.exec);
  if ("routerExec" in result) status(router, result.routerExec);
  if ("vpsExec" in result) status("VPS", result.vpsExec);
  const restore = zh ? "自动回滚" : "Automatic rollback";
  if ("rollbackExec" in result) status(restore, result.rollbackExec);
  if ("vpsRollbackExec" in result) status(restore + " · VPS", result.vpsRollbackExec);
  if ("routerRollbackExec" in result) status(restore + " · " + router, result.routerRollbackExec);
  if (comparison) lines.push((zh ? "交付状态" : "Delivery status") + " · " + comparison.deliveryStatus);
  const connectivity = comparison?.connectivity ?? ("connectivity" in result ? result.connectivity : undefined);
  if (connectivity) {
    lines.push(zh ? connectivity.summaryTextZh : connectivity.summaryText);
    for (const check of connectivity.checks) {
      const scope = check.scope === "intranet" ? (zh ? "内网" : "Intranet") : (zh ? "外网" : "Internet");
      const latency = check.latencyMs === undefined ? "—" : Number(check.latencyMs.toFixed(2)) + " ms";
      const detail = zh ? check.detailZh ?? check.detail : check.detail ?? check.detailZh;
      lines.push([check.passed ? "PASS" : "FAIL", scope, check.target, zh ? check.labelZh : check.label,
        latency, detail].filter(Boolean).join(" · "));
    }
  }
  if (comparison) {
    lines.push("", zh ? "优调前发现的问题清单" : "Issues detected before tuning");
    if (!comparison.beforeIssues.length) lines.push(zh ? "未发现问题。" : "No issues detected.");
    for (const { source, finding, status } of comparison.beforeIssues) {
      const state = zh ? (status === "resolved" ? "已修复" : "仍需关注") : status;
      lines.push([source === "vps" ? "VPS" : router, finding.ruleId, finding.severity,
        zh ? finding.titleZh : finding.title, state].join(" · "));
    }
    lines.push("", zh ? "优调前后指标对比" : "Before vs after metrics");
    for (const metric of comparison.metrics) {
      lines.push((zh ? metric.labelZh : metric.label) + " · " + metric.before + " → " + metric.after +
        " (" + metric.deltaText + ")");
    }
    lines.push(zh ? comparison.summaryTextZh : comparison.summaryText);
  }
  if ("comparisonError" in result && result.comparisonError) {
    lines.push(zh ? "无法获取调优后的测量结果。" : result.comparisonError);
  }
  return lines.join("\n");
}

function renderLocalEdit(result: LocalSshConfigResult, lang: Locale) {
  const actions = { created: "已创建", updated: "已更新", removed: "已移除", unchanged: "未更改" };
  return [lang === "zh" ? actions[result.action] : result.action, result.alias, result.configPath].join(" · ");
}

function renderMeasurements(report: HostProbeReport, format: Format, lang: Locale): string {
  const zh = lang === "zh";
  const lines = [(format === "markdown" ? "## " : "") + (zh ? "探测详情" : "Probe details"), ""];
  for (const stack of [report.ipv4, report.ipv6]) {
    if (!stack) continue;
    const rtt = stack.p50Ms === undefined ? "" : " · P50 " + Number(stack.p50Ms.toFixed(2)) + " ms";
    lines.push("- IPv" + stack.family + " · " + stack.received + "/" + stack.sent + (zh ? " 次 TCP 连接成功" : " TCP connects") + rtt);
  }
  if (report.sshBanner) {
    const ok = report.sshBanner.reachable;
    const status = zh ? (ok ? "已收到" : "未收到") : (ok ? "received" : "unavailable");
    lines.push("- SSH banner · " + status);
  }
  if (report.pmtu) lines.push("- PMTU · " + report.pmtu.status);
  if (report.remote) {
    const { distro, diskUsedGb, diskTotalGb, diskAvailGb } = report.remote;
    if (distro) lines.push("- " + (zh ? "系统" : "OS") + " · " + displayText(distro, format));
    lines.push(...renderTelemetry(report.remote, format, lang, {
      used: diskUsedGb, total: diskTotalGb, available: diskAvailGb, unit: "GiB"
    }));
  }
  return lines.join("\n");
}

type Audit = Extract<ParsedArgs, { command: "audit" }>;
type FileFinding = AuditFinding & { file: string };

async function auditFile(file: string, { analysis }: Audit): Promise<FileFinding[]> {
  const text = (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
  const name = basename(file);
  let findings: AuditFinding[];
  if (/\.json$/i.test(name)) {
    findings = parseReports(text).flatMap(report => analyzeLinkAndPlan(report, analysis).findings);
  } else if (/\.(?:sh|bash)$/i.test(name) || /^#!/m.test(text) ||
             /sysctl|99-vps-smooth/i.test(name) || /^\s*(?:-?(?:net|vm)[./]|\S*ip6?tables\b)/im.test(text)) {
    findings = auditSysctlText(text, analysis.profileId ?? "generic-1g");
  } else {
    findings = auditSshConfigText(text, analysis.clientOs ?? defaultOs());
  }
  return findings.map(f => ({ file, ...f }));
}

function renderAudit(items: FileFinding[], { lang, format }: Audit): string {
  if (format === "json") return JSON.stringify(items, null, 2);
  const zh = lang === "zh";
  const clean = (s: string) => displayText(s, format);
  const lines = [(format === "markdown" ? "# " : "") + (zh ? "审计结果" : "Audit findings"), ""];
  if (!items.length) lines.push(zh ? "无" : "None");
  for (const f of items) {
    const detail = f.evidence ? " (" + clean(f.evidence) + ")" : "";
    lines.push("- " + clean(f.file) + " · " + f.ruleId + " [" + f.severity + "] " +
      (zh ? f.titleZh : f.title) + detail, "  " + (zh ? f.recommendationZh : f.recommendation));
  }
  return lines.join("\n");
}

// Raw SSH exceptions can contain process diagnostics. Only structured execution
// results and local validation messages are suitable for the terminal.
async function remoteOperation<T>(lang: Locale, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new Error(lang === "zh" ? "远程操作失败，请检查连接和权限。" : "Remote operation failed. Check connectivity and permissions.");
  }
}

async function execute(argv: readonly string[], deps: CliOverrides, print: (text: string) => void): Promise<number> {
  const args = parseArgs(argv);
  const probe = deps.probeHost ?? probeHost;
  const output = async (content: string, file?: string) => {
    if (file) await writeUtf8(file, content.endsWith("\n") ? content : content + "\n");
    else print(content);
  };

  switch (args.command) {
    case "version": print(CLI_VERSION); return 0;
    case "help": print(helpText(args.lang, args.topic)); return 0;
    case "rules":
      print(args.format === "json" ? JSON.stringify(RULE_CATALOG, null, 2) :
        RULE_CATALOG.map(rule => rule.ruleId + " [" + rule.severity + "] " +
          (args.lang === "zh" ? rule.titleZh : rule.title)).join("\n"));
      return 0;
    case "ui": {
      const preloadedReports: HostProbeReport[] = [];
      for (const file of args.files) preloadedReports.push(...parseReports(await readFile(file, "utf8")));
      const ui = await (deps.startUiServer ?? startUiServer)({
        ...deps, host: args.host, port: args.port, lang: args.lang, open: args.open, preloadedReports
      });
      print((args.lang === "zh" ? "本地工作台 " : "Local workbench ") + ui.url);
      return 0;
    }
    case "audit": {
      const findings: FileFinding[] = [];
      for (const file of args.files) findings.push(...await auditFile(file, args));
      print(renderAudit(findings, args));
      return threshold(findings, args.failOn);
    }
    case "compare": {
      const reports = await (deps.probeMany ?? probeMany)(args.targets);
      const comparison = rankNodes(reports, args.analysis);
      const format = args.format === "markdown" ? formatComparisonMarkdown : formatComparisonText;
      await output(args.format === "json" ? publicJson(comparison, 2) : format(comparison, args.lang), args.out);
      return 0;
    }
    case "probe": {
      const report = await probe(args.target);
      const plan = analyzeLinkAndPlan(report, args.analysis);
      // JSON is the portable input for plan, ssh-config, audit and ui.
      await output(args.format === "json" ? publicJson(report, 2) :
        renderPlan(plan, args.format, args.lang) + "\n\n" + renderMeasurements(report, args.format, args.lang), args.out);
      return threshold(plan.findings, args.failOn);
    }
    case "inspect": {
      const { host, user, port, authMode, keyPath } = args;
      const report = await probe({ host, port, count: 8 });
      const remote = await remoteOperation(args.lang, () =>
        (deps.inspectRemoteViaSsh ?? inspectRemoteViaSsh)({ host, user, port, ...(authMode && { authMode, keyPath }) }));
      const plan = analyzeLinkAndPlan({ ...report, remote }, args.analysis);
      let result = renderPlan(plan, args.format, args.lang);
      if (args.format !== "json") result += "\n\n" + renderMeasurements(plan.probe, args.format, args.lang);
      await output(result, args.out);
      return 0;
    }
    case "inspect-router": {
      const snapshot = await remoteOperation(args.lang, () => (deps.inspectRouterViaSsh ?? inspectRouterViaSsh)(args.conn));
      const plan = analyzeRouterAndPlan(snapshot, { profileId: args.routerProfileId });
      print(renderRouter(plan, args.format, args.lang));
      return 0;
    }
    case "tune": {
      const result = await remoteOperation(args.lang, () => runTuning({ ...args, locale: args.lang }, deps));
      print(renderTuning(result, args));
      return result.ok ? 0 : 1;
    }
    case "plan":
    case "apply-ssh":
    case "ssh-config": {
      const saved = await readReportIfPresent(args.input);
      if (args.command === "apply-ssh" && args.remove) {
        // Removal must work when the host is offline. Match core's default alias for a bare host.
        const alias = args.analysis.sshAlias ?? (saved ? analyzeLinkAndPlan(saved, args.analysis).sshClient.hostAlias :
          validateHost(args.input).replace(/[^a-zA-Z0-9._-]+/g, "-"));
        const result = await (deps.removeLocalSshConfig ?? removeLocalSshConfig)({
          alias: sanitizeAlias(alias), configPath: args.configPath
        });
        print(renderLocalEdit(result, args.lang));
        return 0;
      }
      const report = saved ? { ...saved, port: args.port ?? saved.port } :
        await probe({ host: validateHost(args.input), port: args.port ?? 22, count: 8 });
      const plan = analyzeLinkAndPlan(report, args.analysis);
      if (args.command === "apply-ssh") {
        const result = await (deps.applyLocalSshConfig ?? applyLocalSshConfig)({
          alias: sanitizeAlias(plan.sshClient.hostAlias), configPath: args.configPath,
          blockContent: generateSshConfig(plan, { locale: args.lang })
        });
        print(renderLocalEdit(result, args.lang));
        return 0;
      }
      if (args.command === "ssh-config") {
        await output(generateSshConfig(plan, { locale: args.lang }), args.out);
        return 0;
      }
      let result = renderPlan(plan, args.format, args.lang);
      if (args.outDir) {
        const files = await writeBundle(args.outDir, plan, { locale: args.lang, hardenSsh: args.hardenSsh });
        if (args.format === "json") {
          result = publicJson({ ...plan, outDir: args.outDir, files }, 2);
        } else {
          const heading = args.lang === "zh" ? "已生成文件" : "Generated files";
          result += "\n\n" + heading + " · " + args.outDir + "\n" + files.map(file => "- " + file).join("\n");
        }
      }
      print(result);
      return 0;
    }
  }
}

export async function runCli(argv: readonly string[], overrides: CliOverrides = {}): Promise<number> {
  const stdout = overrides.stdout ?? (s => process.stdout.write(s));
  const stderr = overrides.stderr ?? (s => process.stderr.write(s));
  try {
    return await execute(argv, overrides, text => stdout(text.endsWith("\n") ? text : text + "\n"));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Command failed";
    stderr("vps-smooth: " + message.replace(/[\u0000-\u001f\u007f]/g, " ") + "\n");
    return 1;
  }
}
