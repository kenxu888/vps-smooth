import {
  auditRouterScriptText, auditSshConfigText, auditSysctlText, type OptimizationPlan, type RouterPlan
} from "@vps-smooth/core";
import { destructiveFirewallCommand } from "./firewall.js";
import {
  generateRouterApplyScript, generateRouterRollbackScript, generateRouterSysctlConf, type RouterOptions
} from "./router-scripts.js";
import {
  generateApplyScript, generateAuditPlanMarkdown, generateRollbackScript, type ApplyOptions
} from "./server-scripts.js";
import { generateSshConfig, type SshConfigOptions } from "./ssh-config.js";
import { generateSysctlConf } from "./sysctl.js";

export interface GeneratedArtifacts {
  sshConfig: string;
  sysctlConf: string;
  applyScript: string;
  rollbackScript: string;
  auditPlanMarkdown: string;
}

export interface BundleSafetyCheck {
  passed: boolean;
  errors: string[];
  warnings: string[];
}

export interface OptimizationBundle extends GeneratedArtifacts {
  safety: BundleSafetyCheck;
}

export type GeneratedBundle = OptimizationBundle;

export interface GeneratedRouterArtifacts {
  routerSysctlConf: string;
  routerApplyScript: string;
  routerRollbackScript: string;
}

export interface GeneratedRouterBundle extends GeneratedRouterArtifacts {
  safety: BundleSafetyCheck;
}

export type BundleOptions = ApplyOptions & SshConfigOptions;

export function validateGeneratedBundle(bundle: GeneratedArtifacts, plan: OptimizationPlan): BundleSafetyCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const name of ["sshConfig", "sysctlConf", "applyScript", "rollbackScript", "auditPlanMarkdown"] as const) {
    if (bundle[name].includes("\r")) errors.push(name + " contains CR line endings");
    if (!bundle[name].trim()) errors.push(name + " is empty");
  }
  for (const name of ["applyScript", "rollbackScript"] as const) {
    const script = bundle[name];
    if (destructiveFirewallCommand(script)) errors.push(name + " contains a destructive firewall command");
    if (!script.startsWith("#!/usr/bin/env bash\nset -euo pipefail\n")) errors.push(name + " lacks a Bash preamble");
    const validation = script.search(/^if ! sshd -t; then$/m);
    const reload = script.search(/^\s*(?:systemctl reload ssh|service sshd? reload)/m);
    if (validation < 0 || reload < validation) errors.push(name + " lacks sshd validation before reload");
    if (!script.includes("/var/backups/vps-smooth")) errors.push(name + " lacks a backup directory");
  }

  const apply = bundle.applyScript;
  if (!apply.includes('save_file "$SSHD"') || !apply.includes('ln -sfn "$BACKUP_DIR"')) {
    errors.push("Missing SSH backup or latest link");
  }
  if (!apply.includes("\nSSH_PORT=" + plan.firewall.sshPort + "\n")) errors.push("Incorrect active SSH port");
  if (apply.includes("iptables -I")) {
    const firstPort = apply.indexOf("ensure_accept -p tcp --dport ");
    const ssh = apply.indexOf('ensure_accept -p tcp --dport "$SSH_PORT"');
    const established = apply.indexOf("ensure_accept -m conntrack --ctstate ESTABLISHED,RELATED");
    const extra = apply.search(/ensure_accept -p tcp --dport \d/);
    if (ssh < 0 || firstPort !== ssh || established < 0 || (extra >= 0 && established > extra)) {
      errors.push("Firewall changes must preserve SSH and established connections first");
    }
  }

  for (const finding of [
    ...auditSysctlText(bundle.sysctlConf, plan.profile.id),
    ...auditSshConfigText(bundle.sshConfig, plan.sshClient.clientOs)
  ]) {
    const detail = finding.ruleId + " " + finding.title;
    if (finding.severity === "error") errors.push(detail);
    if (finding.severity === "warning") warnings.push(detail);
  }
  return { passed: errors.length === 0 && warnings.length === 0, errors, warnings };
}

export function generateOptimizationBundle(plan: OptimizationPlan, options: BundleOptions = {}): OptimizationBundle {
  const artifacts: GeneratedArtifacts = {
    sshConfig: generateSshConfig(plan, options),
    sysctlConf: generateSysctlConf(plan, options),
    applyScript: generateApplyScript(plan, options),
    rollbackScript: generateRollbackScript(plan, options),
    auditPlanMarkdown: generateAuditPlanMarkdown(plan, options)
  };
  return { ...artifacts, safety: validateGeneratedBundle(artifacts, plan) };
}

export function validateRouterBundle(bundle: GeneratedRouterArtifacts, plan: RouterPlan): BundleSafetyCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const name of ["routerSysctlConf", "routerApplyScript", "routerRollbackScript"] as const) {
    const text = bundle[name];
    if (text.includes("\r") || !text.endsWith("\n")) errors.push(name + " must use LF line endings");
    if (!text.trim()) errors.push(name + " is empty");
    if (name === "routerSysctlConf") continue;
    if (!text.startsWith("#!/bin/sh\nset -eu\numask 077\n") || /\[\[|\bpipefail\b|<<<|^function\s/m.test(text)) {
      errors.push(name + " must use POSIX sh");
    }
    if (!text.includes('[ "$(id -u)" -eq 0 ]') || !text.includes("\nBACKUP_ROOT=/etc/vps-smooth-backup\n")) {
      errors.push(name + " lacks a root check or persistent backup directory");
    }
    if (destructiveFirewallCommand(text)) errors.push(name + " contains a destructive firewall command");
    for (const finding of auditRouterScriptText(text)) {
      const detail = [name, finding.ruleId, finding.evidence, finding.title].join(" ");
      if (finding.severity === "error") errors.push(detail);
      if (finding.severity === "warning") warnings.push(detail);
    }
  }

  // The core auditor diagnoses common dangerous commands. Also reject edits
  // outside the plan, including arbitrary UCI writes or lost capability guards.
  const matchesPlan = (["en", "zh"] as const).some(locale =>
    bundle.routerSysctlConf === generateRouterSysctlConf(plan, { locale }) &&
    bundle.routerApplyScript === generateRouterApplyScript(plan, { locale }) &&
    bundle.routerRollbackScript === generateRouterRollbackScript(plan, { locale })
  );
  if (!matchesPlan) errors.push("Router artifacts do not match the requested plan");
  return { passed: errors.length === 0 && warnings.length === 0, errors, warnings };
}

export function generateRouterBundle(plan: RouterPlan, options: RouterOptions = {}): GeneratedRouterBundle {
  const artifacts = {
    routerSysctlConf: generateRouterSysctlConf(plan, options),
    routerApplyScript: generateRouterApplyScript(plan, options),
    routerRollbackScript: generateRouterRollbackScript(plan, options)
  };
  return { ...artifacts, safety: validateRouterBundle(artifacts, plan) };
}
