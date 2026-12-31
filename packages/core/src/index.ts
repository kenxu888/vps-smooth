export { CORE_VERSION, CORE_VERSION as PACKAGE_VERSION } from "./version.js";
export type * from "./types.js";
export { VPS_PROFILES, OCI_REGIONS, getVpsProfile, inferProfileFromRemote } from "./profiles.js";
export { computeStackStats, choosePreferredFamily, computeBdpBytes } from "./scoring.js";
export { computeSysctlPlan, computeMemoryPlan, computeSshClientPlan } from "./bdp.js";
export { RULE_CATALOG } from "./rules.js";
export { analyzeLinkAndPlan } from "./audit.js";
export { auditSysctlText, auditSshConfigText } from "./static-audit.js";
export { rankNodes, diffPlans } from "./compare.js";
export { PRESET_SCENARIOS, createSimulatedProbe } from "./presets.js";
export type { PresetScenario, SimulatedProbeParams, SimulatedStack } from "./presets.js";
export {
  formatPlanText, formatPlanMarkdown, formatPlanJson, formatComparisonText,
  formatComparisonMarkdown, formatDiffText, formatDiffMarkdown
} from "./formatter.js";
