import { isIP } from "node:net";
import {
  detectDefaultLocale, ROUTER_PROFILES, VPS_PROFILES, type AnalyzePlanOptions, type ClientOs, type Locale,
  type RouterProfileId, type Severity, type TuningMode
} from "@vps-smooth/core";
import { sanitizeAlias, sanitizeProxyJump, sanitizeUser } from "@vps-smooth/generator";
import {
  normalizeLocalKeyPath, parseTargetSpec, validateCount, validateHost, validatePort, validateSshConnection, validateTimeoutMs,
  type ProbeHostOptions, type SshConnectionInput
} from "@vps-smooth/probe";

export const CLI_VERSION = "1.0.2";

export function detectOsLocale(env: NodeJS.ProcessEnv = process.env): Locale {
  return detectDefaultLocale([env.LC_ALL, env.LC_MESSAGES, env.LANG, Intl.DateTimeFormat().resolvedOptions().locale]
    .filter((hint): hint is string => Boolean(hint)));
}

const output = ["format", "lang", "out"];
const analysis = ["profile", "bandwidth", "os"];
const ssh = ["user", "alias", "port", "os", "proxy-jump", "lang"];
const vpsKeys = ["key", "identity", "vps-key"];
const routerKeys = ["key", "identity", "router-key"];
const flags = {
  probe: ["port", "count", "timeout", "family", "pmtu", ...analysis, ...output, "fail-on"],
  compare: ["port", "count", "profile", ...output],
  plan: [...ssh, "profile", "bandwidth", "open-ports", "harden-ssh", "out-dir", "format"],
  "ssh-config": [...ssh, "out"],
  "apply-ssh": ["alias", "user", "port", "os", "remove", "config", "lang"],
  inspect: ["port", ...vpsKeys, ...analysis, ...output],
  "inspect-router": ["port", ...routerKeys, "profile", "format", "lang"],
  tune: ["mode", "router", "port", "router-port", ...vpsKeys, "router-key", "profile", "router-profile",
    "dry-run", "yes", "rollback", "format", "lang"],
  audit: ["profile", "os", "format", "lang", "fail-on"],
  rules: ["format", "lang"],
  ui: ["host", "port", "no-open", "lang"]
};
type Command = keyof typeof flags;
export type FailOn = Severity | "none";
export type Format = "text" | "json" | "markdown";
type Common = { lang: Locale; format: Format; out?: string; analysis: AnalyzePlanOptions };

export type ParsedArgs =
  | { command: "help"; lang: Locale; topic?: Command }
  | { command: "version" }
  | { command: "ui"; lang: Locale; host: string; port: number; open: boolean; files: string[] }
  | (Common & (
      | { command: "probe"; target: ProbeHostOptions; failOn: FailOn }
      | { command: "compare"; targets: ProbeHostOptions[] }
      | { command: "plan"; input: string; port?: number; hardenSsh: boolean; outDir?: string }
      | { command: "ssh-config"; input: string; port?: number }
      | { command: "apply-ssh"; input: string; port?: number; remove: boolean; configPath?: string }
      | { command: "inspect"; host: string; user: string; port: number; authMode?: "key"; keyPath?: string }
      | { command: "inspect-router"; conn: SshConnectionInput; routerProfileId?: RouterProfileId }
      | { command: "tune"; mode: TuningMode; vpsConn?: SshConnectionInput; routerConn?: SshConnectionInput;
          routerProfileId?: RouterProfileId; dryRun: boolean; rollback: boolean }
      | { command: "audit"; files: string[]; failOn: FailOn }
      | { command: "rules" }
    ));

export function defaultOs(): ClientOs {
  return process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
}

export function loopbackHost(host: string): string {
  if (host === "localhost") return "127.0.0.1";
  if (host === "127.0.0.1" || host === "::1") return host;
  throw new Error("Use a loopback host (127.0.0.1, localhost or ::1)");
}

export function inspectUser(user: string): string {
  if (typeof user !== "string" || !/^[a-z_][a-z0-9_.-]{0,31}$/i.test(user)) {
    throw new Error("Invalid SSH user");
  }
  return user;
}

function integer(value: string): number {
  if (!/^\d+$/.test(value)) throw new Error("Expected a nonnegative integer");
  return Number(value);
}

export function choice<const T extends string>(value: unknown, options: readonly T[]): T {
  const match = options.find(item => item === value);
  if (!match) throw new Error("Expected " + options.join(" | "));
  return match;
}

function sshTarget(spec: string, port: number, keyPath?: string) {
  const [user, host, extra] = spec.split("@");
  if (!user || !host || extra !== undefined) throw new Error("Expected user@host");
  if (keyPath !== undefined && /[\0\r\n]/.test(keyPath)) throw new Error("Invalid SSH key path");
  const conn = {
    user: inspectUser(user), host: validateHost(host), port,
    ...(keyPath !== undefined && { authMode: "key" as const, keyPath: normalizeLocalKeyPath(keyPath) })
  };
  validateSshConnection(conn);
  return conn;
}

function comparisonTarget(spec: string, port: number, count: number): ProbeHostOptions {
  const target = parseTargetSpec(spec);
  const address = spec.slice(spec.indexOf("=") + 1);
  // parseTargetSpec defaults missing ports to 22. An explicit :22 must still win over --port.
  const explicit = isIP(address) !== 6 && address.includes(":", address.indexOf("]") + 1);
  return { ...target, port: explicit ? target.port : port, count };
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const values = new Map<string, string>();
  const operands: string[] = [];
  let positional = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (positional || !arg.startsWith("-")) {
      operands.push(arg);
      continue;
    }
    if (arg === "--") {
      positional = true;
      continue;
    }
    const option = arg === "-h" ? "--help" : arg === "-v" ? "--version" : arg;
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(option);
    if (!match) throw new Error("Invalid option. See --help");
    const key = match[1]!;
    if (values.has(key)) throw new Error("Duplicate option");
    if (["pmtu", "harden-ssh", "no-open", "remove", "yes", "dry-run", "rollback", "help", "version"].includes(key)) {
      if (match[2] !== undefined) throw new Error("Unexpected value for --" + key);
      values.set(key, "true");
    } else {
      const value = match[2] ?? argv[++i];
      if (!value || value.startsWith("-")) throw new Error("Missing or invalid option value");
      values.set(key, value);
    }
  }

  const get = (key: string) => values.get(key);
  function keyOption(names: string[]) {
    const [name, duplicate] = names.filter(key => values.has(key));
    if (duplicate) throw new Error("Duplicate SSH key option");
    return name && get(name);
  }
  const lang = choice(get("lang") ?? detectOsLocale(), ["zh", "en"]);
  if (get("version")) return { command: "version" };
  const name = operands.shift();
  if (name === undefined && (values.size === 0 || get("help") || values.size === 1 && get("lang"))) {
    return { command: "help", lang };
  }
  if (!name || !Object.hasOwn(flags, name)) throw new Error("Unknown command. See --help");
  const command = name as Command;
  if (get("help")) return { command: "help", topic: command, lang };
  for (const key of values.keys()) {
    if (!flags[command].includes(key)) throw new Error("Unsupported option for " + command + ". See --help");
  }
  const min = command === "compare" ? 2 : command === "ui" || command === "rules" ? 0 : 1;
  const max = ["compare", "ui", "audit"].includes(command) ? Infinity : min;
  if (operands.length < min || operands.length > max || operands.some(value => !value.trim())) {
    throw new Error("Invalid arguments for " + command + ". See --help");
  }

  const port = integer(get("port") ?? (command === "ui" ? "0" : "22"));
  if (command === "ui") {
    return {
      command, lang, port: port === 0 ? 0 : validatePort(port), host: loopbackHost(get("host") ?? "127.0.0.1"),
      files: operands, open: !get("no-open")
    };
  }
  validatePort(port);
  const format = choice(get("format") ?? "text", ["text", "json", "markdown"]);
  if (command === "rules" && format === "markdown") throw new Error("Expected text or json");
  const vpsProfile = command === "inspect-router" ? undefined : get("profile");
  const routerProfile = command === "inspect-router" ? get("profile") : get("router-profile");
  const profileId = vpsProfile ? choice(vpsProfile, VPS_PROFILES.map(p => p.id)) : undefined;
  const routerProfileId = routerProfile ? choice(routerProfile, ROUTER_PROFILES.map(p => p.id)) : undefined;
  const bandwidth = get("bandwidth");
  if (bandwidth && (!/^\d+(?:\.\d+)?$/.test(bandwidth) || !Number.isFinite(+bandwidth) || +bandwidth <= 0)) {
    throw new Error("Expected positive bandwidth in Mbps");
  }
  const analysis: AnalyzePlanOptions = {
    profileId, bandwidthMbps: bandwidth ? +bandwidth : undefined,
    clientOs: choice<ClientOs>(get("os") ?? defaultOs(), ["windows", "macos", "linux"])
  };
  const common = { lang, format, analysis, out: get("out") };
  const failOn = choice(get("fail-on") ?? "none", ["error", "warning", "info", "none"]);
  const count = validateCount(integer(get("count") ?? (command === "compare" ? "6" : "8")));
  const input = operands[0]!;
  switch (command) {
    case "probe": {
      const family = choice(get("family") ?? "both", ["4", "6", "both"]);
      return { ...common, command, failOn, target: {
        host: validateHost(input), port, count, timeoutMs: validateTimeoutMs(integer(get("timeout") ?? "3000")),
        family: family === "both" ? family : family === "4" ? 4 : 6, includePmtu: !!get("pmtu")
      } };
    }
    case "compare":
      return { ...common, command, targets: operands.map(spec => comparisonTarget(spec, port, count)) };
    case "plan":
    case "apply-ssh":
    case "ssh-config": {
      analysis.sshUser = sanitizeUser(get("user") ?? "ubuntu");
      if (get("alias")) analysis.sshAlias = sanitizeAlias(get("alias")!);
      if (get("proxy-jump")) analysis.proxyJump = sanitizeProxyJump(get("proxy-jump")!);
      if (get("open-ports")) analysis.openPorts = get("open-ports")!.split(",").map(p => validatePort(integer(p)));
      const source = { ...common, input, port: get("port") ? port : undefined };
      if (command === "apply-ssh") return { ...source, command, remove: !!get("remove"), configPath: get("config") };
      if (command === "ssh-config") return { ...source, command };
      return { ...source, command, hardenSsh: !!get("harden-ssh"), outDir: get("out-dir") };
    }
    case "inspect": {
      const conn = sshTarget(input, port, keyOption(vpsKeys));
      analysis.sshUser = conn.user;
      return { ...common, command, ...conn };
    }
    case "inspect-router":
      return { ...common, command, conn: sshTarget(input, port, keyOption(routerKeys)), routerProfileId };
    case "tune": {
      const mode = choice(get("mode") ?? "vps-only", ["vps-only", "router-only", "dual-sync"]);
      if (get("yes") && get("dry-run")) throw new Error("Choose either --yes or --dry-run");
      if (mode === "dual-sync" && !get("router")) throw new Error("Dual-sync requires --router user@host");
      if (mode === "vps-only" && (get("router") || get("router-port") || get("router-key") || routerProfile)) {
        throw new Error("Router options require --mode router-only or dual-sync");
      }
      if (mode === "router-only" && get("vps-key")) throw new Error("Unexpected --vps-key in router-only mode");
      const primaryKey = keyOption(vpsKeys);
      const primary = sshTarget(input, port, primaryKey);
      const routerPort = get("router-port") ? validatePort(integer(get("router-port")!)) :
        mode === "router-only" ? port : 22;
      const routerKey = get("router-key") ?? (mode === "router-only" ? primaryKey : undefined);
      return {
        ...common, command, mode, routerProfileId, dryRun: !get("yes"), rollback: !!get("rollback"),
        vpsConn: mode === "router-only" ? undefined : primary,
        routerConn: mode === "vps-only" ? undefined : sshTarget(get("router") ?? input, routerPort, routerKey)
      };
    }
    case "audit": return { ...common, command, files: operands, failOn };
    case "rules": return { ...common, command };
  }
}

const usage: Record<Command, [string, string, string]> = {
  probe: ["<host>", "Measure a link before SSH", "连接 SSH 前测量链路"],
  compare: ["<target1> <target2>...", "Rank two or more hosts", "比较多个节点并排名"],
  plan: ["<probe.json|host>", "Generate an optimization plan and optional files", "生成优化方案和可选配置文件"],
  "ssh-config": ["<probe.json|host>", "Generate an OpenSSH client entry", "生成 OpenSSH 客户端配置"],
  "apply-ssh": ["<probe.json|host>", "Install or remove a managed OpenSSH entry", "写入或移除托管的 OpenSSH 配置"],
  inspect: ["<user@host>", "Probe, then inspect via read-only SSH", "探测后通过 SSH 只读检查"],
  "inspect-router": ["<user@host>", "Inspect a router via read-only SSH", "通过 SSH 只读检查路由器"],
  tune: ["<user@host>", "Preview or apply tuning and rollback", "预览或执行调优与回滚"],
  audit: ["<file...>", "Audit reports, SSH configs, sysctl files or scripts", "审计报告、SSH 配置、内核参数或脚本"],
  rules: ["", "List audit rules", "列出审计规则"],
  ui: ["[probe.json...]", "Start the loopback workbench", "启动本地回环工作台"]
};

export function helpText(lang: Locale = detectOsLocale(), topic?: Command): string {
  const zh = lang === "zh";
  const lines = [
    "VPS Smooth " + CLI_VERSION,
    zh ? "用法  vps-smooth <命令> [选项]" : "Usage  vps-smooth <command> [options]",
    zh ? "命令" : "Commands"
  ];
  for (const name of topic ? [topic] : Object.keys(usage) as Command[]) {
    const [args, en, cn] = usage[name];
    const hints: Record<string, string> = {
      port: name === "ui" ? "0" : "22", count: name === "compare" ? "6" : "8", timeout: "3000",
      family: "4|6|both", profile: "<id>", bandwidth: "<mbps>", os: "windows|macos|linux",
      format: name === "rules" ? "text|json" : "text|json|markdown", lang: "zh|en", out: "<file>",
      config: "<path>", key: "<path>", identity: "<path>", "vps-key": "<path>",
      mode: "vps-only|router-only|dual-sync", router: "<user@host>",
      "router-port": "22", "router-key": "<path>", "router-profile": "<id>",
      "fail-on": "error|warning|info|none", user: "ubuntu", alias: "<name>", "open-ports": "80,443",
      "proxy-jump": "<host>", "out-dir": "<dir>", host: "127.0.0.1"
    };
    lines.push("", "  " + (name + " " + args).trimEnd() + "    " + (zh ? cn : en));
    let line = "   ";
    for (const key of flags[name]) {
      const flag = " [--" + key + (hints[key] ? " " + hints[key] : "") + "]";
      if (line.length + flag.length > 88) {
        lines.push(line);
        line = "   ";
      }
      line += flag;
    }
    lines.push(line);
  }
  lines.push("", "  -h, --help    " + (zh ? "显示帮助" : "Show help"),
    "  -v, --version " + (zh ? "显示版本" : "Show version"));
  if (!topic || topic === "compare") lines.push((zh ? "目标格式" : "Targets") + "  host  host:port  [ipv6]:port  label=host:port");
  if (!topic || (topic !== "inspect-router" && flags[topic].includes("profile"))) {
    lines.push((zh ? "VPS 机型" : "VPS profiles") + "  " + VPS_PROFILES.map(p => p.id).join(", "));
  }
  if (!topic || topic === "inspect-router" || topic === "tune") {
    lines.push((zh ? "路由器机型" : "Router profiles") + "  " + ROUTER_PROFILES.map(p => p.id).join(", "));
  }
  if (!topic || topic === "tune") {
    lines.push(zh ? "tune 默认仅预览。添加 --yes 才会执行调优或回滚。双端同步需指定 --router，先路由器后 VPS。" :
      "tune defaults to a dry run. Use --yes to apply or roll back. Dual-sync requires --router and applies it first.");
  }
  if (!topic || topic === "apply-ssh") {
    lines.push(zh ? "apply-ssh 默认编辑 ~/.ssh/config，使用 --remove 移除托管配置。" :
      "apply-ssh edits ~/.ssh/config by default. Use --remove to delete the managed entry.");
  }
  if (!topic || flags[topic].includes("fail-on")) {
    lines.push(zh ? "--fail-on 默认为 none，达到指定严重程度时退出码为 2。" :
      "--fail-on defaults to none. Findings at or above the selected severity return exit code 2.");
  }
  return lines.join("\n");
}
