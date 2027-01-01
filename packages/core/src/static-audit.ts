import type { AuditFinding, ClientOs, VpsProfileId } from "./types.js";
import { bufferCapBytes } from "./bdp.js";
import { getVpsProfile } from "./profiles.js";
import { finding } from "./rules.js";

const firewallFlush = /(?:^|\s|\/)ip6?tables(?:-legacy|-nft)?\s+(?:\S+\s+)*(?:-F|--flush)(?:\s|$)/;

function lines(content: string) {
  return content.split(/\r?\n/).map((text, i) => ({
    line: i + 1, text: text.replace(/#.*/, "").trim()
  })).filter(item => item.text && !item.text.startsWith(";"));
}

/** Static checks only. Do not execute shell commands or expand includes. */
export function auditSysctlText(content: string, profileId: VpsProfileId): AuditFinding[] {
  const cap = bufferCapBytes(getVpsProfile(profileId).ramMb);
  const findings: AuditFinding[] = [];
  const settings = new Map<string, { value: string; line: number }>();
  for (const { text, line } of lines(content)) {
    // Check each command separately so a later flush cannot hide behind an allow rule.
    for (const command of text.split(/[;&|]/)) {
      if (firewallFlush.test(command)) {
        findings.push({
          ...finding("VS-OCI-003", "#" + line, "error"),
          title: "Firewall flush", titleZh: "清空防火墙",
          message: "Flushing a live ruleset can expose services or disconnect SSH.",
          messageZh: "清空正在生效的规则可能暴露服务或导致 SSH 断连。"
        });
      }
    }
    const match = /^-?([\w./]+)\s*=\s*(.+)$/.exec(text);
    if (match) settings.set(match[1]!.replaceAll("/", "."), { value: match[2]!.trim(), line });
  }
  for (const [key, { value, line }] of settings) {
    const where = "#" + line + " " + key;
    const core = /^net\.core\.[rw]mem_max$/.test(key);
    const tcp = /^net\.ipv4\.tcp_[rw]mem$/.test(key);
    if (core || tcp) {
      const values = value.split(/\s+/).map(Number);
      const max = values.at(-1)!;
      const invalid = values.length !== (core ? 1 : 3) ||
        values.some((n, i) => !Number.isSafeInteger(n) || n < 0 || (i > 0 && n < values[i - 1]!));
      const coreKey = key.endsWith("rmem") ? "net.core.rmem_max" : "net.core.wmem_max";
      const limit = tcp ? Math.min(cap, Number(settings.get(coreKey)?.value ?? cap)) : cap;
      if (invalid || max > limit) findings.push({
        ...finding("VS-OCI-001", where, "error"),
        title: "Unsafe socket buffer", titleZh: "套接字缓冲区配置不安全",
        message: "The buffer exceeds its limit or has invalid bounds.",
        messageZh: "缓冲区超过上限或各项数值顺序不正确。",
        recommendation: "Use ascending bounds and cap the maximum at " + limit + " bytes.",
        recommendationZh: "请按升序设置各项，上限为 " + limit + " 字节。"
      });
    } else if (key === "net.ipv4.tcp_congestion_control" && value !== "bbr") {
      findings.push(finding("VS-OCI-004", where));
    } else if (key === "net.ipv4.tcp_mtu_probing" && value === "0") {
      findings.push(finding("VS-SEC-003", where));
    }
  }
  return findings;
}

// Join shell continuations while keeping the first physical line for diagnostics.
function* routerCommands(content: string) {
  let pending = "";
  let start = 1;
  for (const [index, raw] of content.split(/\r?\n/).entries()) {
    if (!pending) start = index + 1;
    // A comment ends the physical line even if it ends in a backslash.
    const text = pending + raw.replace(/"[^"]*"|'[^']*'|(?:^|\s)#.*/g,
      part => part.trimStart().startsWith("#") ? "" : part);
    if (text.endsWith("\\")) {
      pending = text.slice(0, -1);
      continue;
    }
    pending = "";
    for (const part of text.split(/[;&|]/)) {
      const command = part.replace(/['"]/g, "").trim();
      if (command) yield { command, line: start };
    }
  }
}

/** Static script diagnostics are separate from the scored snapshot rules. Never echo script contents. */
export function auditRouterScriptText(content: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
  function reject(line: number, title: string, titleZh: string, message: string, messageZh: string) {
    findings.push({
      ruleId: "VS-RTR-SCRIPT", severity: "error", category: "router", evidence: "#" + line,
      title, titleZh, message, messageZh,
      recommendation: "Remove this command and preserve the existing router configuration.",
      recommendationZh: "删除该命令并保留路由器现有配置。"
    });
  }
  for (const { command, line } of routerCommands(content)) {
    if (firewallFlush.test(command)) {
      reject(line, "Firewall flush", "清空防火墙",
        "Flushing rules can interrupt SSH and expose services.", "清空规则可能中断 SSH 并暴露服务。");
    }
    if (/(?:^|\s|\/)uci\s+(?:\S+\s+)*(?:set\s+network\.lan\.(?:ipaddr|gateway)|delete\s+network\.lan)(?=[.=\s]|$)/.test(command)) {
      reject(line, "LAN configuration change", "修改 LAN 配置",
        "Changing or deleting the LAN configuration can cut off router access.", "修改或删除 LAN 配置可能导致路由器失联。");
    }
    if (/(?:^|\s)(?:\/(?:usr\/)?s?bin\/)?passwd(?:\s|$)/.test(command)) {
      reject(line, "Password change", "修改密码",
        "Changing a password may lock out the administrator.", "修改密码可能导致管理员无法登录。");
    }
  }
  return findings;
}

interface SshBlock {
  line: number;
  universal: boolean;
  interval?: number;
}

function intervalSeconds(text: string): number {
  const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
  if (!/^(?:\d+[smhdw])*\d+[smhdw]?$/.test(text)) return NaN;
  let seconds = 0;
  for (const part of text.matchAll(/(\d+)([smhdw]?)/g)) {
    seconds += Number(part[1]) * (units[part[2]!] ?? 1);
  }
  return seconds;
}

export function auditSshConfigText(content: string, clientOs: ClientOs): AuditFinding[] {
  const findings: AuditFinding[] = [];
  let block: SshBlock = { line: 0, universal: true };
  const blocks = [block];
  for (const { text, line } of lines(content)) {
    const [key, value, extra] = text.toLowerCase().split(/\s*=\s*|\s+/, 3);
    if (key === "host" || key === "match") {
      const universal = !extra && (key === "host" ? value === "*" : value === "all");
      block = { line, universal };
      blocks.push(block);
    } else if (key === "serveraliveinterval" && block.interval === undefined) {
      block.interval = intervalSeconds(value ?? "");
    } else if (clientOs === "windows" && (key === "controlmaster" || key === "controlpersist") && value !== "no") {
      if (!findings.some(item => item.ruleId === "VS-SSH-002")) {
        findings.push(finding("VS-SSH-002", "#" + line, "warning"));
      }
    }
  }
  // First applicable value wins. A trailing Host * can supply a missing
  // interval, but cannot override one already set by a specific host.
  const defaults = blocks.find(b => b.universal && b.interval !== undefined);
  const reported = new Set<number>();
  for (const target of blocks.length > 1 ? blocks.slice(1) : blocks) {
    const source = defaults && (target.interval === undefined || defaults.line < target.line) ? defaults : target;
    const seconds = source.interval;
    if (seconds !== undefined && seconds > 0 && seconds <= 60) continue;
    if (reported.has(source.line)) continue;
    reported.add(source.line);
    const prefix = source.line ? "#" + source.line + " " : "";
    findings.push(finding("VS-SSH-003", prefix + "ServerAliveInterval"));
  }
  return findings;
}
