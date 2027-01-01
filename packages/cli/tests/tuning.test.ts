import { describe, expect, it, vi } from "vitest";
import { createSimulatedProbe, type ConnectivityScope, type TuningMode } from "@vps-smooth/core";
import { verifyPostTuningConnectivity, type executeRemoteScript } from "@vps-smooth/probe";
import { runTuning, type TuningRequest } from "../src/tuning.js";
import { verification } from "./connectivity.js";
import { loopback } from "./loopback.js";

const vpsConn = { host: "node.invalid", user: "dev" };
const routerConn = { host: "router.invalid", user: "root" };
const report = createSimulatedProbe({ host: vpsConn.host, sampleCount: 2 });
const snapshot = { isSideRouter: true, mtuFixEnabled: false, rpFilter: 1 };
const success = { ok: true, exitCode: 0, durationMs: 1, stdout: "", stderr: "" };
const failure = { ...success, ok: false, exitCode: 1, error: "Script failed" };

function setup(mode: TuningMode, failed?: ConnectivityScope) {
  const targets = mode === "vps-only" ? { vpsConn } : mode === "router-only" ? { routerConn } : { vpsConn, routerConn };
  const request: TuningRequest = { mode, ...targets, locale: "en", dryRun: false, rollback: false, analysis: {} };
  const deps = {
    probeHost: vi.fn(async () => report),
    inspectRemoteViaSsh: vi.fn(async () => ({ congestionControl: "cubic", ramMb: 1024, swapMb: 0 })),
    inspectRouterViaSsh: vi.fn(async () => snapshot),
    executeRemoteScript: vi.fn<typeof executeRemoteScript>(async conn => ({ ...success, backupDir: "/backup/" + conn.host })),
    verifyPostTuningConnectivity: vi.fn(async () => verification(failed))
  };
  return { request, deps, targets };
}

describe.each(["vps-only", "router-only", "dual-sync"] as const)("%s delivery", mode => {
  const applyCount = mode === "dual-sync" ? 2 : 1;

  it("delivers only after checking both scopes and includes every original finding", async () => {
    const { request, deps, targets } = setup(mode);
    const result = await runTuning(request, deps);
    expect(deps.verifyPostTuningConnectivity).toHaveBeenCalledExactlyOnceWith({ mode, ...targets });
    expect(deps.executeRemoteScript).toHaveBeenCalledTimes(applyCount);
    expect(result).toMatchObject({ ok: true, connectivity: verification(),
      comparison: { deliveryStatus: "verified-delivered", connectivity: verification() } });
    if (!("comparison" in result)) throw Error("Missing comparison");
    const before = result.beforeDual;
    const issues = [...((before?.vps ?? result.beforePlan)?.findings ?? []),
      ...((before?.router ?? result.beforeRouter)?.findings ?? [])];
    expect(issues.length).toBeGreaterThan(0);
    expect(result.comparison.beforeIssues).toHaveLength(issues.length);
    expect(result.comparison.beforeIssues.map(entry => entry.finding)).toEqual(expect.arrayContaining(issues));
  });

  it.each(["intranet", "internet"] as const)("restores in reverse order on %s failure even if recheck fails", async scope => {
    const { request, deps, targets } = setup(mode, scope);
    const measurement = mode === "router-only" ? deps.inspectRouterViaSsh : deps.probeHost;
    if (mode === "router-only") deps.inspectRouterViaSsh.mockResolvedValueOnce(snapshot);
    else deps.probeHost.mockResolvedValueOnce(report);
    measurement.mockRejectedValue(new Error("Offline"));
    const result = await runTuning(request, deps);
    expect(deps.verifyPostTuningConnectivity).toHaveBeenCalledExactlyOnceWith({ mode, ...targets });
    expect(result).toMatchObject({
      ok: false, autoRolledBack: true, rollbackSucceeded: true,
      connectivity: { allPassed: false, autoRolledBack: true, rollbackSucceeded: true,
        checkedAt: verification().checkedAt, checks: verification(scope).checks },
      comparison: { deliveryStatus: "rolled-back-on-check-failure" }
    });
    if (!("comparison" in result)) throw Error("Missing rollback comparison");
    expect(result.error).toBe(result.connectivity.summaryText);
    expect(result.comparison.connectivity).toEqual(result.connectivity);
    expect(result.comparison.beforeIssues.length).toBeGreaterThan(0);
    expect(result.comparison.beforeIssues.every(issue => issue.status === "remaining")).toBe(true);
    const calls = deps.executeRemoteScript.mock.calls;
    expect(calls).toHaveLength(applyCount * 2);
    const vps = result.dualBundle?.vps ?? result.bundle;
    const router = result.dualBundle?.router ?? result.routerBundle;
    expect(calls.slice(applyCount)).toEqual([
      ...(vps ? [[vpsConn, vps.rollbackScript, { shell: "bash" }]] : []),
      ...(router ? [[routerConn, router.routerRollbackScript, { shell: "sh" }]] : [])
    ]);
    const order = deps.executeRemoteScript.mock.invocationCallOrder;
    expect(order[applyCount - 1]).toBeLessThan(deps.verifyPostTuningConnectivity.mock.invocationCallOrder[0]!);
    expect(order[applyCount]).toBeGreaterThan(deps.verifyPostTuningConnectivity.mock.invocationCallOrder[0]!);
    expect(order.at(-1)).toBeLessThan(measurement.mock.invocationCallOrder[1]!);
    if (vps) expect(result.comparison.backups.vpsBackupDir).toBe("/backup/" + vpsConn.host);
    if (router) expect(result.comparison.backups.routerBackupDir).toBe("/backup/" + routerConn.host);
  });

  it("reports rollback failure and still attempts every restore", async () => {
    const { request, deps } = setup(mode, "internet");
    for (let i = 0; i < applyCount; i++) deps.executeRemoteScript.mockResolvedValueOnce(success);
    deps.executeRemoteScript.mockRejectedValueOnce(new Error("Unavailable"));
    const result = await runTuning(request, deps);
    expect(result).toMatchObject({
      ok: false, autoRolledBack: true, rollbackSucceeded: false,
      comparison: { deliveryStatus: "rollback-failed", connectivity: { rollbackSucceeded: false } }
    });
    expect(deps.executeRemoteScript).toHaveBeenCalledTimes(applyCount * 2);
    if (mode === "dual-sync") expect(result).toMatchObject({ vpsRollbackExec: { ok: false }, routerRollbackExec: { ok: true } });
  });

  it("rolls back when the verifier throws", async () => {
    const { request, deps } = setup(mode);
    deps.verifyPostTuningConnectivity.mockRejectedValueOnce(new Error("Unavailable"));
    expect(await runTuning(request, deps)).toMatchObject({
      ok: false, autoRolledBack: true, rollbackSucceeded: true, connectivity: { allPassed: false }
    });
  });

  it("stops on a failed first apply without verifying or changing another device", async () => {
    const { request, deps } = setup(mode);
    deps.executeRemoteScript.mockResolvedValueOnce(failure);
    const result = await runTuning(request, deps);
    expect(result).toMatchObject({ ok: false, error: failure.error });
    expect(deps.executeRemoteScript).toHaveBeenCalledTimes(1);
    expect(deps.verifyPostTuningConnectivity).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("comparison");
  });

  it("never runs post-tuning verification for preview or manual rollback", async () => {
    const { request, deps } = setup(mode);
    await runTuning({ ...request, dryRun: true }, deps);
    expect(deps.executeRemoteScript).not.toHaveBeenCalled();
    await runTuning({ ...request, rollback: true }, deps);
    expect(deps.executeRemoteScript).toHaveBeenCalledTimes(applyCount);
    expect(deps.verifyPostTuningConnectivity).not.toHaveBeenCalled();
  });
});

it("preserves all five dual checks when only the router's WAN check fails", async () => {
  const { request, deps } = setup("dual-sync");
  const target = await loopback();
  try {
    const result = await runTuning(request, {
      ...deps,
      verifyPostTuningConnectivity: options => verifyPostTuningConnectivity({
        ...options, localInternetEndpoints: [target],
        runSsh: async conn => ({
          ...success, stdout: conn.host === routerConn.host
            ? "SSH_OK=1\nLAN_OK=1\nWAN_OK=0" : "SSH_OK=1\nINTERNAL_OK=1\nOUTBOUND_OK=1"
        })
      })
    });
    expect(result).toMatchObject({
      ok: false, autoRolledBack: true, rollbackSucceeded: true,
      comparison: { connectivity: { intranetPassed: true, internetPassed: false, checks: [
        { target: "local", passed: true },
        { target: "router", scope: "intranet", passed: true },
        { target: "router", scope: "internet", passed: false },
        { target: "vps", scope: "intranet", passed: true },
        { target: "vps", scope: "internet", passed: true }
      ] } }
    });
  } finally {
    await target.close();
  }
});

it("restores a partially applied VPS before the router without claiming to have verified it", async () => {
  const { request, deps } = setup("dual-sync");
  deps.executeRemoteScript.mockResolvedValueOnce(success).mockResolvedValueOnce(failure);
  const result = await runTuning(request, deps);
  expect(deps.verifyPostTuningConnectivity).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    ok: false, autoRolledBack: true, rollbackSucceeded: true, routerExec: success, vpsExec: failure,
    vpsRollbackExec: { ok: true }, routerRollbackExec: { ok: true },
    comparison: { deliveryStatus: "rolled-back-on-check-failure", connectivity: { allPassed: false } }
  });
  if (!("dualBundle" in result && result.dualBundle)) throw Error("Missing dual bundle");
  const { vps, router } = result.dualBundle;
  expect(deps.executeRemoteScript.mock.calls).toEqual([
    [routerConn, router!.routerApplyScript, { shell: "sh" }], [vpsConn, vps!.applyScript, { shell: "bash" }],
    [vpsConn, vps!.rollbackScript, { shell: "bash" }], [routerConn, router!.routerRollbackScript, { shell: "sh" }]
  ]);
});

it("keeps verified connectivity and backup details if VPS remeasurement is unavailable", async () => {
  const { request, deps } = setup("vps-only");
  deps.probeHost.mockResolvedValueOnce(report).mockRejectedValueOnce(new Error("Offline"));
  const result = await runTuning(request, deps);
  expect(result).toMatchObject({ ok: true, connectivity: verification(), comparisonError: expect.any(String),
    exec: { backupDir: "/backup/" + vpsConn.host } });
  expect(result).not.toHaveProperty("comparison");
});
