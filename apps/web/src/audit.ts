import { PRESET_SCENARIOS, RULE_CATALOG, VPS_PROFILES, type OptimizationPlan } from "@vps-smooth/core";
import { latency, meter, ring } from "./charts.js";
import { active, currentPlan, example, type State } from "./state.js";
import { routerAudit, routerSelect, workbench } from "./workbench.js";
import {
  button, dropzone, escape, field, finding, heading, icon, num, profileName, selected, translate, type Icon, type T
} from "./ui.js";

function liveControls(s: State, t: T) {
  const disabled = !!s.busy;
  return `<div class="stack">
    <details><summary>${t("SSH 只读校准", "Read-only SSH calibration")}</summary>
      <div class="stack">
      <small>${example(s) ? t("请先实测或导入目标主机。", "Probe or import the target first.") :
        t("只读取当前主机的系统信息。", "Read system details from the active host.")}</small>
      ${field("inspectTarget", "user@host", s.inspectTarget, { placeholder: "user@" + (s.host || "host"), disabled: disabled || example(s) })}
      ${button("inspect", s.busy === "inspect" ? t("校准中…", "Inspecting…") : t("只读校准", "Inspect"), "terminal", "", disabled || example(s))}
      </div>
    </details>
  </div>`;
}

function simulator(s: State, t: T) {
  const ms = { min: 0, max: 60000, step: .01, unit: "ms" };
  return `<div class="stack">
    <div class="row spread"><h3 class="row">${icon("wave")}${t("链路模拟器", "Link simulator")}</h3>
      <small class="realtime">${t("实时计算", "Real-time")}</small></div>
    <div class="two">
      ${field("rtt", "IPv4 RTT", s.sim.rtt, ms)}
      ${field("rtt6", "IPv6 RTT", s.sim.rtt6, { ...ms, optional: true, placeholder: t("可选", "Optional") })}
      ${field("jitter", t("抖动", "Jitter"), s.sim.jitter, ms)}
      ${field("loss", t("丢包率", "Loss"), s.sim.loss, { min: 0, max: 100, step: .1, unit: "%" })}
      ${field("mtu", t("路径 MTU", "Path MTU"), s.sim.mtu, { min: 1280, max: 1500, unit: "B" })}
      ${bandwidth(s, t)}
    </div>
  </div>`;
}

function bandwidth(s: State, t: T) {
  return field("bandwidth", t("带宽", "Bandwidth"), s.bandwidth, { min: .1, max: 1000000, step: .1, unit: "Mbps" });
}

function controls(s: State, t: T) {
  const reset = t("重置参数", "Reset settings");
  return `<aside class="glass panel controls">
    ${heading("sliders", t("链路参数", "Link settings"),
      `<button class="round" data-action="reset" title="${reset}" aria-label="${reset}">${icon("reset")}</button>`)}
    <div class="stack">
      <label class="field">${t("预设场景", "Preset scenario")}
        <select name="preset">
          ${s.preset ? "" : `<option value="" selected disabled>${t("自定义报告", "Custom report")}</option>`}
          ${PRESET_SCENARIOS.map(p => `<option value="${p.id}"${selected(p.id === s.preset)}>${t(p.labelZh, p.label)}</option>`).join("")}
        </select>
      </label>
      <label class="field">${t("服务器规格", "Server profile")}
        <select name="profile">${VPS_PROFILES.map(p => `<option value="${p.id}"${selected(p.id === s.profile)}>${profileName(t, p)}</option>`).join("")}</select>
      </label>
      ${s.local ? bandwidth(s, t) : ""}
      ${s.mode === "dual-sync" ? routerSelect(s, t) : ""}
    </div>
    <hr>
    ${s.local ? liveControls(s, t) : simulator(s, t)}
    <hr>
    ${dropzone(t)}
  </aside>`;
}

function health(s: State, plan: OptimizationPlan, t: T) {
  const m = plan.summary;
  const source = {
    live: t("实测数据", "Live result"), import: t("导入数据", "Imported"),
    preset: t("预设模拟", "Preset"), simulation: t("模拟数据", "Simulated")
  };
  const dimensions = {
    latency: t("延迟", "Latency"), stability: t("稳定性", "Stability"), mtu: "MTU",
    oci: t("OCI 适配", "OCI fit"), ssh: "SSH", security: t("安全", "Security"), router: t("路由器", "Router")
  };
  const colors = ["blue", "cyan", "purple", "orange", "indigo", "teal"];
  const icons: Icon[] = ["clock", "pulse", "layers", "server", "terminal", "shield"];
  function kpi(name: Icon, title: string, color: string, value: string) {
    return `<div class="kpi ${color}"><span class="row">${icon(name)}${title}</span><b>${value}</b></div>`;
  }
  const host = s.reports.length > 1
    ? `<select name="node" aria-label="${t("当前节点", "Active node")}">${s.reports.map((r, i) =>
      `<option value="${i}"${selected(s.index === i)}>${escape(r.label || r.host)} · #${i+1}</option>`).join("")}</select>`
    : `<span class="row hostname">${icon("server")}${escape(active(s).host)}</span>`;
  const remote = active(s).remote;
  return `<section class="glass panel health">
    ${heading("speed", t("链路健康度", "Link health") + `<span class="badge ${s.source === "live" ? "good" : ""}">${source[s.source]}</span>`, host)}
    <div class="healthBody">
      ${ring(t, m)}
      <div class="dimensions">${m.dimensionScores.map(({ category, score }, i) =>
        `<div class="${colors[i]}"><div class="row"><span class="row">${icon(icons[i]!)}${dimensions[category]}</span><b>${score}</b></div>
          ${meter(score)}</div>`).join("")}</div>
    </div>
    <div class="kpis">
      ${kpi("globe", t("优选协议栈", "Preferred stack"), "blue", m.preferredFamily === "none" ? "—" : "IPv" + m.preferredFamily)}
      ${kpi("clock", t("P50 / P95 延迟", "P50 / P95 latency"), "purple", `${num(m.effectiveRttMs)} <i>/</i> ${num(m.p95RttMs)} <small>ms</small>`)}
      ${kpi("pulse", t("抖动 / 丢包", "Jitter / Loss"), "teal", `${num(m.jitterMs)} <small>ms</small> <i>/</i> ${num(m.lossRate*100)}<small>%</small>`)}
      ${kpi("layers", t("有效 MTU / BDP", "MTU / BDP"), "orange", `${m.effectiveMtu} <i>/</i> ${num(m.bdpMb)} <small>MiB</small>`)}
    </div>
    ${remote && !example(s) ? `<p class="snapshot row">${icon("chip")}${t("系统快照", "System snapshot")} · ${escape([remote.arch, remote.kernel, num(remote.ramMb, " MiB"), remote.congestionControl].filter(Boolean).join(" · "))}</p>` : ""}
  </section>`;
}

function visualization(s: State, { summary, probe }: OptimizationPlan, t: T) {
  const { ipv4, ipv6, sshBanner: ssh, pmtu } = probe;
  const stack = summary.preferredFamily === 6 ? ipv6 : ipv4;
  const max = Math.max(ipv4?.p50Ms ?? 0, ipv6?.p50Ms ?? 0, 1);
  const status = {
    skipped: t("未探测", "Skipped"), error: t("失败", "Failed"),
    measured: num(pmtu?.mtu, " B"), "icmp-blocked": t("ICMP 受限", "ICMP blocked")
  };
  const banner = !ssh ? "—" : ssh.reachable ? ssh.banner || ssh.software || t("可达", "Reachable") : t("不可达", "Unreachable");
  return `<section class="glass panel">
    ${heading("pulse", t("延迟与双栈分析", "Latency & dual stack"),
      `<div class="row badges"><span class="badge">SSH Banner · ${escape(banner)}${ssh?.bannerMs !== undefined ? " · " + num(ssh.bannerMs, " ms") : ""}</span>
      <span class="badge">PMTU · ${status[pmtu?.status ?? "skipped"]}</span></div>`)}
    <div class="analysis">
      <div><div class="row spread"><h3>${t("RTT 采样", "RTT samples")} <small>ms</small></h3>
        <div class="row legend"><span class="teal">P50 ${num(stack?.p50Ms)}</span><span class="purple">P95 ${num(stack?.p95Ms)}</span></div>
      </div>${latency(t, stack)}</div>
      <div class="dual"><h3>${t("双栈延迟", "Dual-stack latency")} <small>P50</small></h3>
      ${[ipv4, ipv6].map((data, i) => {
        const family = i === 0 ? 4 : 6;
        return `<div class="${i === 0 ? "blue" : "teal"}">
          <div class="row spread"><span class="row">IPv${family}${family === summary.preferredFamily ?
            `<small class="good">${icon("check")}${t("优选", "Best")}</small>` : ""}</span>
          <b>${num(data?.p50Ms, " ms")}</b></div>${meter(data?.p50Ms ?? 0, max)}
        </div>`;
      }).join("")}</div>
    </div>
  </section>`;
}

export function findingResults(s: State, plan = currentPlan(s)) {
  const t = translate(s.locale);
  const findings = plan.findings;
  const entries = s.severity === "catalog" ? RULE_CATALOG : findings;
  const items = entries.map(f => findings.find(item => item.ruleId === f.ruleId) ?? f)
    .filter(f => (["catalog", "all"].includes(s.severity) || f.severity === s.severity) &&
      Object.values(f).join(" ").toLowerCase().includes(s.query.trim().toLowerCase()));
  return items.map(f => finding(s, f, findings.includes(f))).join("") ||
    `<p class="empty">${t("没有匹配的诊断项", "No matching findings")}</p>`;
}

function diagnostics(s: State, plan: OptimizationPlan, t: T) {
  const m = plan.summary;
  const filters = [
    ["all", t("全部发现", "All findings"), plan.findings.length],
    ["error", t("严重", "Errors"), m.errorCount], ["warning", t("警告", "Warnings"), m.warningCount],
    ["info", t("提示", "Info"), m.infoCount], ["catalog", t("全部规则", "All rules"), RULE_CATALOG.length]
  ] as const;
  return `<section class="glass panel">
    ${heading("list", t("诊断发现", "Diagnostics") + `<small>${plan.findings.length} / ${RULE_CATALOG.length}</small>`,
      `<div class="row">${button("markdown", t("导出 Markdown", "Export Markdown"), "download")}${button("json", t("导出 JSON", "Export JSON"), "download")}</div>`)}
    <div class="row filters">
      <label class="control">${icon("search")}<input type="search" name="query" aria-label="${t("搜索", "Search")}"
        value="${escape(s.query)}" placeholder="${t("搜索规则、证据或建议", "Search rules, evidence or fixes")}"></label>
      <select name="severity" aria-label="${t("严重程度", "Severity")}">${filters.map(([id, label, count]) =>
        `<option value="${id}"${selected(s.severity === id)}>${label} (${count})</option>`).join("")}</select>
    </div>
    <div id="findings">${findingResults(s, plan)}</div>
  </section>`;
}

export function auditResults(s: State) {
  const t = translate(s.locale);
  const report = active(s);
  const router = s.mode === "dual-sync" ? routerAudit(s, t) : "";
  if (s.source === "live" && report.remote && !report.ipv4 && !report.ipv6 && !report.sshBanner) {
    return `<section class="glass panel">
      ${heading("pulse", t("链路待实测", "Link probe pending"), `<small class="hostname">${escape(report.host)}</small>`)}
      <p>${t("已读取 SSH 系统快照。点击「一键实测」获取 TCP 延迟、丢包率与链路评分。",
        "SSH snapshot collected. Select Probe now to measure TCP latency, packet loss and link health.")}</p>
    </section>` + router;
  }
  const plan = currentPlan(s);
  return health(s, plan, t) + visualization(s, plan, t) + router + diagnostics(s, plan, t);
}

export function audit(s: State, t: T) {
  return `<div class="panels">${workbench(s, t)}
    ${s.mode === "router-only" ? routerAudit(s, t) :
      `<div class="layout">${controls(s, t)}<div class="panels" id="audit-results">${auditResults(s)}</div></div>`}
  </div>`;
}
