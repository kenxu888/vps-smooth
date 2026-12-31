import { isIP } from "node:net";
import { VPS_PROFILES, type AnalyzePlanOptions, type ClientOs, type Locale, type Severity } from "@vps-smooth/core";
import { sanitizeAlias, sanitizeProxyJump, sanitizeUser } from "@vps-smooth/generator";
import {
  parseTargetSpec, validateCount, validateHost, validatePort, validateTimeoutMs, type ProbeHostOptions
} from "@vps-smooth/probe";

export const CLI_VERSION = "0.1.0";

const output = ["format", "lang", "out"];
const analysis = ["profile", "bandwidth", "os"];
const ssh = ["user", "alias", "port", "os", "proxy-jump", "lang"];
const flags = {
  probe: ["port", "count", "timeout", "family", "pmtu", ...analysis, ...output, "fail-on"],
  compare: ["port", "count", "profile", ...output],
  plan: [...ssh, "profile", "bandwidth", "open-ports", "harden-ssh", "out-dir", "format"],
  "ssh-config": [...ssh, "out"],
  inspect: ["port", ...analysis, ...output],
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
      | { command: "inspect"; host: string; user: string; port: number }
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

function choice<const T extends string>(value: string, options: readonly T[]): T {
  const match = options.find(item => item === value);
  if (!match) throw new Error("Expected " + options.join(" | "));
  return match;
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
    if (["pmtu", "harden-ssh", "no-open", "help", "version"].includes(key)) {
      if (match[2] !== undefined) throw new Error("Unexpected value for --" + key);
      values.set(key, "true");
    } else {
      const value = match[2] ?? argv[++i];
      if (!value || value.startsWith("-")) throw new Error("Missing or invalid option value");
      values.set(key, value);
    }
  }

  const get = (key: string) => values.get(key);
  const lang = choice(get("lang") ?? "en", ["zh", "en"]);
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
  const profileId = VPS_PROFILES.find(profile => profile.id === get("profile"))?.id;
  if (get("profile") && !profileId) throw new Error("Unknown VPS profile");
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
    case "ssh-config": {
      analysis.sshUser = sanitizeUser(get("user") ?? "ubuntu");
      if (get("alias")) analysis.sshAlias = sanitizeAlias(get("alias")!);
      if (get("proxy-jump")) analysis.proxyJump = sanitizeProxyJump(get("proxy-jump")!);
      if (get("open-ports")) analysis.openPorts = get("open-ports")!.split(",").map(p => validatePort(integer(p)));
      const source = { ...common, input, port: get("port") ? port : undefined };
      if (command === "ssh-config") return { ...source, command };
      return { ...source, command, hardenSsh: !!get("harden-ssh"), outDir: get("out-dir") };
    }
    case "inspect": {
      const [user, host, extra] = input.split("@");
      if (!user || !host || extra !== undefined) throw new Error("Expected user@host");
      analysis.sshUser = inspectUser(user);
      return { ...common, command, host: validateHost(host), user, port };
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
  inspect: ["<user@host>", "Probe, then inspect via read-only SSH", "探测后通过 SSH 只读检查"],
  audit: ["<file...>", "Audit reports, SSH configs, sysctl files or scripts", "审计报告、SSH 配置、内核参数或脚本"],
  rules: ["", "List audit rules", "列出审计规则"],
  ui: ["[probe.json...]", "Start the loopback workbench", "启动本地回环工作台"]
};

export function helpText(lang: Locale = "en", topic?: Command): string {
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
  if (!topic || flags[topic].includes("profile")) lines.push((zh ? "机型" : "Profiles") + "  " + VPS_PROFILES.map(p => p.id).join(", "));
  if (!topic || flags[topic].includes("fail-on")) {
    lines.push(zh ? "--fail-on 默认为 none，达到指定严重程度时退出码为 2。" :
      "--fail-on defaults to none. Findings at or above the selected severity return exit code 2.");
  }
  return lines.join("\n");
}
