import type { DualSyncPlan, TuningMode } from "@vps-smooth/core";
import { generateDualAuditPlanMarkdown } from "./audit-plan.js";
import {
  generateOptimizationBundle, generateRouterBundle,
  type BundleOptions, type BundleSafetyCheck, type GeneratedBundle, type GeneratedRouterBundle
} from "./bundle.js";

export interface GeneratedDualBundle {
  mode: TuningMode;
  vps?: GeneratedBundle;
  router?: GeneratedRouterBundle;
  dualAuditPlanMarkdown: string;
  safety: BundleSafetyCheck;
}

export function generateDualOptimizationBundle(dual: DualSyncPlan, options: BundleOptions = {}): GeneratedDualBundle {
  const dualAuditPlanMarkdown = generateDualAuditPlanMarkdown(dual, options);
  const { mode } = dual;
  const vps = mode !== "router-only" && dual.vps ? generateOptimizationBundle(dual.vps, options) : undefined;
  const router = mode !== "vps-only" && dual.router ? generateRouterBundle(dual.router, options) : undefined;
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const [name, bundle] of Object.entries({ vps, router })) {
    if (!bundle) continue;
    errors.push(...bundle.safety.errors.map(error => name + " " + error));
    warnings.push(...bundle.safety.warnings.map(warning => name + " " + warning));
  }
  // A saved alignment can become stale if either device plan is edited.
  if (mode === "dual-sync" && dual.alignment && dual.vps && dual.router) {
    const { alignment: a, vps, router } = dual;
    const ssh = vps.sshClient;
    const setting = (key: string) => Number(vps.sysctl.find(p => p.key === key)?.value);
    if (a.vpsMtuProbing !== setting("net.ipv4.tcp_mtu_probing")) {
      errors.push("Dual-sync MTU probing differs from the VPS plan");
    }
    const timeout = Number(router.sysctl.find(p => p.key === "net.netfilter.nf_conntrack_tcp_timeout_established")?.value);
    if (a.sshServerAliveSec !== ssh.serverAliveInterval || a.vpsKeepaliveSec !== setting("net.ipv4.tcp_keepalive_time") ||
        a.routerConntrackTimeoutSec !== timeout || router.conntrackTimeoutSec !== timeout ||
        timeout <= Math.max(ssh.serverAliveInterval * ssh.serverAliveCountMax, a.vpsKeepaliveSec)) {
      errors.push("Dual-sync keepalive and conntrack timers are inconsistent");
    }
  }
  return {
    mode, ...(vps && { vps }), ...(router && { router }), dualAuditPlanMarkdown,
    safety: { passed: errors.length === 0 && warnings.length === 0, errors, warnings }
  };
}
