import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import {
  analyzeLinkAndPlan, auditSshConfigText, auditSysctlText, formatComparisonMarkdown, formatComparisonText,
  formatPlanJson, formatPlanMarkdown, formatPlanText, rankNodes, RULE_CATALOG,
  type AuditFinding, type HostProbeReport, type Locale, type OptimizationPlan, type Severity
} from "@vps-smooth/core";
import { generateSshConfig } from "@vps-smooth/generator";
import { inspectRemoteViaSsh, probeHost, probeMany, validateHost } from "@vps-smooth/probe";
import { CLI_VERSION, defaultOs, helpText, parseArgs, type FailOn, type Format, type ParsedArgs } from "./args.js";
import { parseReports, readReportIfPresent, writeBundle, writeUtf8 } from "./io.js";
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
  if (format === "json") return formatPlanJson(plan);
  return format === "markdown" ? formatPlanMarkdown(plan, lang) : formatPlanText(plan, lang);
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
    const { ramMb, swapMb, diskUsedPct } = report.remote;
    if (ramMb !== undefined) lines.push("- RAM · " + ramMb + " MiB");
    if (swapMb !== undefined) lines.push("- Swap · " + swapMb + " MiB");
    if (diskUsedPct !== undefined) lines.push("- " + (zh ? "磁盘使用率" : "Disk used") + " · " + diskUsedPct + "%");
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
  const clean = (s: string) => {
    const line = s.replace(/[\u0000-\u001f\u007f]/g, " ");
    return format === "markdown" ? line.replace(/[\\`*_{}[\]()<>#|]/g, "\\$&") : line;
  };
  const lines = [(format === "markdown" ? "# " : "") + (zh ? "审计结果" : "Audit findings"), ""];
  if (!items.length) lines.push(zh ? "无" : "None");
  for (const f of items) {
    const detail = f.evidence ? " (" + clean(f.evidence) + ")" : "";
    lines.push("- " + clean(f.file) + " · " + f.ruleId + " [" + f.severity + "] " +
      (zh ? f.titleZh : f.title) + detail, "  " + (zh ? f.recommendationZh : f.recommendation));
  }
  return lines.join("\n");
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
        host: args.host, port: args.port, lang: args.lang, open: args.open, preloadedReports,
        probeHost: deps.probeHost, probeMany: deps.probeMany, inspectRemoteViaSsh: deps.inspectRemoteViaSsh,
        openBrowser: deps.openBrowser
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
      await output(args.format === "json" ? JSON.stringify(comparison, null, 2) : format(comparison, args.lang), args.out);
      return 0;
    }
    case "probe": {
      const report = await probe(args.target);
      const plan = analyzeLinkAndPlan(report, args.analysis);
      // JSON is the portable input for plan, ssh-config, audit and ui.
      await output(args.format === "json" ? JSON.stringify(report, null, 2) :
        renderPlan(plan, args.format, args.lang) + "\n\n" + renderMeasurements(report, args.format, args.lang), args.out);
      return threshold(plan.findings, args.failOn);
    }
    case "inspect": {
      const { host, user, port } = args;
      const report = await probe({ host, port, count: 8 });
      const remote = await (deps.inspectRemoteViaSsh ?? inspectRemoteViaSsh)({ host, user, port });
      const plan = analyzeLinkAndPlan({ ...report, remote }, args.analysis);
      let result = renderPlan(plan, args.format, args.lang);
      if (args.format !== "json") result += "\n\n" + renderMeasurements(plan.probe, args.format, args.lang);
      await output(result, args.out);
      return 0;
    }
    case "plan":
    case "ssh-config": {
      const saved = await readReportIfPresent(args.input);
      const report = saved ? { ...saved, port: args.port ?? saved.port } :
        await probe({ host: validateHost(args.input), port: args.port ?? 22, count: 8 });
      const plan = analyzeLinkAndPlan(report, args.analysis);
      if (args.command === "ssh-config") {
        await output(generateSshConfig(plan, { locale: args.lang }), args.out);
        return 0;
      }
      let result = renderPlan(plan, args.format, args.lang);
      if (args.outDir) {
        const files = await writeBundle(args.outDir, plan, { locale: args.lang, hardenSsh: args.hardenSsh });
        if (args.format === "json") {
          result = JSON.stringify({ ...plan, outDir: args.outDir, files }, null, 2);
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
