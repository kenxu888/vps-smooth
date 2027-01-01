import {
  analyzeLinkAndPlan, auditRouterScriptText, auditSshConfigText, auditSysctlText,
  type AuditFinding, type Grade, type Locale, type Severity
} from "@vps-smooth/core";
import type { AuditFile } from "./files.js";
import { InputError, type ActionInputs } from "./inputs.js";

export interface FileFinding extends Omit<AuditFinding, "evidence"> {
  file: string;
  line?: number;
}

export interface AuditReport {
  score: number;
  grade: Grade;
  counts: Record<Severity, number>;
  passed: boolean;
  files: { path: string; kind: AuditFile["kind"]; score: number }[];
  findings: FileFinding[];
}

function grade(score: number): Grade {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}

function audit(file: AuditFile, { profile, clientOs }: ActionInputs) {
  if (file.kind === "probe") {
    const plan = analyzeLinkAndPlan(file.probe, { profileId: profile, clientOs });
    return { score: plan.summary.score, findings: plan.findings };
  }
  let findings: AuditFinding[];
  if (file.kind === "ssh") {
    findings = auditSshConfigText(file.content, clientOs);
  } else if (file.kind === "sysctl" && !file.routerConfig) {
    findings = auditSysctlText(file.content, profile);
  } else {
    // A final empty line lets core inspect a command ending in an unfinished continuation.
    const content = file.content.endsWith("\\") ? file.content + "\n" : file.content;
    findings = auditRouterScriptText(content);
    if (file.kind === "sysctl") {
      // The router auditor already checks firewall flushes, including continued commands.
      const settings = auditSysctlText(file.content, profile).filter(f => f.ruleId !== "VS-OCI-003");
      findings.push(...settings);
    }
  }
  // Mirror the core scoring policy for files without a link summary.
  const penalty = { error: 25, warning: 10, info: 0 };
  const cost = findings.reduce((total, f) => total + penalty[f.severity], 0);
  return { score: Math.max(0, 100 - cost), findings };
}

export function aggregate(files: Iterable<AuditFile>, inputs: ActionInputs): AuditReport {
  const counts = { error: 0, warning: 0, info: 0 };
  const findings: FileFinding[] = [];
  const results: AuditReport["files"] = [];
  let total = 0;
  for (const file of files) {
    const result = audit(file, inputs);
    total += result.score;
    results.push({ path: file.path, kind: file.kind, score: result.score });
    for (const { evidence, ...finding } of result.findings) {
      counts[finding.severity]++;
      // Probe evidence can contain arbitrary host data. Only extract static file line numbers.
      const line = file.kind !== "probe" && evidence?.match(/^#(\d+)\b/)?.[1];
      findings.push({ ...finding, file: file.path, ...(line && { line: Number(line) }) });
    }
  }
  if (!results.length) throw new InputError("No VPS Smooth files found to audit");
  const score = Math.round(total / results.length);
  const order = { none: 0, error: 1, warning: 2, info: 3 };
  const passed = !findings.some(f => order[f.severity] <= order[inputs.failOn]);
  return { score, grade: grade(score), counts, passed, files: results, findings };
}

function fileName(path: string) {
  const text = path.replace(/[\r\n]/g, " ");
  const fence = "`".repeat(Math.max(0, ...Array.from(text.matchAll(/`+/g), m => m[0].length)) + 1);
  return fence + " " + text + " " + fence;
}

export function formatMarkdown(report: AuditReport, locale: Locale): string {
  const zh = locale === "zh";
  const { counts, score, grade, passed } = report;
  const severity = zh ? { error: "错误", warning: "警告", info: "提示" }
    : { error: "Error", warning: "Warning", info: "Info" };
  const status = passed ? (zh ? "通过" : "Passed") : (zh ? "未通过" : "Failed");
  const lines = [
    zh ? "## VPS Smooth 静态审计" : "## VPS Smooth static audit",
    "",
    "**" + status + "** · " + (zh ? "评分" : "Score") + " **" + score + "/100 (" + grade + ")**",
    "",
    zh ? "| 错误 | 警告 | 提示 |" : "| Errors | Warnings | Info |",
    "| --- | --- | --- |",
    "| " + counts.error + " | " + counts.warning + " | " + counts.info + " |",
    "",
    zh ? "### 已审计文件" : "### Audited files",
    "",
    ...report.files.map(file => "- " + fileName(file.path) + " (" + file.score + "/100)"),
    "",
    zh ? "### 发现的问题" : "### Findings",
    ""
  ];
  if (!report.findings.length) lines.push(zh ? "未发现问题。" : "No findings.");
  for (const f of report.findings) {
    const where = fileName(f.file + (f.line ? "#" + f.line : ""));
    lines.push("- **" + severity[f.severity] + " · " + f.ruleId + "** " + where + " — " +
      (zh ? f.titleZh : f.title) + "  ",
      "  " + (zh ? f.messageZh : f.message) + " " + (zh ? f.recommendationZh : f.recommendation));
  }
  return lines.join("\n") + "\n";
}
