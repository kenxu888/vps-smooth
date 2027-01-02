import {
  PRESET_SCENARIOS, analyzeLinkAndPlan, createSimulatedProbe, diffPlans, getVpsProfile,
  detectDefaultLocale, inferProfileFromRemote, rankNodes, type HostProbeReport, type Locale, type VpsProfileId,
  type RemoteSystemSnapshot, type RouterProfileId, type RouterSystemSnapshot, type TuningComparisonReport, type TuningMode
} from "@vps-smooth/core";
import { sanitizePort } from "@vps-smooth/generator";
import { readReports, snapshot, type Bootstrap } from "./reports.js";

export const views = ["probe", "ssh", "server", "compare", "diff"] as const;
export const files = {
  applyScript: "apply.sh", rollbackScript: "rollback.sh",
  sysctlConf: "99-vps-smooth.conf", auditPlanMarkdown: "audit-plan.md"
};
export const routerFiles = { routerApplyScript: "router-apply.sh", routerRollbackScript: "router-rollback.sh" };
export const dualFile = { dualAuditPlanMarkdown: "dual-audit-plan.md" };
export type Tab = keyof typeof files | keyof typeof routerFiles | keyof typeof dualFile;
export type Device = "vps" | "router";
export type ConnState = "idle" | "connecting" | "connected" | "error";
const sshErrorCodes = [
  "host-key-changed", "auth-failed", "connection-refused", "timeout",
  "host-unreachable", "key-permissions", "legacy-algorithm", "ssh-not-found", "unknown"
] as const;
export type SshErrorCode = typeof sshErrorCodes[number];
type ConnectionStatus = { state: ConnState; error?: string; errorCode?: SshErrorCode; target?: string };
export type AuthMode = "agent" | "key" | "password";
export type TuningAction = "measure" | "apply-ssh-config" | "remove-ssh-config" | "preview" | "confirm" | "rollback"
  | `connect-${Device}` | `pick-key-${Device}` | `reset-host-key-${Device}`;
export type ComparisonResult = TuningComparisonReport & { executionFailed?: boolean };
export interface Preview {
  scripts: { name: string; content: string; target: string; settings: string[] }[];
}
export type View = typeof views[number];
export type Source = "preset" | "live" | "import" | "simulation";
export type Operation = "probe" | "probe-many" | "inspect";
const scenario = (id: string) => PRESET_SCENARIOS.find(p => p.id === id)!;
const initial = scenario("oci-sanjose-arm-dualstack");
const regions = scenario("oci-multi-region");
const baseline = scenario("oci-before-after");

function simulation(r: HostProbeReport) {
  const preferred = r.preferredFamily === 6 ? r.ipv6 : r.ipv4;
  const ms = (v: number) => Number(v.toFixed(2));
  return {
    rtt: ms(r.ipv4?.p50Ms ?? 60), jitter: ms(preferred?.jitterMs ?? 0),
    loss: Number(((preferred?.lossRate ?? 0) * 100).toFixed(1)),
    rtt6: r.ipv6?.p50Ms === undefined ? undefined : ms(r.ipv6.p50Ms),
    mtu: Math.min(1500, Math.max(1280, r.pmtu?.mtu ?? 1500))
  };
}

function browserLocale() {
  return detectDefaultLocale(typeof navigator === "undefined" ? [] : [...(navigator.languages ?? []), navigator.language]);
}

export function stripSurroundingQuotes(value: string) {
  const text = value.trim();
  if (text.length > 1 && (text[0] === '"' || text[0] === "'") && text.at(-1) === text[0]) {
    return text.slice(1, -1).trim();
  }
  return text;
}

export function createState(local?: Bootstrap, locale: Locale = local?.defaultLocale ?? browserLocale()) {
  const state = {
    local, locale, theme: "light" as "light" | "dark", view: "probe" as View,
    source: "preset" as Source, preset: initial.id as string,
    reports: [...initial.reports], index: 0, sim: simulation(initial.reports[0]!),
    profile: initial.options.profileId!, bandwidth: initial.options.bandwidthMbps!, customBandwidth: false,
    os: local?.defaultOs ?? initial.options.clientOs!,
    alias: "", user: "", sshPort: 22, proxyJump: "", draft: undefined as string | undefined,
    host: "", port: 22, count: 8, includePmtu: false, inspectTarget: "", targets: "",
    busy: undefined as Operation | TuningAction | undefined,
    mode: "vps-only" as TuningMode, routerProfile: "openwrt-arm-side" as RouterProfileId,
    authMode: "agent" as AuthMode, keyPath: "",
    connStatus: { vps: { state: "idle" }, router: { state: "idle" } } as Record<Device, ConnectionStatus>,
    vpsRemote: undefined as RemoteSystemSnapshot | undefined,
    writtenAliases: {} as Partial<Record<Device, string>>,
    router: { host: "", port: 22, user: "root", authMode: "agent" as AuthMode, keyPath: "" },
    snapshot: undefined as RouterSystemSnapshot | undefined,
    preview: undefined as Preview | undefined, result: undefined as ComparisonResult | undefined,
    showResult: false, showHelp: false,
    hardenSsh: false, applyFirewall: true, ports: "", tab: "applyScript" as Tab,
    query: "", severity: "all",
    before: baseline.reports[0]!, after: baseline.reports[1]!
  };
  if (local?.preloadedReports?.length) loadReports(state, local.preloadedReports, "import");
  if (local) state.user = getVpsProfile(state.profile).vendor === "oci" ? "ubuntu" : "root";
  return state;
}

export type State = ReturnType<typeof createState>;
export const active = (s: State) => s.reports[s.index]!;
export const example = (s: State) => s.source === "preset" || s.source === "simulation";
export const connecting = (s: State) => Object.values(s.connStatus).some(status => status.state === "connecting");

export function resetConnection(s: State, device: Device) {
  s.connStatus[device] = { state: "idle" };
  if (device === "vps") s.vpsRemote = undefined;
  else s.snapshot = undefined;
}

export function syncVpsRemote(s: State) {
  const report = active(s);
  if (example(s) || report.host !== s.host || report.port !== s.port) return;
  // A subsequent TCP-only probe has no SSH information of its own.
  if (!report.remote && s.vpsRemote && s.connStatus.vps.target === `${report.host}:${report.port}`) {
    s.reports[s.index] = { ...report, remote: s.vpsRemote };
  }
  s.vpsRemote = active(s).remote;
}

function syncTarget(s: State) {
  const r = active(s);
  s.draft = undefined;
  s.alias = "";
  s.sshPort = r.port;
  s.inspectTarget = "";
  s.sim = simulation(r);
  s.host = example(s) ? "" : r.host;
  s.port = r.port;
  if (example(s) || s.connStatus.vps.target !== `${r.host}:${r.port}`) resetConnection(s, "vps");
  syncVpsRemote(s);
  s.query = "";
  s.severity = "all";
}

export function selectPreset(s: State, id: string) {
  const preset = scenario(id);
  if (!preset) return;
  s.preset = id;
  s.source = "preset";
  s.reports = [...preset.reports];
  s.index = 0;
  s.profile = preset.options.profileId!;
  s.os = s.local?.defaultOs ?? preset.options.clientOs ?? "linux";
  s.bandwidth = preset.options.bandwidthMbps ?? getVpsProfile(s.profile).defaultBandwidthMbps;
  s.customBandwidth = false;
  s.user = s.local ? (getVpsProfile(s.profile).vendor === "oci" ? "ubuntu" : "root") : "";
  s.proxyJump = "";
  syncTarget(s);
}

export function loadReports(s: State, reports: HostProbeReport[], source: "import" | "live") {
  s.reports = [...reports];
  s.index = 0;
  s.source = source;
  s.preset = "";
  syncTarget(s);
  if (active(s).remote) setProfile(s, inferProfileFromRemote(active(s).remote).id);
}

export function selectNode(s: State, index: number) {
  if (!s.reports[index]) return;
  s.index = index;
  syncTarget(s);
  if (!example(s) && active(s).remote) setProfile(s, inferProfileFromRemote(active(s).remote).id);
}

export function simulate(s: State, key: keyof State["sim"], value?: number) {
  const old = active(s);
  s.draft = undefined;
  if (value !== undefined) s.sim[key] = value;
  else if (key === "rtt6") s.sim.rtt6 = undefined;
  else return;
  const { rtt, jitter, loss, mtu, rtt6 } = s.sim;
  s.reports[s.index] = createSimulatedProbe({
    host: old.host, port: old.port, label: old.label, remote: old.remote, mtu,
    rttMs: rtt, jitterMs: jitter, lossRate: loss / 100,
    ipv6: rtt6 === undefined ? undefined : { rttMs: rtt6 },
    sampleCount: Number.isInteger(loss) ? 100 : 1000
  });
  s.source = "simulation";
}

export function setProfile(s: State, id: VpsProfileId) {
  const profile = getVpsProfile(id);
  s.draft = undefined;
  if (!s.customBandwidth) s.bandwidth = profile.defaultBandwidthMbps;
  s.profile = id;
  // A demo machine follows the selected hardware. Real inspection data always takes precedence.
  if (s.preset) {
    s.reports = s.reports.map(r => ({
      ...r, remote: { ...r.remote, ramMb: profile.ramMb, arch: profile.arch, isOci: profile.vendor === "oci",
        hasIptablesReject: profile.hasOciIptablesQuirk && r.remote?.hasIptablesReject }
    }));
  }
}

export function extraPorts(s: State) {
  if (!s.applyFirewall || !s.ports.trim()) return [];
  return s.ports.split(/[,，]/).map(part => {
    if (!/^\d+$/.test(part.trim())) throw Error("Invalid port");
    return sanitizePort(Number(part));
  });
}

export function currentPlan(s: State) {
  const plan = analyzeLinkAndPlan(active(s), {
    profileId: s.profile, bandwidthMbps: s.bandwidth, clientOs: s.os,
    sshAlias: s.alias || undefined, sshUser: s.user || undefined, proxyJump: s.proxyJump || undefined,
    openPorts: s.view === "server" ? extraPorts(s) : []
  });
  // The client may connect via port forwarding. Preserve the observed server port for firewall rules.
  plan.sshClient.port = s.sshPort;
  return plan;
}

export function comparison(s: State) {
  return s.reports.length > 1
    ? rankNodes(s.reports, { profileId: s.profile, bandwidthMbps: s.bandwidth, clientOs: s.os })
    : rankNodes(regions.reports, regions.options);
}

export function chooseRank(s: State, rank: number) {
  const target = comparison(s).rankings.find(node => node.rank === rank)!;
  if (s.reports.length === 1) selectPreset(s, regions.id);
  selectNode(s, s.reports.indexOf(target.plan.probe));
  s.view = "probe";
}

export function difference(s: State) {
  return diffPlans(analyzeLinkAndPlan(s.before), analyzeLinkAndPlan(s.after));
}

export function request(s: State, op: Operation) {
  if (op === "probe-many") {
    const targets = s.targets.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!targets.length || targets.length > 12) throw Error("Expected 1–12 targets");
    return { targets, count: s.count };
  }
  if (op === "inspect") {
    const { host, port } = active(s);
    const [user, target, extra] = s.inspectTarget.trim().split("@");
    if (example(s) || !user || extra !== undefined ||
        target?.replace(/^\[(.+)\]$/, "$1").toLowerCase() !== host.toLowerCase()) {
      throw Error("Inspect the active report host");
    }
    return { user, host, port };
  }
  if (!s.host.trim()) throw Error("Missing target");
  return { host: s.host.trim(), port: s.port, count: s.count, includePmtu: s.includePmtu, family: "both" };
}

export class ApiError extends Error {
  constructor(message: string, readonly errorCode?: SshErrorCode) {
    super(message);
    this.name = "ApiError";
  }
}

export async function post(s: State, endpoint: string, payload: object, options?: { acceptComparison: boolean }) {
  if (!s.local) throw Error("Offline");
  const response = await fetch(s.local.apiBase + "/api/" + endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    mode: "same-origin", redirect: "error", cache: "no-store"
  });
  const data = await response.json().catch(() => undefined);
  // A failed verification can carry the complete report, even on a non-2xx response.
  if (options?.acceptComparison && data?.comparison && typeof data.comparison === "object" &&
      !Array.isArray(data.comparison)) return { ...data, ok: response.ok && data.ok === true };
  if (!response.ok || data?.ok !== true) {
    if (sshErrorCodes.includes(data?.errorCode)) {
      throw new ApiError(typeof data.error === "string" ? data.error : "Operation failed", data.errorCode);
    }
    throw Error(response.ok ? "Operation failed" : "Request failed");
  }
  return data;
}

export async function runLocal(s: State, op: Operation) {
  if (!s.local || s.busy || connecting(s)) throw Error("Unavailable");
  const body = request(s, op);
  const original = active(s);
  s.busy = op;
  try {
    const data = await post(s, op, body);
    if (active(s) !== original) throw Error("Stale operation");
    if (op === "inspect") {
      const remote = { ...original.remote, ...snapshot(data.snapshot) };
      s.draft = undefined;
      s.reports[s.index] = { ...original, remote };
      syncVpsRemote(s);
      if (remote.ramMb || remote.isOci !== undefined) setProfile(s, inferProfileFromRemote(remote).id);
    } else {
      loadReports(s, readReports(op === "probe" ? data.report : data.reports), "live");
    }
  } finally {
    s.busy = undefined;
  }
}
