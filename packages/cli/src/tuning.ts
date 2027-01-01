import {
  analyzeDualSyncPlan, analyzeLinkAndPlan, analyzeRouterAndPlan, buildTuningComparison, CORE_VERSION,
  evaluateConnectivityVerification, type AnalyzePlanOptions, type ConnectivityVerificationReport,
  type Locale, type RouterProfileId, type TuningMode
} from "@vps-smooth/core";
import {
  generateDualOptimizationBundle, generateOptimizationBundle, generateRollbackScript,
  generateRouterBundle, generateRouterRollbackScript, type BundleSafetyCheck
} from "@vps-smooth/generator";
import {
  executeRemoteScript, inspectRemoteViaSsh, inspectRouterViaSsh, probeHost, verifyPostTuningConnectivity,
  type PostTuningVerifyOptions, type RemoteScriptResult, type SshConnectionInput
} from "@vps-smooth/probe";

export interface TuningDependencies {
  probeHost?: typeof probeHost;
  inspectRemoteViaSsh?: typeof inspectRemoteViaSsh;
  inspectRouterViaSsh?: typeof inspectRouterViaSsh;
  executeRemoteScript?: typeof executeRemoteScript;
  verifyPostTuningConnectivity?: typeof verifyPostTuningConnectivity;
}

export interface TuningRequest {
  mode: TuningMode;
  vpsConn?: SshConnectionInput;
  routerConn?: SshConnectionInput;
  analysis: AnalyzePlanOptions;
  routerProfileId?: RouterProfileId;
  hardenSsh?: boolean;
  applyFirewall?: boolean;
  includePmtu?: boolean;
  locale: Locale;
  dryRun: boolean;
  rollback: boolean;
}

function requireSafe({ passed }: BundleSafetyCheck) {
  if (!passed) throw new Error("Bundle validation failed");
}

async function measureVps(conn: SshConnectionInput, includePmtu: boolean, deps: TuningDependencies) {
  const report = await (deps.probeHost ?? probeHost)({ host: conn.host, port: conn.port, count: 8, includePmtu });
  try {
    const remote = await (deps.inspectRemoteViaSsh ?? inspectRemoteViaSsh)(conn);
    return { ...report, remote };
  } catch {
    // A restricted account can still use a plan based on link measurements.
    return report;
  }
}

// A failed recheck must not hide a completed write or its backup location.
async function recheck<T>(measure: () => Promise<T>) {
  try {
    return await measure();
  } catch {
    return undefined;
  }
}

type Execute = (conn: SshConnectionInput, script: string, shell: "bash" | "sh") => Promise<RemoteScriptResult>;

// A partial apply or an unavailable verifier cannot establish either guarantee.
function unverified(reason: "vps-apply-failed" | "verifier-unavailable") {
  const vpsApplyFailed = reason === "vps-apply-failed";
  return evaluateConnectivityVerification((["intranet", "internet"] as const).map(scope => ({
    id: scope + "-unverified", scope, target: vpsApplyFailed ? "vps" : "local", passed: false,
    label: vpsApplyFailed ? "Verification skipped because VPS tuning failed" : "Verification unavailable",
    labelZh: vpsApplyFailed ? "VPS 调优失败，未执行验收" : "无法执行连通性验收"
  })));
}

async function ensureDelivery<T extends Record<string, RemoteScriptResult>>(
  connectivity: ConnectivityVerificationReport, restore: () => Promise<T>
) {
  if (connectivity.allPassed) return { ok: true, connectivity } as const;
  const executions = await restore();
  const rollbackSucceeded = Object.values(executions).every(exec => exec.ok);
  const finalConnectivity = evaluateConnectivityVerification(connectivity.checks, {
    autoRolledBack: true, rollbackSucceeded, checkedAt: connectivity.checkedAt
  });
  return {
    ...executions, ok: false, autoRolledBack: true, rollbackSucceeded,
    connectivity: finalConnectivity, error: finalConnectivity.summaryText
  } as const;
}

async function rollback(request: TuningRequest, execute: Execute) {
  const { mode, locale, vpsConn, routerConn, routerProfileId, analysis, dryRun } = request;
  // Both restore scripts read the latest backup on the target. Build minimal plans
  // locally so recovery doesn't depend on a working probe or inspection command.
  const rollbackScript = vpsConn && generateRollbackScript(analyzeLinkAndPlan({
    version: CORE_VERSION, timestamp: new Date().toISOString(), host: vpsConn.host,
    port: vpsConn.port ?? 22, preferredFamily: "none"
  }, analysis), { locale });
  const routerRollbackScript = routerConn && generateRouterRollbackScript(
    analyzeRouterAndPlan({}, { profileId: routerProfileId }), { locale });
  if (!rollbackScript && !routerRollbackScript) throw new Error("Missing rollback target");
  if (dryRun) return { ok: true, dryRun, rollback: true, rollbackScript, routerRollbackScript };

  // Reverse the apply order, keeping the route to the VPS available during recovery.
  const vpsExec = vpsConn && rollbackScript ? await execute(vpsConn, rollbackScript, "bash") : undefined;
  const routerExec = routerConn && routerRollbackScript ? await execute(routerConn, routerRollbackScript, "sh") : undefined;
  if (mode === "dual-sync") return { ok: (vpsExec?.ok ?? true) && (routerExec?.ok ?? true), vpsExec, routerExec };
  const exec = (vpsExec ?? routerExec)!;
  return { ok: exec.ok, exec };
}

export async function runTuning(request: TuningRequest, deps: TuningDependencies) {
  const { mode, vpsConn, routerConn, routerProfileId, includePmtu = false, dryRun, locale, hardenSsh, applyFirewall } = request;
  const execute: Execute = async (conn, script, shell) => {
    try {
      return await (deps.executeRemoteScript ?? executeRemoteScript)(conn, script, { shell });
    } catch {
      return { ok: false, exitCode: -1, durationMs: 0, stdout: "", stderr: "", error: "Remote execution failed" };
    }
  };
  if (request.rollback) return rollback(request, execute);

  async function verify(options: PostTuningVerifyOptions) {
    try {
      return await (deps.verifyPostTuningConnectivity ?? verifyPostTuningConnectivity)(options);
    } catch {
      // Never leave a write in place or expose SSH diagnostics if verification throws.
      return unverified("verifier-unavailable");
    }
  }

  const vpsOptions = { ...request.analysis, sshUser: vpsConn?.user };
  const bundleOptions = { locale, hardenSsh, applyFirewall };
  const inspectRouter = deps.inspectRouterViaSsh ?? inspectRouterViaSsh;
  const comparisonError = "Post-tuning measurements unavailable";

  if (mode === "vps-only" && vpsConn) {
    const measure = async () => analyzeLinkAndPlan(await measureVps(vpsConn, includePmtu, deps), vpsOptions);
    const beforePlan = await measure();
    const bundle = generateOptimizationBundle(beforePlan, bundleOptions);
    if (dryRun) return { ok: true, dryRun, beforePlan, bundle };
    requireSafe(bundle.safety);
    const exec = await execute(vpsConn, bundle.applyScript, "bash");
    if (!exec.ok) return { ok: false, exec, beforePlan, bundle, error: exec.error };
    const delivery = await ensureDelivery(await verify({ mode, vpsConn }), async () => ({
      rollbackExec: await execute(vpsConn, generateRollbackScript(beforePlan, { locale }), "bash")
    }));
    const result = { ...delivery, exec, beforePlan, bundle };
    const afterPlan = (await recheck(measure)) ?? (delivery.ok ? undefined : beforePlan);
    if (!afterPlan) return { ...result, comparisonError };
    const comparison = buildTuningComparison({
      mode, beforeVps: beforePlan, afterVps: afterPlan, backups: { vpsBackupDir: exec.backupDir },
      connectivity: delivery.connectivity, deliveryStatus: delivery.ok ? "verified-delivered" : undefined
    });
    return { ...result, afterPlan, comparison };
  }

  if (mode === "router-only" && routerConn) {
    const measure = async () => analyzeRouterAndPlan(await inspectRouter(routerConn), { profileId: routerProfileId });
    const beforeRouter = await measure();
    const routerBundle = generateRouterBundle(beforeRouter, { locale });
    if (dryRun) return { ok: true, dryRun, beforeRouter, routerBundle };
    requireSafe(routerBundle.safety);
    const exec = await execute(routerConn, routerBundle.routerApplyScript, "sh");
    if (!exec.ok) return { ok: false, exec, beforeRouter, routerBundle, error: exec.error };
    const delivery = await ensureDelivery(await verify({ mode, routerConn }), async () => ({
      rollbackExec: await execute(routerConn, routerBundle.routerRollbackScript, "sh")
    }));
    const result = { ...delivery, exec, beforeRouter, routerBundle };
    const afterRouter = (await recheck(measure)) ?? (delivery.ok ? undefined : beforeRouter);
    if (!afterRouter) return { ...result, comparisonError };
    const comparison = buildTuningComparison({
      mode, beforeRouter, afterRouter, backups: { routerBackupDir: exec.backupDir },
      connectivity: delivery.connectivity, deliveryStatus: delivery.ok ? "verified-delivered" : undefined
    });
    return { ...result, afterRouter, comparison };
  }

  if (mode === "dual-sync" && vpsConn && routerConn) {
    const measure = async () => analyzeDualSyncPlan({
      mode, probe: await measureVps(vpsConn, includePmtu, deps), vpsOptions,
      routerSnapshot: await inspectRouter(routerConn), routerProfileId
    });
    const beforeDual = await measure();
    const dualBundle = generateDualOptimizationBundle(beforeDual, bundleOptions);
    if (dryRun) return { ok: true, dryRun, beforeDual, dualBundle };
    requireSafe(dualBundle.safety);
    const routerExec = await execute(routerConn, dualBundle.router!.routerApplyScript, "sh");
    if (!routerExec.ok) return { ok: false, routerExec, beforeDual, dualBundle, error: routerExec.error };
    const vpsExec = await execute(vpsConn, dualBundle.vps!.applyScript, "bash");
    const connectivity = vpsExec.ok ? await verify({ mode, vpsConn, routerConn }) : unverified("vps-apply-failed");
    const delivery = await ensureDelivery(connectivity, async () => {
      // Even a failed VPS script may have written changes. Keep its route up until recovery finishes.
      const vpsRollbackExec = await execute(vpsConn, dualBundle.vps!.rollbackScript, "bash");
      const routerRollbackExec = await execute(routerConn, dualBundle.router!.routerRollbackScript, "sh");
      return { vpsRollbackExec, routerRollbackExec };
    });
    const result = { ...delivery, routerExec, vpsExec, beforeDual, dualBundle };
    const afterDual = (await recheck(measure)) ?? (delivery.ok ? undefined : beforeDual);
    if (!afterDual) return { ...result, comparisonError };
    const comparison = buildTuningComparison({
      mode, beforeVps: beforeDual.vps, afterVps: afterDual.vps,
      beforeRouter: beforeDual.router, afterRouter: afterDual.router,
      backups: { routerBackupDir: routerExec.backupDir, vpsBackupDir: vpsExec.backupDir },
      connectivity: delivery.connectivity, deliveryStatus: delivery.ok ? "verified-delivered" : undefined
    });
    return { ...result, afterDual, comparison };
  }
  throw new Error("Missing tuning target");
}

export type TuningResult = Awaited<ReturnType<typeof runTuning>>;
