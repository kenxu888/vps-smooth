import {
  CORE_VERSION, analyzeLinkAndPlan, analyzeRouterAndPlan, buildTuningComparison, inferProfileFromRemote,
  inferRouterProfile, type DualSyncPlan, type OptimizationPlan,
  type RouterPlan, type TuningComparisonReport
} from "@vps-smooth/core";
import {
  generateSshConfig, sanitizeAlias, sanitizeHost, sanitizePort, sanitizeUser,
  type GeneratedBundle, type GeneratedDualBundle, type GeneratedRouterBundle
} from "@vps-smooth/generator";
import { devices } from "./plans.js";
import { readReports, routerSnapshot, snapshot } from "./reports.js";
import {
  ApiError, active, connecting, example, extraPorts, loadReports, post, request, resetConnection, setProfile, stripSurroundingQuotes,
  syncVpsRemote, type Device, type Preview, type State, type TuningAction
} from "./state.js";

export type Passwords = Partial<Record<Device, string>>;

function target(s: State, device: Device) {
  const { host, user, port } = device === "vps" ? s : s.router;
  return { host: sanitizeHost(host.trim()), port: sanitizePort(port), user: sanitizeUser(user.trim()) };
}

function connection(s: State, device: Device, passwords: Passwords) {
  const fields = device === "vps" ? s : s.router;
  const { authMode } = fields;
  const conn = { ...target(s, device), authMode };
  if (authMode === "key") {
    const keyPath = stripSurroundingQuotes(fields.keyPath);
    if (!keyPath) throw Error("Missing key path");
    return { ...conn, keyPath };
  }
  if (authMode === "password") {
    if (!passwords[device]) throw Error("Missing password");
    return { ...conn, password: passwords[device] };
  }
  return conn;
}

function recordRouterInspection(s: State, input: unknown, target: string) {
  s.snapshot = routerSnapshot(input);
  s.routerProfile = inferRouterProfile(s.snapshot).id;
  s.connStatus.router = { state: "connected", target };
}

export async function connectDevice(s: State, device: Device, passwords: Passwords) {
  const pending = { state: "connecting" } as const;
  s.connStatus[device] = pending;
  try {
    const conn = connection(s, device, passwords);
    const { host, port } = conn;
    const endpoint = `${host}:${port}`;
    const data = await post(s, device === "vps" ? "inspect" : "inspect-router", conn);
    if (s.connStatus[device] !== pending) return;
    if (device === "router") return recordRouterInspection(s, data.snapshot, endpoint);

    const remote = snapshot(data.snapshot);
    const report = active(s);
    if (example(s)) {
      // SSH inspection provides no latency or preferred IP family.
      loadReports(s, [{
        version: CORE_VERSION, timestamp: new Date().toISOString(), host, port, preferredFamily: "none", remote
      }], "live");
    } else {
      if (report.host === host && report.port === port) s.reports[s.index] = { ...report, remote };
      setProfile(s, inferProfileFromRemote(remote).id);
    }
    s.vpsRemote = remote;
    s.connStatus.vps = { state: "connected", target: endpoint };
  } catch (err) {
    if (s.connStatus[device] !== pending) return;
    resetConnection(s, device);
    const errorCode = err instanceof ApiError && err.errorCode ? err.errorCode : "unknown";
    s.connStatus[device] = { state: "error", errorCode };
  }
}

export async function resetHostKeyAndConnect(s: State, device: Device, passwords: Passwords) {
  const { host, port } = target(s, device);
  const previous = s.connStatus[device];
  await post(s, "reset-host-key", { host, port });
  if (s.connStatus[device] === previous) await connectDevice(s, device, passwords);
}

export async function pickKeyFile(s: State, device: Device) {
  const data = await post(s, "pick-key", { locale: s.locale, device });
  const path = typeof data.path === "string" ? stripSurroundingQuotes(data.path) : "";
  if (data.canceled || !path) return { picked: false } as const;
  (device === "vps" ? s : s.router).keyPath = path;
  resetConnection(s, device);
  return { picked: true, path: data.path as string } as const;
}

function sshBlock(s: State, device: Device) {
  const { host, port, user } = target(s, device);
  const vps = device === "vps";
  const alias = sanitizeAlias(vps && s.alias ? s.alias : (vps ? "" : "router-") + host.replaceAll(":", "-"));
  // Never pin a new target to an address family selected for another machine.
  const probe = active(s);
  const observed = vps && probe.host === host && probe.port === port;
  const plan = analyzeLinkAndPlan(observed ? probe : {
    host, port, preferredFamily: "none", timestamp: probe.timestamp, version: probe.version
  }, {
    sshAlias: alias, sshUser: user, clientOs: s.os, proxyJump: vps ? s.proxyJump || undefined : undefined
  });
  return { alias, blockContent: generateSshConfig(plan, { locale: s.locale, includeComments: false }) };
}

async function configureSsh(s: State, action: "apply-ssh-config" | "remove-ssh-config") {
  const selected = devices(s.mode);
  if (action === "remove-ssh-config") {
    // Remember successful writes independently, including a partially completed dual write.
    const written = selected.filter(device => s.writtenAliases[device]);
    for (const device of written.length ? written : selected) {
      const alias = s.writtenAliases[device] ?? sshBlock(s, device).alias;
      await post(s, action, { alias });
      delete s.writtenAliases[device];
    }
    return;
  }
  const blocks = selected.map(device => ({ device, block: sshBlock(s, device) }));
  if (new Set(blocks.map(b => b.block.alias.toLowerCase())).size !== blocks.length) throw Error("Duplicate alias");
  for (const { block, device } of blocks) {
    await post(s, action, block);
    s.writtenAliases[device] = block.alias;
  }
}

async function measure(s: State, passwords: Passwords) {
  const router = s.mode === "vps-only" ? undefined : connection(s, "router", passwords);
  if (s.mode !== "router-only") {
    const data = await post(s, "probe", request(s, "probe"));
    const reports = readReports(data.report);
    if (reports[0]!.host !== sanitizeHost(s.host.trim()) || reports[0]!.port !== s.port) throw Error("Unexpected target");
    loadReports(s, reports, "live");
  }
  if (router) {
    const data = await post(s, "inspect-router", router);
    recordRouterInspection(s, data.snapshot, `${router.host}:${router.port}`);
  }
}

function payload(s: State, passwords: Passwords, action: "preview" | "confirm" | "rollback") {
  const { locale, profile: profileId, routerProfile: routerProfileId, bandwidth: bandwidthMbps,
    os: clientOs, hardenSsh, applyFirewall, includePmtu } = s;
  const rollback = action === "rollback";
  const options = rollback ? {} : { dryRun: action === "preview" };
  if (s.mode === "router-only") return {
    conn: connection(s, "router", passwords), routerProfileId, locale, ...options
  };
  const vpsConn = connection(s, "vps", passwords);
  const settings = rollback ? {} : {
    bandwidthMbps, clientOs, openPorts: extraPorts(s), hardenSsh, applyFirewall, includePmtu, ...options
  };
  if (s.mode === "vps-only") return { conn: vpsConn, profileId, locale, ...settings };
  const routerConn = connection(s, "router", passwords);
  return rollback ? { vpsConn, routerConn, locale } : { vpsConn, routerConn, profileId, routerProfileId, locale, ...settings };
}

interface TuneResponse {
  ok: boolean;
  dryRun?: boolean;
  bundle?: GeneratedBundle;
  routerBundle?: GeneratedRouterBundle;
  dualBundle?: GeneratedDualBundle;
  beforePlan?: OptimizationPlan;
  afterPlan?: OptimizationPlan;
  beforeRouter?: RouterPlan;
  afterRouter?: RouterPlan;
  beforeDual?: DualSyncPlan;
  afterDual?: DualSyncPlan;
  comparison?: TuningComparisonReport;
  exec?: Execution;
  vpsExec?: Execution;
  routerExec?: Execution;
}
interface Execution {
  ok?: boolean;
  success?: boolean;
  exitCode?: number;
  backupDir?: string;
}

function preview(s: State, data: TuneResponse): Preview {
  const scripts: Preview["scripts"] = [];
  const dual = data.dualBundle;
  if (data.dryRun === false || (s.mode === "dual-sync" && !dual?.safety?.passed)) throw Error("Invalid preview");
  for (const device of devices(s.mode)) {
    const { host, port, user } = target(s, device);
    const vps = device === "vps";
    const bundle = vps ? dual?.vps ?? data.bundle : dual?.router ?? data.routerBundle;
    if (!bundle?.safety?.passed) throw Error("Unsafe bundle");
    const content = "applyScript" in bundle ? bundle.applyScript : bundle.routerApplyScript;
    if (!content?.trim()) throw Error("Missing script");
    const plan = vps ? data.beforeDual?.vps ?? data.beforePlan : data.beforeDual?.router ?? data.beforeRouter;
    const settings = (plan?.sysctl ?? []).map(p => `${p.key} = ${p.value}`);
    if (plan && "uciChanges" in plan) {
      for (const change of plan.uciChanges) settings.push(`${change.section}.${change.option} = ${change.value}`);
    }
    scripts.push({
      name: vps ? "apply.sh" : "router-apply.sh", content, settings,
      target: `${vps ? s.profile : s.routerProfile} · ${user}@${host} · ${port}`
    });
  }
  return { scripts };
}

async function complete(s: State, data: TuneResponse, passwords: Passwords) {
  if (data.dryRun) throw Error("Unexpected dry run");
  const beforeVps = data.beforeDual?.vps ?? data.beforePlan;
  const beforeRouter = data.beforeDual?.router ?? data.beforeRouter;
  let afterVps = data.afterDual?.vps ?? data.afterPlan ?? data.comparison?.vpsDiff?.after;
  let afterRouter = data.afterDual?.router ?? data.afterRouter;
  // The CLI normally returns the automatic re-probe. Never substitute demo data for a missing observation.
  if (!data.comparison) {
    if (beforeVps && !afterVps) {
      const { report } = await post(s, "probe", request(s, "probe"));
      afterVps = analyzeLinkAndPlan(readReports(report)[0]!, {
        profileId: s.profile, bandwidthMbps: s.bandwidth, clientOs: s.os
      });
    }
    if (beforeRouter && !afterRouter) {
      const { snapshot } = await post(s, "inspect-router", connection(s, "router", passwords));
      afterRouter = analyzeRouterAndPlan(routerSnapshot(snapshot), { profileId: s.routerProfile, vpsPlan: afterVps });
    }
  }
  const result = data.comparison ?? buildTuningComparison({
    mode: s.mode, beforeVps, afterVps, beforeRouter, afterRouter,
    backups: {
      vpsBackupDir: (data.vpsExec ?? (s.mode === "vps-only" ? data.exec : undefined))?.backupDir,
      routerBackupDir: (data.routerExec ?? (s.mode === "router-only" ? data.exec : undefined))?.backupDir
    }
  });
  if (result.mode !== s.mode || !Array.isArray(result.metrics) || !result.backups ||
      (result.beforeIssues != null && !Array.isArray(result.beforeIssues)) ||
      (result.connectivity && !Array.isArray(result.connectivity.checks)) ||
      !Array.isArray(result.remainingFindings) || !Array.isArray(result.resolvedFindings) ||
      ![result.scoreDelta, result.beforeScore, result.afterScore, result.vpsResolvedCount, result.routerResolvedCount]
        .every(Number.isFinite)) throw Error("Invalid comparison");
  // A failed check describes the attempted changes, not the device state after rollback.
  const rollback = result.deliveryStatus === "rolled-back-on-check-failure" || result.deliveryStatus === "rollback-failed";
  const applied = data.ok && !rollback;
  if (applied && afterVps?.probe) {
    const probe = readReports(afterVps.probe)[0]!;
    if (probe.host === sanitizeHost(s.host.trim()) && probe.port === s.port) {
      s.reports = [probe];
      s.index = 0;
      s.source = "live";
      s.preset = "";
      s.draft = undefined;
      syncVpsRemote(s);
    }
  }
  if (applied && afterRouter?.snapshot) s.snapshot = routerSnapshot(afterRouter.snapshot);
  // Older CLI versions omit the issue list required by the Markdown formatter.
  s.result = { ...result, beforeIssues: result.beforeIssues ?? [] };
  if (!data.ok && !rollback) s.result.executionFailed = true;
  s.showResult = true;
}

export async function runTuning(s: State, action: TuningAction, passwords: Passwords) {
  if (!s.local || s.busy || (action === "confirm") !== !!s.preview) throw Error("Unavailable");
  // Read-only logins can overlap across devices. Keep shared CLI operations exclusive.
  if (action === "connect-vps" || action === "connect-router") {
    const device = action === "connect-vps" ? "vps" : "router";
    if (s.connStatus[device].state === "connecting") return;
    return connectDevice(s, device, passwords);
  }
  if (connecting(s)) throw Error("Unavailable");
  s.busy = action;
  s.preview = undefined;
  s.showResult = false;
  s.showHelp = false;
  try {
    if (action === "reset-host-key-vps" || action === "reset-host-key-router") {
      return await resetHostKeyAndConnect(s, action === "reset-host-key-vps" ? "vps" : "router", passwords);
    }
    if (action === "pick-key-vps" || action === "pick-key-router") {
      return await pickKeyFile(s, action === "pick-key-vps" ? "vps" : "router");
    }
    if (action === "measure") return await measure(s, passwords);
    if (action === "apply-ssh-config" || action === "remove-ssh-config") return await configureSsh(s, action);
    const device = { "vps-only": "vps", "router-only": "router", "dual-sync": "dual" }[s.mode];
    const endpoint = (action === "rollback" ? "rollback-" : "tune-") + device;
    const data: TuneResponse = await post(s, endpoint, payload(s, passwords, action), { acceptComparison: action === "confirm" });
    const failed = [data.exec, data.vpsExec, data.routerExec].some(exec =>
      exec && (exec.ok === false || exec.success === false || exec.exitCode));
    if (failed && !(action === "confirm" && data.comparison)) throw Error("Execution failed");
    if (action === "preview") s.preview = preview(s, data);
    else if (action === "confirm") await complete(s, { ...data, ok: data.ok && !failed }, passwords);
    else {
      s.result = undefined;
      if (s.mode !== "vps-only") resetConnection(s, "router");
      if (s.mode !== "router-only") resetConnection(s, "vps");
    }
  } finally {
    s.busy = undefined;
  }
}
