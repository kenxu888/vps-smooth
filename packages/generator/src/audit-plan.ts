import { getRouterProfile, getVpsProfile, type DualSyncPlan, type Locale, type OptimizationPlan } from "@vps-smooth/core";
import { firewallChanges } from "./firewall.js";
import { GENERATOR_VERSION, linkLine, measurement, ramLimit, singleLine, translate } from "./format.js";
import { sanitizeAlias } from "./sanitize.js";
import type { ApplyOptions } from "./server-scripts.js";
import { sysctlEntry } from "./sysctl.js";

function cell(value: string): string {
  return singleLine(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/[\\|`*_[\]]/g, "\\$&");
}

function tuningTable({ vps, router, alignment: a }: Pick<DualSyncPlan, "vps" | "router" | "alignment">, locale?: Locale): string[] {
  const t = translate(locale);
  const setting = (key: string) => (vps ?? router)?.sysctl.find(p => p.key === key)?.value;
  const wan = router?.snapshot.wanMtu;
  const validWan = wan && Number.isInteger(wan) && wan >= 68 && wan <= 65535 ? wan : undefined;
  const measured = vps?.probe.pmtu?.status === "measured" && vps.probe.pmtu.mtu;
  const mtu = a?.effectiveMtu ?? vps?.summary.effectiveMtu ?? validWan ?? "—";
  const path = ["MTU " + mtu + (vps && !measured && !validWan ? t(" (assumed)", "（估算）") : "")];
  const timers: string[] = [];
  if (vps) {
    path.push("VPS `tcp_mtu_probing=" + (a?.vpsMtuProbing ?? setting("net.ipv4.tcp_mtu_probing")) + "`");
    timers.push(
      "SSH `ServerAliveInterval` " + (a?.sshServerAliveSec ?? vps.sshClient.serverAliveInterval) + " s × " + vps.sshClient.serverAliveCountMax,
      "VPS `tcp_keepalive_time` " + (a?.vpsKeepaliveSec ?? setting("net.ipv4.tcp_keepalive_time")) + " s"
    );
  }
  if (router) {
    const clamp = a?.routerMtuFix ?? (router.snapshot.mtuFixEnabled || router.uciChanges.some(c => c.option === "mtu_fix" && c.value === "1"));
    path.push(t("MSS clamping", "MSS 钳制") + " " + (clamp ? t("enabled or planned", "已启用或计划启用") : t("verify on router", "请在路由器上核实")));
    timers.push(t("Router conntrack timeout", "路由器 conntrack 超时") + " " + (a?.routerConntrackTimeoutSec ?? router.conntrackTimeoutSec) + " s");
  }
  const snapshot = router?.snapshot ?? vps?.probe.remote;
  const cc = a?.congestionPair ?? setting("net.ipv4.tcp_congestion_control") ?? snapshot?.congestionControl ?? "—";
  const queue = a?.qdiscPair ?? setting("net.core.default_qdisc") ?? snapshot?.defaultQdisc ?? "—";
  const code = (s: string) => "`" + singleLine(s).replaceAll("`", "′").replaceAll("|", "\\|") + "`";
  return [
    "",
    "## " + (a ? t("Dual-sync alignment", "双端协同对齐") : t("Planned settings", "计划设置")),
    "",
    t("| Check | Settings |", "| 检查项 | 设置 |"),
    "| --- | --- |",
    "| MTU/MSS | " + path.join(" · ") + " |",
    "| BBR + AQM | " + code(cc) + " · " + code(queue) + " |",
    "| " + (a ? t("3-way KeepAlive", "三端保活") : t("KeepAlive", "保活")) + " | " + timers.join(" · ") + " |",
    ...(a ? ["", cell(t(a.rationale, a.rationaleZh))] : [])
  ];
}

export function generateDualAuditPlanMarkdown(dual: DualSyncPlan, options: { locale?: Locale } = {}): string {
  const t = translate(options.locale);
  const { mode, combinedScore, combinedGrade } = dual;
  const vps = mode === "router-only" ? undefined : dual.vps;
  const router = mode === "vps-only" ? undefined : dual.router;
  const alignment = mode === "dual-sync" ? dual.alignment : undefined;
  if (!["vps-only", "router-only", "dual-sync"].includes(mode) ||
      (mode !== "router-only" && !vps) || (mode !== "vps-only" && !router) ||
      (mode === "dual-sync" && !alignment)) {
    throw new TypeError("Incomplete tuning plan for " + mode);
  }

  const lines = [
    "# VPS Smooth v" + GENERATOR_VERSION + " · " + t("Coordinated audit plan", "协同审计方案"),
    "",
    t("Mode", "模式") + " `" + mode + "` · " + t("Score", "评分") + " " + combinedScore + "/100 (" + combinedGrade + ")",
    ""
  ];
  if (vps) {
    const profile = getVpsProfile(vps.profile.id);
    lines.push("- VPS · " + t(profile.label, profile.labelZh) + " · SSH TCP " + vps.firewall.sshPort);
  }
  if (router) {
    const profile = getRouterProfile(router.profile.id);
    lines.push("- " + t("Router", "路由器") + " · " + t(profile.label, profile.labelZh) + " · " + profile.role);
  }
  lines.push(...tuningTable({ vps, router, alignment }, options.locale));

  lines.push("", "## " + t("Safety boundaries", "安全边界"), "");
  if (vps) lines.push("- " + cell(t(vps.firewall.neverFlushWarning, vps.firewall.neverFlushWarningZh)));
  if (router) {
    const boundaries = options.locale === "zh" ? router.safeBoundariesZh : router.safeBoundaries;
    lines.push(...boundaries.map(boundary => "- " + cell(boundary)));
  }
  const steps = [t("Review the scripts and keep each SSH session open.", "检查脚本，保持各端的 SSH 会话。")];
  if (vps) {
    steps.push(t(
      "On the VPS, run `sudo ./apply.sh`. Verify `sudo sshd -t` and a fresh SSH login before continuing.",
      "在 VPS 上执行 `sudo ./apply.sh`，运行 `sudo sshd -t` 并确认新 SSH 连接成功后再继续。"
    ));
  }
  if (router) {
    steps.push(t(
      "On the router as root, run `sh router-apply.sh`. Record the printed `VPS_SMOOTH_BACKUP_DIR` path under `/etc/vps-smooth-backup/`. Test a second SSH login and LAN forwarding.",
      "在路由器上以 root 运行 `sh router-apply.sh`，记下 `/etc/vps-smooth-backup/` 下的 `VPS_SMOOTH_BACKUP_DIR`。测试第二个 SSH 连接及 LAN 转发。"
    ));
  }
  if (alignment) steps.push(t(
    "Recheck path MTU, MSS clamping, queues under load and an idle SSH session across both devices.",
    "复测两端路径 MTU、MSS 钳制、负载下的队列表现和 SSH 空闲会话。"
  ));
  lines.push("", "## " + t("Apply and verify", "应用与验证"), "", ...steps.map((step, i) => (i + 1) + ". " + step));
  lines.push("", "## " + t("Rollback", "回滚"), "");
  if (router) {
    if (router.uciChanges.length) lines.push("- " + t(
      "Review any later UCI edits first. Rollback replaces the saved firewall and network files in full.",
      "先核对备份后发生的 UCI 更改。回滚会整份恢复已备份的防火墙和网络配置文件。"
    ));
    lines.push("- " + t(
      "On the router run `sh router-rollback.sh` as root. It uses `/etc/vps-smooth-backup/latest` unless given a backup directory. Check forwarding and SSH again.",
      "在路由器以 root 运行 `sh router-rollback.sh`，默认使用 `/etc/vps-smooth-backup/latest`，也可传入备份目录。再次检查转发和 SSH。"
    ));
  }
  if (vps) lines.push("- " + t(
    "On the VPS run `sudo ./rollback.sh` and test a new SSH login.",
    "在 VPS 上执行 `sudo ./rollback.sh` 并测试新的 SSH 连接。"
  ));
  return lines.join("\n") + "\n";
}

export function generateAuditPlanMarkdown(plan: OptimizationPlan, options: ApplyOptions = {}): string {
  const t = translate(options.locale);
  const { summary: s, sshClient: ssh, firewall, memory: m } = plan;
  const profile = getVpsProfile(plan.profile.id);
  const alias = sanitizeAlias(ssh.hostAlias);
  const { sshPort: port, extra, enabled } = firewallChanges(firewall, options.applyFirewall);
  const assumed = plan.probe.pmtu?.status === "measured" && plan.probe.pmtu.mtu ? "" : t(" (assumed)", "（估算）");
  const freshSsh = ssh.clientOs !== "windows" && ssh.controlMaster ? "ssh -S none " : "ssh ";

  const lines = [
    "# VPS Smooth v" + GENERATOR_VERSION + " · " + t("Optimization plan", "优化方案"),
    "",
    t(profile.label, profile.labelZh) + " · RAM " + ramLimit(plan) + " MiB · " + plan.bandwidthMbps + " Mbps",
    "",
    "## " + t("Link quality", "链路质量"),
    "",
    "- " + t("Score", "评分") + " " + s.score + "/100 (" + s.grade + ") · " + linkLine(s, options.locale),
    "- P95 RTT " + measurement(s.p95RttMs, " ms") + " · PMTU " + s.effectiveMtu + assumed +
      " · BDP " + measurement(s.bdpMb, " MiB"),
    "",
    "## " + t("Kernel tuning", "内核参数"),
    "",
    t("| sysctl setting | Reason |", "| sysctl 参数 | 原因 |"),
    "| --- | --- |",
    ...plan.sysctl.map(p => "| `" + sysctlEntry(p) + "` | " + cell(t(p.reason, p.reasonZh)) + " |"),
    "",
    "## " + t("Memory and logs", "内存与日志"),
    "",
    cell(t(m.reason, m.reasonZh)),
    "",
    "- journald `SystemMaxUse=" + m.journalMaxUseMb + "M`",
    "- " + (m.enableSwapfile
      ? t(`Add ${m.swapfileMb} MiB only if no swap is active.`, `仅在没有活动交换空间时新增 ${m.swapfileMb} MiB。`)
      : t("Keep existing swap.", "保留已有交换空间。"))
  ];
  if (m.enableZram) lines.push("- " + t("Optional zram target", "可选 zram 目标") + " " + m.zramMb + " MiB");
  lines.push(
    "",
    "## " + t("OCI firewall and SSH", "OCI 防火墙与 SSH"),
    "",
    "- " + t(`Keep TCP ${port} and ESTABLISHED,RELATED traffic open.`, `保留 TCP ${port} 和 ESTABLISHED,RELATED 流量。`),
    "- " + (enabled
      ? t("Insert IPv4 allows before REJECT for TCP ", "在 REJECT 前插入 IPv4 放行规则，TCP 端口为 ") + [port, ...extra].join(", ")
      : t("Leave host firewall rules unchanged.", "保持主机防火墙规则不变。")),
    "- " + t("Check OCI security lists and NSGs separately. Never flush live rules.",
      "单独核对 OCI 安全列表和网络安全组，切勿清空现有规则。"),
    "- " + t("Place the generated block above `Host *` in `~/.ssh/config`.",
      "将生成的配置块放在 `~/.ssh/config` 中的 `Host *` 之前。") +
      " " + ssh.clientOs + " · ServerAliveInterval " + ssh.serverAliveInterval + " s · IPQoS cs0",
    ...ssh.notes.map(n => "- " + cell(t(n.message, n.messageZh)))
  );
  if (options.hardenSsh) {
    lines.push("- " + t("Before hardening, verify key-only login in a separate terminal with ",
      "关闭密码认证前，请在另一个终端验证仅使用公钥登录 ") +
      "`" + freshSsh + "-o PreferredAuthentications=publickey " + alias + "`.");
  }
  lines.push(
    "",
    "## " + t("Apply, verify and roll back", "应用、验证与回滚"),
    "",
    "1. " + t("Review both scripts on the server. Keep the current SSH session open.",
      "在服务器上检查两个脚本，保持当前 SSH 会话。"),
    "   ```bash",
    "   chmod +x apply.sh rollback.sh",
    "   sudo ./apply.sh",
    "   ```",
    "2. " + t("Verify the running system.", "检查服务器运行状态。"),
    "   ```bash",
    "   sysctl net.ipv4.tcp_congestion_control net.core.default_qdisc",
    "   swapon --show",
    "   sudo sshd -t",
    "   ```",
    "3. " + t("Test a fresh connection in a second local terminal with ", "在第二个本地终端测试新连接 ") +
      "`" + freshSsh + alias + "`.",
    "4. " + t("To undo, run `sudo ./rollback.sh` on the server. To select an earlier backup, pass its directory under `/var/backups/vps-smooth/`. Review `iptables.rules` manually.",
      "如需回滚，在服务器执行 `sudo ./rollback.sh`。恢复更早的备份时，传入 `/var/backups/vps-smooth/` 下对应的目录。请手动核对 `iptables.rules`。")
  );
  return lines.join("\n") + "\n";
}
