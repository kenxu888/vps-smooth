import { getVpsProfile, type Locale, type OptimizationPlan, type SysctlParam } from "@vps-smooth/core";
import { GENERATOR_VERSION, measurement, ramLimit, singleLine, translate } from "./format.js";

const groups: Record<SysctlParam["category"], [string, string]> = {
  congestion: ["Congestion control and pacing", "拥塞控制与发送节奏"],
  buffers: ["Socket buffers", "套接字缓冲区"],
  mtu: ["Path MTU", "路径 MTU"],
  queue: ["Listen queues", "监听队列"],
  keepalive: ["TCP keepalives", "TCP 保活"],
  memory: ["Memory pressure", "内存压力"]
};

// These lines also go into a privileged script's literal here-document.
export function sysctlEntry({ key, value }: SysctlParam): string {
  if (!/^(?:net\.(?:ipv4|core)|vm)\.[a-z0-9_]+$/.test(key) ||
      !/^(?:[a-z][a-z0-9_]*|\d+(?: \d+)*)$/.test(value)) {
    throw new TypeError("Invalid sysctl entry");
  }
  return key + " = " + value;
}

export function generateSysctlConf(plan: OptimizationPlan, options: { locale?: Locale } = {}): string {
  const t = translate(options.locale);
  const profile = getVpsProfile(plan.profile.id);
  const { summary, sysctl } = plan;
  const lines = [
    `# VPS Smooth v${GENERATOR_VERSION} · ${t("Generated", "生成日期")} ${new Date().toISOString().slice(0, 10)} UTC`,
    `# ${t(profile.label, profile.labelZh)} (${profile.id}) · ${t("RAM cap", "内存上限")} ${ramLimit(plan)} MiB`,
    `# RTT ${measurement(summary.effectiveRttMs, " ms")} · BDP ${measurement(summary.bdpMb, " MiB")}`
  ];
  for (const category of new Set(sysctl.map(p => p.category))) {
    lines.push("", "# " + t(...groups[category]));
    for (const param of sysctl.filter(p => p.category === category)) {
      lines.push("# " + singleLine(t(param.reason, param.reasonZh)), sysctlEntry(param));
    }
  }
  return lines.join("\n") + "\n";
}
