import { VPS_PROFILES, computeSysctlPlan, createSimulatedProbe, type ClientOs } from "@vps-smooth/core";
import { generateDualOptimizationBundle, generateSshConfig } from "@vps-smooth/generator";
import { active, currentPlan, example, files, routerFiles, type State } from "./state.js";
import { fileTabs, tuningPlan } from "./plans.js";
import { alignment, routerProfiles, workbench } from "./workbench.js";
import { activeClass, button, escape, field, heading, icon, profileName, toggle, translate, type T } from "./ui.js";

export function highlight(text: string, markdown = false) {
  return text.split("\n").map(line => {
    if (/^\s*#/.test(line)) return `<span class="${markdown ? "keyword" : "comment"}">${escape(line)}</span>`;
    const match = /^(\s*)([\w./-]+)(.*)$/.exec(line);
    if (!match) return escape(line);
    const rest = match[3]!.split(/(\$\w+|\b\d+\b)/).map((part, i) =>
      i % 2 ? `<span class="literal">${escape(part)}</span>` : escape(part));
    return match[1] + `<span class="keyword">${escape(match[2])}</span>` + rest.join("");
  }).join("\n");
}

export function artifact(s: State) {
  if (s.view === "ssh") {
    const generated = generateSshConfig(currentPlan(s), { locale: s.locale });
    return { name: "ssh_config", content: s.draft ?? generated };
  }
  const bundle = generateDualOptimizationBundle(tuningPlan(s), {
    locale: s.locale, hardenSsh: s.hardenSsh, applyFirewall: s.applyFirewall
  });
  const tab = s.tab in fileTabs(s.mode) ? s.tab : s.mode === "router-only" ? "routerApplyScript" : "applyScript";
  const content = tab === "dualAuditPlanMarkdown" ? bundle.dualAuditPlanMarkdown :
    tab in routerFiles ? bundle.router![tab as keyof typeof routerFiles] : bundle.vps![tab as keyof typeof files];
  return { name: fileTabs(s.mode)[tab]!, content, safety: bundle.safety };
}

export function viewer(s: State) {
  const t = translate(s.locale);
  const ssh = s.view === "ssh";
  try {
    const { name, content, safety } = artifact(s);
    const safe = !safety || safety.passed;
    const status = !safety ? "" : safety.passed
      ? `<div class="safety good row">${icon("shield")}${s.mode === "vps-only" ? t("防锁死校验通过 · 零 iptables -F · 保留 SSH 端口 · 一键可回滚",
        "Safety checks passed · No iptables -F · SSH port preserved · Rollback included") :
        t("防锁死校验通过 · 保留 LAN 和 SSH 设置 · 一键可回滚", "Safety checks passed · LAN and SSH access preserved · Rollback included")}</div>`
      : `<div class="safety error">${escape([...safety.errors, ...safety.warnings].join(" · "))}</div>`;
    const title = ssh ? `<strong class="row">${icon("terminal")}~/.ssh/config</strong>` :
      `<div class="row tabs">${Object.entries(fileTabs(s.mode)).map(([id, label]) =>
        `<button data-tab="${id}" aria-pressed="${name === label}" class="${activeClass(name === label)}">${label}</button>`).join("")}</div>`;
    return `${status}<div class="editor">
      <div class="row toolbar">${title}
        <div class="row">
          ${ssh ? button("restore", t("还原", "Restore"), "reset") : ""}
          ${button("copy", t("复制", "Copy"), "copy", "", !safe)}
          ${button("download", t("下载", "Download"), "download", "", !safe)}
        </div>
      </div>
      <div class="code${ssh ? " editable" : ""}">
        <pre${ssh ? ' aria-hidden="true"' : ' tabindex="0"'}><code>${highlight(content, name.endsWith(".md"))}${ssh ? "\n" : ""}</code></pre>
        ${ssh ? `<textarea name="editor" wrap="off" aria-label="SSH config" autocomplete="off" spellcheck="false">${escape(content)}</textarea>` : ""}
      </div></div>`;
  } catch {
    return `<p role="alert" class="safety error">${t("无法生成，请检查 SSH 别名、用户、跳板机及端口（1–65535）。",
      "Check the SSH alias, user, ProxyJump and ports (1–65535).")}</p>`;
  }
}

export function sshView(s: State, t: T) {
  const ssh = currentPlan(s).sshClient;
  const os: [ClientOs, string][] = [["windows", "Windows"], ["macos", "macOS"], ["linux", "Linux"]];
  const reasons = [
    ["ControlMaster", !ssh.controlMaster ?
      t("Windows OpenSSH 不支持 Unix 套接字复用，请分别建立连接。", "Windows OpenSSH lacks Unix socket multiplexing. Open separate connections.") :
      t("复用已认证连接 10 分钟，加快后续登录。", "Reuse the authenticated connection for 10 minutes to speed up subsequent logins.")],
    ["ServerAliveInterval " + ssh.serverAliveInterval, ssh.serverAliveInterval === 15 ?
      t("链路不稳定，缩短保活间隔以刷新 NAT 映射。", "Shorter keepalives refresh NAT mappings on unstable links.") :
      t("每 30 秒检查空闲连接，减少保活流量。", "Check idle connections every 30 seconds to limit keepalive traffic.")],
    ["AddressFamily " + ssh.addressFamily, ssh.addressFamily === "any" ?
      t("未测得可用协议栈，保留自动选择。", "No reachable stack measured. Leave selection automatic.") :
      t("先比较丢包率，再比较 P95 和 P50 延迟，选用更稳定的协议栈。", "Prefer the stack with less loss, then lower P95 and P50 latency.")],
    ["IPQoS cs0", t("使用普通流量标记，降低交互流量被限速的风险。", "Best-effort marking reduces the risk of interactive traffic throttling.")]
  ];
  return `<div class="layout">
    <aside class="glass panel controls">
      ${heading("terminal", t("SSH 丝滑配置", "SSH Client"))}
      <p class="hostname">${escape(active(s).host)}</p>
      <div class="stack">
        <div class="segments row">${os.map(([id, label]) =>
          `<button class="${activeClass(id === s.os)}" aria-pressed="${id === s.os}" data-os="${id}">${label}</button>`).join("")}</div>
        ${field("alias", t("主机别名", "Host Alias"), s.alias, { placeholder: ssh.hostAlias })}
        ${field("user", t("SSH 用户", "SSH User"), s.user, { placeholder: ssh.user })}
        ${field("sshPort", t("端口", "Port"), s.sshPort, { min: 1, max: 65535 })}
        ${field("proxyJump", "ProxyJump", s.proxyJump, { placeholder: t("可选", "Optional") })}
        <small>${t("可以直接编辑配置。更改参数会重新生成内容。", "Edit the config directly. Changing settings regenerates it.")}</small>
      </div>
    </aside>
    <div class="panels">
      <section class="glass panel" id="viewer">${viewer(s)}</section>
      <section class="glass panel">${heading("spark", t("配置依据", "Why these settings"))}
        <div class="two">${reasons.map(([key, reason]) => `<article class="reason"><b>${key}</b><p>${reason}</p></article>`).join("")}</div>
      </section>
    </div>
  </div>`;
}

// Saturate the BDP calculation so each tile shows the core's profile ceiling, independent of the active host.
const capacityProbe = createSimulatedProbe({ rttMs: 100, sampleCount: 1 });
const profiles = VPS_PROFILES.map(profile => {
  const params = computeSysctlPlan(capacityProbe, profile, 100000);
  const limit = params.find(p => p.key === "net.core.rmem_max")!;
  return { profile, cap: Number(limit.value) / 1024 ** 2 };
});

export function serverView(s: State, t: T) {
  return `<div class="panels">
    ${workbench(s, t)}
    ${s.mode !== "router-only" ? `<section class="glass panel">
      ${heading("server", t("VPS 规格", "VPS profile"), `<span class="hostname">${example(s) ? t("示例", "Sample") + " · " : ""}${escape(active(s).host)} · ${s.bandwidth} Mbps</span>`)}
      <div class="three profiles">${profiles.map(({ profile: p, cap }) =>
        `<button class="profile${activeClass(p.id === s.profile)}" data-profile="${p.id}" aria-pressed="${p.id === s.profile}">
          <span class="row"><b>${icon("chip")}${profileName(t, p)}</b>${p.id === s.profile ? icon("check") : ""}</span>
          <small>${p.vcpus} vCPU · ${p.ramMb / 1024} GB RAM · ${t("BDP 窗口上限", "BDP window cap")} ${cap} MiB</small></button>`).join("")}
      </div>
      <hr>
      <div class="options">
        <div class="stack">
          ${toggle("hardenSsh", t("SSH 安全加固 (仅检测公钥后禁密码)", "Harden SSH (disable passwords only after detecting a public key)"), s.hardenSsh)}
          ${toggle("applyFirewall", t("包含 OCI 防锁死 iptables 规则", "Include OCI lockout-safe iptables rules"), s.applyFirewall)}
        </div>
        ${field("ports", t("额外开放 TCP 端口", "Extra TCP ports"), s.ports, { placeholder: "80, 443", disabled: !s.applyFirewall })}
      </div>
    </section>` : ""}
    ${s.mode !== "vps-only" ? routerProfiles(s, t) : ""}
    ${alignment(s, t)}
    <section class="glass panel" id="viewer">${viewer(s)}</section>
  </div>`;
}
