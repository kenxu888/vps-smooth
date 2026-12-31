import type { FirewallPlan } from "@vps-smooth/core";
import { sanitizePort } from "./sanitize.js";

/** Core includes the active SSH port even when no extra rules were requested. */
export function firewallChanges(firewall: FirewallPlan, applyFirewall = true) {
  const sshPort = sanitizePort(firewall.sshPort);
  const ports = new Set(firewall.openPorts.map(sanitizePort));
  ports.delete(sshPort);
  return {
    sshPort,
    extra: [...ports],
    enabled: applyFirewall && (firewall.isOciUbuntuQuirk || ports.size > 0)
  };
}

/** Conservative static guard for the commands used by generated scripts. */
export function destructiveFirewallCommand(script: string): boolean {
  const commands = script.replace(/\\\n/g, "").replace(/['"]/g, "");
  return /\bip6?tables(?:-legacy|-nft)?\b[^;&|\n]*\s(?:-F|--flush)\b/.test(commands) ||
    /\bufw\b[^;&|\n]*\sreset\b|\bnft\b[^;&|\n]*\sflush\b/.test(commands) ||
    /\bip6?tables-restore\b/.test(commands);
}
