import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export interface LocalSshConfigResult {
  ok: true;
  action: "created" | "updated" | "removed" | "unchanged";
  configPath: string;
  backupPath: string;
  alias: string;
}

interface ConfigTarget {
  alias: string;
  configPath?: string;
}

const safeAlias = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,252}$/;
const marker = /^# (>>>|<<<) vps-smooth:([^ ]+) (>>>|<<<)$/;
const markerPrefix = /^\s*#\s*(>>>|<<<)\s*vps-smooth:/i;

function validateBlock(alias: string, body: string) {
  if (/\0|\r(?!\n)/.test(body)) {
    throw new TypeError("Invalid SSH config content");
  }
  let host = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (markerPrefix.test(line)) throw new TypeError("Unexpected managed marker in SSH config content");
    if (!line || line.startsWith("#")) continue;
    const directive = line.match(/^([a-z][a-z0-9]*)(?:\s*=\s*|\s+)(.+)$/i);
    if (!directive) throw new TypeError("Invalid SSH config directive");
    const name = directive[1]!.toLowerCase();
    if (name === "host" && !host && directive[2] === alias) {
      host = true;
    } else if (!host || /^(host|match|include|proxycommand|localcommand|remotecommand|knownhostscommand)$/.test(name)) {
      throw new TypeError("Expected one matching SSH Host block without commands or includes");
    }
  }
  if (!host) throw new TypeError("Missing SSH Host block");
}

function locate(text: string, alias: string) {
  let active: { alias: string; start: number } | undefined;
  let found: { start: number; end: number; eol: string } | undefined;
  let firstSection: number | undefined;
  for (const line of text.matchAll(/[^\n]+/g)) {
    const raw = line[0].replace(/\r$/, "");
    const index = line.index!;
    if (/^\s*(?:Host|Match)[\s=]/i.test(raw) || markerPrefix.test(raw)) firstSection ??= index;
    if (!markerPrefix.test(raw)) continue;
    const match = raw.match(marker);
    if (!match || match[1] !== match[3] || !safeAlias.test(match[2]!)) {
      throw new Error("Malformed managed SSH marker");
    }
    if (match[1] === ">>>") {
      if (active) throw new Error("Nested managed SSH blocks");
      active = { alias: match[2]!, start: index };
    } else {
      if (!active || active.alias !== match[2]) throw new Error("Unmatched managed SSH marker");
      if (active.alias === alias) {
        if (found) throw new Error("Duplicate managed SSH block");
        const end = index + raw.length;
        const eol = text.slice(end, end + 2).match(/^\r?\n/)?.[0] ?? "";
        found = { start: active.start, end: end + eol.length, eol };
      }
      active = undefined;
    }
  }
  if (active) throw new Error("Unclosed managed SSH block");
  return { found, firstSection };
}

async function readConfig(path: string) {
  try {
    if (!(await lstat(path)).isFile()) throw new Error("Expected a regular SSH config file");
    const bytes = await readFile(path);
    const text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes)) throw new Error("Expected UTF-8 SSH config");
    return text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

// Replace each file in its own directory so a failed write never truncates the previous version.
async function replaceFile(path: string, content: string, expected?: { original?: string }) {
  const temp = `${path}.${randomUUID()}.tmp`;
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(content);
    } finally {
      await file.close();
    }
    if (expected && await readConfig(path) !== expected.original) {
      throw new Error("SSH config changed during update");
    }
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function editConfig(
  { alias, configPath = join(homedir(), ".ssh", "config") }: ConfigTarget, content?: string
): Promise<LocalSshConfigResult> {
  if (typeof alias !== "string" || !safeAlias.test(alias)) throw new TypeError("Invalid SSH alias");
  if (content !== undefined) validateBlock(alias, content);
  const backupPath = configPath + ".vps-smooth.bak";
  const result: LocalSshConfigResult = { ok: true, action: "unchanged", configPath, backupPath, alias };
  const original = await readConfig(configPath);
  const bom = original?.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = original?.slice(bom.length) ?? "";
  const { found, firstSection } = locate(text, alias);
  let next: string;
  if (content === undefined) {
    if (!found) return result;
    next = text.slice(0, found.start) + text.slice(found.end);
    result.action = "removed";
  } else {
    const eol = text.match(/\r?\n/)?.[0] ?? "\n";
    const body = content.replace(/\r?\n/g, "\n").replace(/\n+$/, "").replaceAll("\n", eol);
    const block = `# >>> vps-smooth:${alias} >>>${eol}${body}${eol}# <<< vps-smooth:${alias} <<<`;
    if (found) {
      next = text.slice(0, found.start) + block + found.eol + text.slice(found.end);
      result.action = "updated";
    } else {
      // Keep global options global, and put specific hosts before wildcard defaults.
      const at = firstSection ?? text.length;
      const before = text.slice(0, at);
      const separator = before && !before.endsWith("\n") ? eol : "";
      next = before + separator + block + eol + text.slice(at);
      result.action = "created";
    }
  }
  if (next === text) return result;
  const dir = dirname(configPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32" && basename(dir) === ".ssh") {
    if (!(await lstat(dir)).isDirectory()) throw new Error("Expected an SSH directory");
    await chmod(dir, 0o700);
  }
  if (original !== undefined) await replaceFile(backupPath, original);
  await replaceFile(configPath, bom + next, { original });
  return result;
}

// Serialize the full read/backup/replace operation, including calls after a failed edit.
let pending = Promise.resolve();
function queueEdit({ alias, configPath }: ConfigTarget, content?: string) {
  const edit = pending.then(() => editConfig({ alias, configPath }, content));
  pending = edit.then(() => undefined, () => undefined);
  return edit;
}

export async function applyLocalSshConfig(params: ConfigTarget & { blockContent: string }) {
  if (typeof params.blockContent !== "string") throw new TypeError("Missing SSH config content");
  return queueEdit(params, params.blockContent);
}

export async function removeLocalSshConfig(params: ConfigTarget) {
  return queueEdit(params);
}
