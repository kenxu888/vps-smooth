export { CORE_VERSION, CORE_VERSION as PACKAGE_VERSION, detectDefaultLocale } from "./version.js";
export type * from "./types.js";
export { VPS_PROFILES, OCI_REGIONS, getVpsProfile, inferProfileFromRemote } from "./profiles.js";
export { ROUTER_PROFILES, getRouterProfile, inferRouterProfile } from "./router-profiles.js";
export { computeStackStats, choosePreferredFamily, computeBdpBytes } from "./scoring.js";
export { computeSysctlPlan, computeMemoryPlan, computeSshClientPlan } from "./bdp.js";
export { RULE_CATALOG } from "./rules.js";
export { analyzeLinkAndPlan } from "./audit.js";
export { analyzeRouterAndPlan, analyzeDualSyncPlan } from "./router.js";
export { auditSysctlText, auditSshConfigText, auditRouterScriptText } from "./static-audit.js";
export { rankNodes, diffPlans, buildTuningComparison, evaluateConnectivityVerification } from "./compare.js";
export { PRESET_SCENARIOS, ROUTER_PRESETS, createSimulatedProbe } from "./presets.js";
export type { PresetScenario, RouterPreset, SimulatedProbeParams, SimulatedStack } from "./presets.js";
export {
  formatUptime, formatLinkSpeed,
  formatPlanText, formatPlanMarkdown, formatPlanJson, formatComparisonText,
  formatComparisonMarkdown, formatDiffText, formatDiffMarkdown, formatTuningComparisonMarkdown
} from "./formatter.js";
