import { ROUTER_PROFILES, analyzeRouterAndPlan, type RouterProfileId, type TuningMode } from "@vps-smooth/core";
import { devices, routerState, tuningPlan } from "./plans.js";
import type { Device, State } from "./state.js";
import { activeClass, button, escape, field, finding, heading, icon, selected, toggle, type T } from "./ui.js";

function connectionCard(s: State, device: Device, t: T) {
  const vps = device === "vps";
  const conn = vps ? s : s.router;
  const auth = { agent: t("本机免密", "SSH Agent"), key: t("私钥文件", "Key file"), password: t("密码", "Password") };
  const agentHint = t("复用本机 ssh-agent 或 ~/.ssh 中的密钥，无需输入密码。",
    "Reuse keys from your local ssh-agent or ~/.ssh without entering a password.");
  return `<article class="connection stack" data-device="${device}">
    <h3 class="row">${icon(vps ? "server" : "network")}${vps ? "VPS" : t("旁路由 / 软路由", "Router")}
      <small>${vps ? "SSH" : "OpenWrt · ImmortalWrt · Linux"}</small></h3>
    <div class="endpoint">
      ${field("host", t("IP 或主机名", "IP or hostname"), conn.host, { placeholder: vps ? "vps.example.com" : "192.168.1.1" })}
      ${field("port", t("端口", "Port"), conn.port, { min: 1, max: 65535 })}
      ${field("user", t("用户名", "Username"), conn.user)}
    </div>
    <div class="auth">
      <div class="segments row" role="group" aria-label="${t("认证方式", "Authentication")}">
        ${Object.entries(auth).map(([key, label]) =>
          `<button type="button" data-auth="${key}" aria-pressed="${conn.authMode === key}"
            class="${activeClass(conn.authMode === key)}"${key === "agent" ? ` title="${agentHint}"` : ""}>${label}</button>`).join("")}
      </div>
      ${conn.authMode === "key" ? field("keyPath", t("本机私钥路径", "Local key path"), conn.keyPath) :
        conn.authMode === "password" ? `<label class="field">${auth.password}
          <span class="control"><input type="password" autocomplete="new-password" spellcheck="false" data-password="${device}"></span></label>` : ""}
    </div>
  </article>`;
}

const modes: TuningMode[] = ["vps-only", "router-only", "dual-sync"];
export function workbench(s: State, t: T) {
  const aliases = devices(s.mode).map(device => s.writtenAliases[device]).filter(Boolean);
  const labels = [t("仅调 VPS", "VPS only"), t("仅调旁·软路由", "Router only"), t("VPS + 旁软路由双向优调", "VPS + Router sync")];
  const selector = `<div class="segments row modes" role="group" aria-label="${t("优调模式", "Tuning mode")}">
    ${modes.map((mode, i) => `<button data-mode="${mode}" aria-pressed="${s.mode === mode}" class="${activeClass(s.mode === mode)}">${labels[i]}</button>`).join("")}
  </div>`;
  const rollback = button("rollback", t("一键远程回滚", "Remote rollback"), "reset", "", !s.local && !s.result);
  if (!s.local) return `<section class="panel glass workbench offline">
    ${selector}<div class="row actions">
      ${button("simulate", t("演练一键优调对比", "Simulate one-click tuning"), "spark", "primary")}${rollback}
    </div>
    <small>${t("离线演练使用示例测量，写入与回滚均不会连接设备。", "Offline demo uses sample measurements. No changes are sent to devices.")}</small>
  </section>`;
  return `<section class="panel glass workbench stack">
    <div class="row spread">${heading("terminal", t("本地连接", "Local connections"))}${selector}</div>
    <div class="connections ${s.mode === "dual-sync" ? "two" : ""}">${devices(s.mode).map(d => connectionCard(s, d, t)).join("")}</div>
    <div class="row spread probeOptions">
      <small>${icon("shield")}${t("密码仅保留在本页内存中，只发给本机 CLI 用于 SSH 连接。切换目标或关闭页面即清除。", "Passwords stay in page memory and go only to the local CLI for SSH. Changing targets or closing the page clears them.")}</small>
      ${s.mode !== "router-only" ? `<div class="row">${field("count", t("采样次数", "Samples"), s.count, { min: 1, max: 30 })}
        ${toggle("includePmtu", t("探测路径 MTU", "Probe path MTU"), s.includePmtu)}</div>` : ""}
    </div>
    <div class="row actions">
      ${button("measure", t("一键实测", "Probe now"), "pulse")}
      ${button("apply-ssh-config", t("一键写入本机 ~/.ssh/config", "Write ~/.ssh/config"), "terminal")}
      ${button("remove-ssh-config", t("撤销写入", "Undo write"), "reset")}
      ${button("preview", t("预览并一键优调", "Preview & tune"), "spark", "primary")}
      ${rollback}
    </div>
    ${aliases.length ? `<small class="hostname">${t("撤销写入将移除以下别名", "Undo will remove")} · ${escape(aliases.join(" · "))}</small>` : ""}
    ${s.busy ? `<p role="status">${t("正在等待本机 CLI 完成操作…", "Waiting for the local CLI…")}</p>` : ""}
  </section>`;
}

const names = {
  "openwrt-arm-side": ["OpenWrt ARM 旁路由 N1", "OpenWrt ARM side router N1"],
  "openwrt-x86-main": ["OpenWrt x86 软路由", "OpenWrt x86 router"],
  "linux-gateway": ["Linux 网关", "Linux gateway"]
} as const;
function routerName(id: RouterProfileId, t: T) {
  return t(names[id][0], names[id][1]);
}

export function routerSelect(s: State, t: T) {
  return `<label class="field">${t("路由器规格", "Router profile")}
    <select name="routerProfile">${ROUTER_PROFILES.map(p =>
      `<option value="${p.id}"${selected(p.id === s.routerProfile)}>${routerName(p.id, t)}</option>`).join("")}
    </select></label>`;
}

export function routerProfiles(s: State, t: T) {
  return `<section class="glass panel">
    ${heading("network", t("旁路由 / 软路由", "Router profile"), "<small>OpenWrt · ImmortalWrt · Linux</small>")}
    <div class="three profiles">${ROUTER_PROFILES.map(p =>
      `<button class="profile${activeClass(p.id === s.routerProfile)}" data-router-profile="${p.id}" aria-pressed="${p.id === s.routerProfile}">
        <span class="row"><b>${icon("chip")}${routerName(p.id, t)}</b>${p.id === s.routerProfile ? icon("check") : ""}</span>
        <small>${p.defaultRamMb / 1024} GB RAM · conntrack ${p.defaultConntrackMax}</small>
      </button>`).join("")}</div>
  </section>`;
}

export function routerAudit(s: State, t: T) {
  const snapshot = routerState(s);
  const plan = analyzeRouterAndPlan(snapshot, { profileId: s.routerProfile });
  const ready = !s.local || s.snapshot;
  return `<section class="glass panel">
    ${heading("network", t("路由器体检", "Router audit"), s.mode === "router-only" ? routerSelect(s, t) : "")}
    ${ready ? `<div class="row spread"><b>${escape(snapshot.distro ?? routerName(s.routerProfile, t))}</b>
      <span class="badge">${s.local ? t("实测数据", "Live result") : t("预设模拟", "Preset")} · ${plan.summary.score}/100 · ${plan.summary.grade}</span></div>
      <p class="snapshot">WAN MTU ${snapshot.wanMtu ?? "—"} · qdisc ${escape(snapshot.defaultQdisc ?? "—")} · conntrack ${snapshot.conntrackCount ?? "—"} / ${snapshot.conntrackMax ?? "—"}</p>
      ${plan.findings.map(f => finding(s, f)).join("")}` : `<p>${t("点击「一键实测」读取路由器快照。", "Probe now to inspect the router.")}</p>`}
  </section>`;
}

export function alignment(s: State, t: T) {
  if (s.mode !== "dual-sync") return "";
  let plan;
  try { plan = tuningPlan(s); } catch { return ""; }
  const a = plan.alignment!;
  return `<section class="glass panel">
    ${heading("layers", t("双端协同对齐", "Dual-sync alignment"), `<span class="badge">${t("规划", "Plan")} · ${plan.combinedScore}/100</span>`)}
    <div class="three">
      <article class="reason"><b>MTU / MSS</b><p>MTU ${a.effectiveMtu} · mtu_fix ${a.routerMtuFix ? "1" : t("待确认", "Check")} · VPS probing ${a.vpsMtuProbing}</p></article>
      <article class="reason"><b>BBR / AQM</b><p>${escape(a.congestionPair)}<br>${escape(a.qdiscPair)}</p></article>
      <article class="reason"><b>${t("三方保活", "Three-way")} · KeepAlive</b><p>SSH ${a.sshServerAliveSec}s · VPS ${a.vpsKeepaliveSec}s · NAT ${a.routerConntrackTimeoutSec}s</p></article>
    </div>
  </section>`;
}
