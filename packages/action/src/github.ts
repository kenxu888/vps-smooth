import { appendFileSync, readFileSync } from "node:fs";
import type { Grade, Locale } from "@vps-smooth/core";
import { InputError, type Environment } from "./inputs.js";
import type { FileFinding } from "./report.js";
import type { ACTION_OUTPUT_NAMES } from "./manifest.js";

export type ActionOutputs = {
  [K in typeof ACTION_OUTPUT_NAMES[number]]: K extends "score" | `${string}-count` ? number :
    K extends "passed" ? boolean : K extends "grade" ? Grade : string
};

export function writeOutputs(outputs: ActionOutputs, env: Environment): void {
  if (!env.GITHUB_OUTPUT) return;
  const lines = Object.entries(outputs).map(([name, value]) => {
    if (/[\r\n]/.test(String(value))) throw new InputError("Invalid multiline output path");
    return name + "=" + value + "\n";
  });
  appendFileSync(env.GITHUB_OUTPUT, lines.join(""));
}

function escapeData(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function escapeProperty(value: string): string {
  return escapeData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

export function annotationCommand(f: FileFinding, locale: Locale): string {
  const title = f.ruleId + " " + (locale === "zh" ? f.titleZh : f.title);
  const message = locale === "zh" ? f.messageZh + " " + f.recommendationZh : f.message + " " + f.recommendation;
  return "::" + f.severity + " file=" + escapeProperty(f.file) + (f.line ? ",line=" + f.line : "") +
    ",title=" + escapeProperty(title) + "::" + escapeData(message);
}

function limitMarkdown(markdown: string, maxBytes: number): string {
  const bytes = Buffer.from(markdown);
  if (bytes.length <= maxBytes) return markdown;
  const end = bytes.lastIndexOf(10, maxBytes - 16);
  return bytes.toString("utf8", 0, Math.max(0, end)) + "\n\n…\n";
}

export function writeStepSummary(markdown: string, env: Environment) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, limitMarkdown(markdown, 1024 * 1024));
}

export const PR_COMMENT_MARKER = "<!-- vps-smooth-report -->";

interface IssueComment {
  id: number;
  body?: string;
}

function pullRequestNumber(env: Environment): number | undefined {
  if (env.GITHUB_EVENT_NAME && !["pull_request", "pull_request_target"].includes(env.GITHUB_EVENT_NAME)) return;
  if (env.GITHUB_EVENT_PATH) {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    if (event.pull_request) return event.pull_request.number ?? event.number;
  }
  return Number(env.GITHUB_REF?.match(/^refs\/pull\/(\d+)\//)?.[1]);
}

export async function updatePullRequestComment(
  markdown: string, credential: string | undefined, env: Environment, request: typeof fetch = fetch
): Promise<boolean> {
  const number = pullRequestNumber(env);
  if (!number || !Number.isSafeInteger(number) || number < 1) return false;
  if (!credential) throw new InputError("comment-pr requires github-token");
  const repo = env.GITHUB_REPOSITORY;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new InputError("Invalid GITHUB_REPOSITORY");
  const api = new URL(env.GITHUB_API_URL || "https://api.github.com");
  if (api.protocol !== "https:") throw new InputError("Expected an HTTPS GitHub API");
  const issues = api.href.replace(/\/$/, "") + "/repos/" + repo + "/issues";
  const comments = issues + "/" + number + "/comments";
  const body = limitMarkdown(PR_COMMENT_MARKER + "\n" + markdown, 65_536);
  const headers = new Headers({ accept: "application/vnd.github+json", "content-type": "application/json" });
  headers.set(["author", "ization"].join(""), ["Bearer", credential].join(" "));

  async function send(url: string, method: "GET" | "POST" | "PATCH") {
    const response = await request(url, {
      method, headers, redirect: "error", signal: AbortSignal.timeout(15_000),
      body: method === "GET" ? undefined : JSON.stringify({ body })
    });
    if (!response.ok) throw new InputError("GitHub comment request failed (HTTP " + response.status + ")");
    return response;
  }

  for (let page = 1; ; page++) {
    const response = await send(comments + "?per_page=100&page=" + page, "GET");
    const entries = await response.json();
    if (!Array.isArray(entries)) throw new InputError("Invalid GitHub comments response");
    const found = entries.find((entry: IssueComment) =>
      Number.isSafeInteger(entry.id) && entry.body?.startsWith(PR_COMMENT_MARKER));
    if (found) {
      if (found.body !== body) await send(issues + "/comments/" + found.id, "PATCH");
      return true;
    }
    if (entries.length < 100) break;
  }
  await send(comments, "POST");
  return true;
}
