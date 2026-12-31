import type { Locale, OptimizationPlan } from "@vps-smooth/core";
import { linkLine, translate } from "./format.js";
import {
  positiveInteger, sanitizeAlias, sanitizeHost, sanitizePort, sanitizeProxyJump, sanitizeUser
} from "./sanitize.js";

export interface SshConfigOptions {
  locale?: Locale;
  includeComments?: boolean;
}

export function generateSshConfig(plan: OptimizationPlan, options: SshConfigOptions = {}): string {
  const { sshClient: ssh, summary } = plan;
  const t = translate(options.locale);
  const lines: string[] = [];
  const windows = ssh.clientOs === "windows";
  const multiplex = !windows && ssh.controlMaster;
  if (options.includeComments !== false) {
    lines.push(
      "# VPS Smooth · " + t("Target OS", "客户端系统") + " " + (windows ? "windows" : ssh.clientOs === "macos" ? "macos" : "linux"),
      "# " + linkLine(summary, options.locale)
    );
    if (windows) {
      lines.push(t(
        "# Windows OpenSSH does not support Unix socket multiplexing. Open separate connections.",
        "# Windows OpenSSH 不支持 Unix 套接字复用，请分别建立连接。"
      ));
    } else if (multiplex) {
      lines.push("# mkdir -p ~/.ssh && chmod 700 ~/.ssh");
    }
  }

  lines.push(
    "Host " + sanitizeAlias(ssh.hostAlias),
    "    HostName " + sanitizeHost(ssh.hostName),
    "    User " + sanitizeUser(ssh.user),
    "    Port " + sanitizePort(ssh.port)
  );
  if (ssh.addressFamily === "inet" || ssh.addressFamily === "inet6") {
    lines.push("    AddressFamily " + ssh.addressFamily);
  }
  lines.push(
    "    ServerAliveInterval " + positiveInteger(ssh.serverAliveInterval, 60),
    "    ServerAliveCountMax " + positiveInteger(ssh.serverAliveCountMax),
    "    TCPKeepAlive yes",
    "    ConnectTimeout " + positiveInteger(ssh.connectTimeout),
    "    IPQoS cs0"
  );
  if (ssh.compression === true) lines.push("    Compression yes");
  if (multiplex) {
    lines.push(
      "    ControlMaster auto",
      "    ControlPath ~/.ssh/cm-%r@%h:%p",
      "    ControlPersist 10m"
    );
  }
  if (ssh.proxyJump !== undefined) lines.push("    ProxyJump " + sanitizeProxyJump(ssh.proxyJump));
  return lines.join("\n") + "\n";
}
