import { getVpsProfile, type OptimizationPlan } from "@vps-smooth/core";
import { firewallChanges } from "./firewall.js";
import { GENERATOR_VERSION, linkLine, measurement, ramLimit, singleLine, translate } from "./format.js";
import { sanitizeAlias } from "./sanitize.js";
import type { ApplyOptions } from "./server-scripts.js";
import { sysctlEntry } from "./sysctl.js";

function cell(value: string): string {
  return singleLine(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/[\\|`*_[\]]/g, "\\$&");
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
