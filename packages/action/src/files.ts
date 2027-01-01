import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HostProbeReport } from "@vps-smooth/core";
import { InputError, type ActionInputs } from "./inputs.js";
import { isHostProbeReport } from "./probe.js";

const reportDirectory = ".vps-smooth-tmp";
const ignored = new Set([".git", "node_modules", reportDirectory]);

export type AuditFile = { path: string } & (
  { kind: "probe"; probe: HostProbeReport } |
  { kind: "ssh"; content: string } |
  { kind: "router"; content: string } |
  { kind: "sysctl"; content: string; routerConfig?: boolean }
);

function assertInside(workspace: string, file: string) {
  const path = relative(workspace, file);
  if (isAbsolute(path) || path === ".." || path.startsWith(".." + sep)) {
    throw new InputError("Path escapes GITHUB_WORKSPACE");
  }
}

export function resolveWorkspacePath(input: string, base: string, workspace: string): string {
  const path = resolve(base, input);
  assertInside(workspace, path);
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new InputError("Cannot resolve a path in files or working-directory");
  }
  assertInside(workspace, real);
  return real;
}

export function createReportDirectory(workspace: string): string {
  const parent = join(workspace, reportDirectory);
  mkdirSync(parent, { recursive: true });
  if (!lstatSync(parent).isDirectory()) throw new InputError("Unsafe report directory");
  // A fresh directory also avoids overwriting any pre-existing file or hard link.
  return mkdtempSync(join(parent, "audit-"));
}

function classify(file: string, explicit: boolean): AuditFile["kind"] | undefined {
  const name = basename(file).toLowerCase();
  if (name.endsWith(".json") && (explicit || name.includes("probe") || name.startsWith("vps-smooth"))) {
    return "probe";
  }
  if (name === "ssh_config" || name.endsWith(".sshconfig") ||
      (name === "config" && basename(dirname(file)) === ".ssh")) return "ssh";
  if (name === "router-apply.sh" || name === "router-rollback.sh") return "router";
  if (name === "apply.sh" || (name.endsWith(".conf") && (explicit || name.includes("vps-smooth"))) ||
      (explicit && name.endsWith(".sh"))) return "sysctl";
  if (explicit) throw new InputError("Unsupported file type in files");
}

function load(file: string, workspace: string, explicit: boolean): AuditFile | undefined {
  const kind = classify(file, explicit);
  if (!kind) return;
  const path = relative(workspace, file).split(sep).join("/");
  const content = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  if (kind === "probe") {
    let probe: unknown;
    try {
      probe = JSON.parse(content);
    } catch {
      // A name match alone is not enough to identify a probe.
    }
    if (isHostProbeReport(probe)) return { path, kind, probe };
    if (explicit) throw new InputError("Expected a valid HostProbeReport in the specified JSON file");
    return;
  }
  const name = basename(file).toLowerCase();
  if (!explicit && name === "apply.sh" && !/\bvps[- ]smooth\b/i.test(content)) return;
  if (kind === "sysctl" && name === "99-vps-smooth-router.conf") {
    return { path, kind, content, routerConfig: true };
  }
  return { path, kind, content };
}

export function* auditFiles(workspace: string, inputs: ActionInputs): Generator<AuditFile> {
  const base = resolveWorkspacePath(inputs.workingDirectory, workspace, workspace);
  if (!statSync(base).isDirectory()) throw new InputError("Expected a directory for working-directory");

  // Explicit files override discovery, including an unmarked apply.sh listed alongside its parent.
  const candidates = new Map<string, boolean>();
  function collect(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory() && !ignored.has(entry.name)) collect(file);
      if (entry.isFile() && !candidates.has(file) && classify(file, false)) candidates.set(file, false);
    }
  }

  for (const item of inputs.files.length ? inputs.files : ["."]) {
    const file = resolveWorkspacePath(item, base, workspace);
    const stat = statSync(file);
    if (stat.isDirectory()) collect(file);
    else if (stat.isFile()) candidates.set(file, true);
    else throw new InputError("Expected a regular file or directory");
  }

  for (const file of [...candidates.keys()].sort()) {
    const result = load(file, workspace, candidates.get(file)!);
    if (result) yield result;
  }
}
