import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditFiles, createReportDirectory } from "./files.js";
import {
  annotationCommand, updatePullRequestComment, writeOutputs, writeStepSummary, type ActionOutputs
} from "./github.js";
import { parseInputs, type Environment } from "./inputs.js";
import { aggregate, formatMarkdown, type AuditReport } from "./report.js";

export const ACTION_VERSION = "1.0.1";

export interface ActionResult {
  outputs: ActionOutputs;
  report: AuditReport;
  markdown: string;
}

export async function runAction(env: Environment = process.env): Promise<ActionResult> {
  const inputs = parseInputs(env);
  const workspace = realpathSync(env.GITHUB_WORKSPACE || process.cwd());
  const report = aggregate(auditFiles(workspace, inputs), inputs);
  const markdown = formatMarkdown(report, inputs.locale);
  const dir = createReportDirectory(workspace);
  const outputs: ActionOutputs = {
    score: report.score,
    grade: report.grade,
    "error-count": report.counts.error,
    "warning-count": report.counts.warning,
    "info-count": report.counts.info,
    passed: report.passed,
    "report-json-path": join(dir, "report.json"),
    "report-markdown-path": join(dir, "report.md")
  };
  writeFileSync(outputs["report-json-path"], JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  writeFileSync(outputs["report-markdown-path"], markdown, { flag: "wx" });
  writeOutputs(outputs, env);
  if (inputs.writeSummary) writeStepSummary(markdown, env);
  if (inputs.annotate) {
    for (const finding of report.findings) {
      if (finding.severity !== "info") console.log(annotationCommand(finding, inputs.locale));
    }
  }
  if (inputs.commentPr) await updatePullRequestComment(markdown, inputs.githubToken, env);
  return { report, markdown, outputs };
}
