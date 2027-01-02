import { ROUTER_PROFILES, analyzeRouterAndPlan, type RouterProfileId, type TuningMode } from "@vps-smooth/core";
import { renderRouterSpecs, renderVpsSpecs } from "./device-specs.js";
import { devices, routerState, tuningPlan } from "./plans.js";
import type { Device, SshErrorCode, State } from "./state.js";
import { activeClass, button, escape, field, finding, heading, icon, selected, toggle, type T } from "./ui.js";

export function connectionActions(s: State, device: Device, t: T) {
  const { state } = s.connStatus[device];
  const labels = {
    idle: t("未连接", "Not connected"), connecting: t("连接中…", "Connecting…"),
    connected: t("已连接", "Connected"), error: t("登录失败", "Login failed")
  };
  const tone = { idle: "muted", connecting: "info", connected: "good", error: "error" }[state];
  const connected = state === "connected";
  const label = connected ? t("重新连接", "Reconnect") : state === "connecting" ? labels.connecting : t("连接登录", "Connect");
  return `<span class="badge connBadge ${tone}" role="status">${labels[state]}</span>
    ${button("connect-" + device, label, connected ? "reset" : "terminal", connected ? "" : "primary", state === "connecting")}`;
}

export function loginError(t: T, code?: SshErrorCode) {
  switch (code) {
    case "host-key-changed":
      return t("远端主机 SSH 指纹已变更（路由器重刷固件或 VPS 重装系统后常见），本机 known_hosts 拒绝连接。",
        "Remote SSH host key has changed (common after flashing OpenWrt or rebuilding a VPS).");
    case "auth-failed":
      return t("SSH 身份验证被拒绝：请检查用户名、密码或私钥是否匹配（OpenWrt 请确认已允许密码登录）。",
        "SSH authentication failed. Check username, password, or private key.");
    case "connection-refused":
      return t("目标端口拒绝连接：请检查端口号以及设备上的 SSH / Dropbear 服务是否已开启。",
        "Connection refused. Verify the port and ensure sshd or Dropbear is running.");
    case "timeout":
      return t("连接超时：目标 IP 不可达或防火墙拦截了该端口。",
        "Connection timed out. Target may be unreachable or blocked by a firewall.");
    case "host-unreachable":
      return t("无法解析或到达目标地址：请检查 IP / 主机名与本机网络连接。",
        "Host unreachable or DNS lookup failed. Check the address and network.");
    case "key-permissions":
      return t("本机私钥文件权限过宽，OpenSSH 拒绝加载（Windows 可用 icacls 收紧为仅当前用户可读）。",
        "Private key permissions are too open for OpenSSH.");
    case "legacy-algorithm":
      return t("远端 SSH 仅支持旧版密钥或交换算法（老版本 OpenWrt / Dropbear 常见），与本机 OpenSSH 协商失败。",
        "Remote SSH only offers legacy key/KEX algorithms incompatible with local OpenSSH.");
    case "ssh-not-found":
      return t("本机未找到 ssh 客户端，请先启用系统 OpenSSH 客户端。",
        "Local ssh client not found. Enable OpenSSH Client on this computer.");
    default:
      return t("请检查 IP、端口、用户名以及本机免密/私钥/密码是否正确。",
        "Check IP, port, username and authentication settings.");
  }
}

function connectionError(s: State, device: Device, t: T) {
  const { state, errorCode } = s.connStatus[device];
  if (state !== "error") return "";
  const retry = errorCode === "host-key-changed"
    ? button(`reset-host-key-${device}`, t("清除旧指纹并重连", "Reset host key & retry"), "reset", "", !!s.busy)
    : "";
  return `<div class="connError error" role="alert"><span>${loginError(t, errorCode)}</span>${retry}</div>`;
}

function keyEntry(s: State, device: Device, t: T) {
  const placeholder = s.os === "windows"
    ? t("例如 C:\\Users\\你的名字\\Downloads\\oci.key", "e.g. C:\\Users\\you\\Downloads\\oci.key")
    : t("例如 ~/.ssh/oci.key", "e.g. ~/.ssh/oci.key");
  const hint = t("填写或点击「浏览…」选择本机私钥文件（如甲骨文 .key / .pem，绝不上传内容）。Windows 可右键私钥 →「复制文件地址」直接粘贴，自动去除引号。",
    "Enter or click Browse to select a local SSH private key (.key / .pem, never uploaded). Quoted Windows paths are cleaned automatically.");
  const path = device === "vps" ? s.keyPath : s.router.keyPath;
  return `<div class="keyEntry">
    <div class="keyPicker">
      ${field("keyPath", t("本机私钥完整路径", "Full local key path"), path, { placeholder })}
      ${button("pick-key-" + device, t("浏览…", "Browse…"), "folder")}
    </div>
    <small class="keyHint">${icon("shield")}<span>${hint}</span></small>
  </div>`;
}

function connectionCard(s: State, device: Device, t: T) {
  const vps = device === "vps";
  const conn = vps ? s : s.router;
  const { state } = s.connStatus[device];
  const auth = { agent: t("本机免密", "SSH Agent"), key: t("私钥文件", "Key file"), password: t("密码", "Password") };
  const agentHint = t("复用本机 ssh-agent 或 ~/.ssh 中的密钥，无需输入密码。",
    "Reuse keys from your local ssh-agent or ~/.ssh without entering a password.");
  return `<article class="connection stack" data-device="${device}">
    <div class="row connectionHead">
      <h3 class="row">${icon(vps ? "server" : "network")}${vps ? "VPS" : t("旁路由 / 软路由", "Router")}
        <small>${vps ? "SSH" : "OpenWrt · ImmortalWrt · Linux"}</small></h3>
      <div class="row connectionActions">${connectionActions(s, device, t)}</div>
    </div>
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
      ${conn.authMode === "password" ? `<label class="field">${auth.password}
          <span class="control"><input type="password" autocomplete="new-password" spellcheck="false" data-password="${device}"></span></label>` : ""}
    </div>
    ${conn.authMode === "key" ? keyEntry(s, device, t) : ""}
    ${connectionError(s, device, t)}
    ${state === "connected" && vps && s.vpsRemote ? renderVpsSpecs(s.vpsRemote, t) : ""}
    ${state === "connected" && !vps && s.snapshot ? renderRouterSpecs(s.snapshot, t) : ""}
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
  "openwrt-arm-side": ["OpenWrt 旁路由（ARM / x86 / 虚拟机）", "OpenWrt side router (ARM / x86 / VM)"],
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
  return `<section class="glass panel" data-router-audit>
    ${heading("network", t("路由器体检", "Router audit"), s.mode === "router-only" ? routerSelect(s, t) : "")}
    ${ready ? `<div class="row spread"><b>${escape(snapshot.distro ?? routerName(s.routerProfile, t))}</b>
      <span class="badge">${s.local ? t("实测数据", "Live result") : t("预设模拟", "Preset")} · ${plan.summary.score}/100 · ${plan.summary.grade}</span></div>
      <p class="snapshot">WAN MTU ${snapshot.wanMtu ?? "—"} · qdisc ${escape(snapshot.defaultQdisc ?? "—")} · conntrack ${snapshot.conntrackCount ?? "—"} / ${snapshot.conntrackMax ?? "—"}</p>
      ${plan.findings.map(f => finding(s, f)).join("")}` : `<p>${t("登录或点击「一键实测」读取路由器快照。", "Connect or select Probe now to inspect the router.")}</p>`}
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
