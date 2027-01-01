import {
  analyzeDualSyncPlan, analyzeLinkAndPlan, analyzeRouterAndPlan, buildTuningComparison, CORE_VERSION,
  type AnalyzePlanOptions, type Locale, type RouterProfileId, type TuningMode
} from "@vps-smooth/core";
import {
  generateDualOptimizationBundle, generateOptimizationBundle, generateRollbackScript,
  generateRouterBundle, generateRouterRollbackScript, type BundleSafetyCheck
} from "@vps-smooth/generator";
import {
  executeRemoteScript, inspectRemoteViaSsh, inspectRouterViaSsh, probeHost,
  type RemoteScriptResult, type SshConnectionInput
} from "@vps-smooth/probe";

export interface TuningDependencies {
  probeHost?: typeof probeHost;
  inspectRemoteViaSsh?: typeof inspectRemoteViaSsh;
  inspectRouterViaSsh?: typeof inspectRouterViaSsh;
  executeRemoteScript?: typeof executeRemoteScript;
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
    const afterPlan = await recheck(measure);
    if (!afterPlan) return { ok: true, exec, beforePlan, bundle, comparisonError };
    const comparison = buildTuningComparison({
      mode, beforeVps: beforePlan, afterVps: afterPlan, backups: { vpsBackupDir: exec.backupDir }
    });
    return { ok: true, exec, beforePlan, afterPlan, comparison, bundle };
  }

  if (mode === "router-only" && routerConn) {
    const measure = async () => analyzeRouterAndPlan(await inspectRouter(routerConn), { profileId: routerProfileId });
    const beforeRouter = await measure();
    const routerBundle = generateRouterBundle(beforeRouter, { locale });
    if (dryRun) return { ok: true, dryRun, beforeRouter, routerBundle };
    requireSafe(routerBundle.safety);
    const exec = await execute(routerConn, routerBundle.routerApplyScript, "sh");
    const afterRouter = await recheck(measure);
    const result = { ok: exec.ok, exec, beforeRouter, routerBundle };
    if (!afterRouter) return { ...result, comparisonError };
    const comparison = buildTuningComparison({
      mode, beforeRouter, afterRouter, backups: { routerBackupDir: exec.backupDir }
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
    const vpsExec = await execute(vpsConn, dualBundle.vps!.applyScript, "bash");
    const afterDual = await recheck(measure);
    const result = { ok: routerExec.ok && vpsExec.ok, routerExec, vpsExec, beforeDual, dualBundle };
    if (!afterDual) return { ...result, comparisonError };
    const comparison = buildTuningComparison({
      mode, beforeVps: beforeDual.vps, afterVps: afterDual.vps,
      beforeRouter: beforeDual.router, afterRouter: afterDual.router,
      backups: { routerBackupDir: routerExec.backupDir, vpsBackupDir: vpsExec.backupDir }
    });
    return { ...result, afterDual, comparison };
  }
  throw new Error("Missing tuning target");
}

export type TuningResult = Awaited<ReturnType<typeof runTuning>>;
