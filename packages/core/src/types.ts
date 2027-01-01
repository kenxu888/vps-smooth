export type Locale = "zh" | "en";
export type LinkDuplex = "full" | "half" | "unknown";
export type LinkState = "up" | "down" | "unknown";
export type Severity = "error" | "warning" | "info";
export type AuditCategory = "latency" | "stability" | "mtu" | "oci" | "ssh" | "security" | "router";
export type Grade = "A" | "B" | "C" | "D" | "F";
export type ClientOs = "windows" | "macos" | "linux";
export type TuningMode = "vps-only" | "router-only" | "dual-sync";
export type RouterProfileId = "openwrt-arm-side" | "openwrt-x86-main" | "linux-gateway";
export type VpsProfileId =
  | "oci-amd-micro" | "oci-arm-a1-small" | "oci-arm-a1-max"
  | "generic-1g" | "generic-4g" | "generic-8g-plus";

export interface VpsProfile {
  id: VpsProfileId;
  vendor: "oci" | "generic";
  label: string;
  labelZh: string;
  arch: "amd64" | "arm64" | "auto";
  vcpus: number;
  ramMb: number;
  diskGb: number;
  defaultBandwidthMbps: number;
  hasOciIptablesQuirk: boolean;
  description: string;
  descriptionZh: string;
}

export interface RouterProfile {
  id: RouterProfileId;
  osFamily: "openwrt" | "linux";
  role: "side-router" | "main-router" | "gateway";
  label: string;
  labelZh: string;
  arch: "arm64" | "amd64" | "auto";
  defaultRamMb: number;
  defaultConntrackMax: number;
  description: string;
  descriptionZh: string;
}

export interface OciRegionPreset {
  id: string;
  label: string;
  labelZh: string;
  typicalRttFromCnMs: number;
  defaultHost: string;
}

export interface TcpProbeSample {
  seq: number;
  ok: boolean;
  rttMs?: number;
  error?: "timeout" | "refused" | "unreachable" | "reset" | "dns" | "other";
  detail?: string;
}

export interface StackStats {
  family: 4 | 6;
  address?: string;
  sent: number;
  received: number;
  /** Fraction of attempts that failed, in [0, 1]. */
  lossRate: number;
  minMs?: number;
  p50Ms?: number;
  p95Ms?: number;
  maxMs?: number;
  meanMs?: number;
  jitterMs?: number;
  samples: TcpProbeSample[];
}

export interface SshBannerProbe {
  reachable: boolean;
  banner?: string;
  tcpConnectMs?: number;
  bannerMs?: number;
  totalMs?: number;
  protocolVersion?: string;
  software?: string;
  error?: string;
}

export interface PmtuProbe {
  status: "measured" | "icmp-blocked" | "skipped" | "error";
  mtu?: number;
  mss?: number;
  bottleneckRisk: "none" | "pppoe" | "tunnel" | "severe";
  detail?: string;
}

export interface RemoteSystemSnapshot {
  distro?: string;
  hostname?: string;
  arch?: string;
  kernel?: string;
  kernelMajor?: number;
  kernelMinor?: number;
  cpuModel?: string;
  cpuCores?: number;
  loadAvg?: string;
  uptimeSec?: number;
  ramMb?: number;
  ramUsedMb?: number;
  swapMb?: number;
  swapUsedMb?: number;
  diskTotalGb?: number;
  diskUsedGb?: number;
  diskAvailGb?: number;
  diskUsedPct?: number;
  netIface?: string;
  linkSpeedMbps?: number;
  linkDuplex?: LinkDuplex;
  linkState?: LinkState;
  nicDriver?: string;
  netMtu?: number;
  ipv4Addr?: string;
  ipv6Addr?: string;
  gatewayIp?: string;
  congestionControl?: string;
  availableCongestion?: string[];
  defaultQdisc?: string;
  mtuProbing?: number;
  hasIptablesReject?: boolean;
  firewallBackend?: "nftables" | "iptables" | "ufw" | "firewalld" | "none";
  sshDaemon?: "openssh" | "dropbear" | "unknown";
  sshPort?: number;
  passwordAuthEnabled?: boolean;
  rootLoginPolicy?: string;
  journalUsedMb?: number;
  isOci?: boolean;
}

export interface RouterSystemSnapshot {
  osFamily?: "openwrt" | "linux";
  distro?: string;
  hostname?: string;
  arch?: string;
  kernel?: string;
  ramMb?: number;
  ramUsedMb?: number;
  swapMb?: number;
  swapUsedMb?: number;
  diskTotalMb?: number;
  diskUsedMb?: number;
  diskAvailMb?: number;
  diskUsedPct?: number;
  overlayAvailMb?: number;
  cpuModel?: string;
  cpuCores?: number;
  loadAvg?: string;
  uptimeSec?: number;
  sshDaemon?: "dropbear" | "openssh" | "unknown";
  firewallBackend?: "fw4-nftables" | "fw3-iptables" | "nftables" | "iptables" | "none";
  isSideRouter?: boolean;
  congestionControl?: string;
  availableCongestion?: string[];
  defaultQdisc?: string;
  availableQdiscs?: string[];
  rpFilter?: number;
  acceptRedirects?: number;
  conntrackMax?: number;
  conntrackCount?: number;
  conntrackTcpEstablished?: number;
  mtuFixEnabled?: boolean;
  flowOffloading?: number;
  packetSteering?: boolean;
  netIface?: string;
  linkSpeedMbps?: number;
  linkDuplex?: LinkDuplex;
  linkState?: LinkState;
  nicDriver?: string;
  lanIface?: string;
  lanIp?: string;
  wanIp?: string;
  gatewayIp?: string;
  wanMtu?: number;
}

export interface HostProbeReport {
  version: string;
  timestamp: string;
  host: string;
  port: number;
  label?: string;
  ipv4?: StackStats;
  ipv6?: StackStats;
  preferredFamily: 4 | 6 | "none";
  sshBanner?: SshBannerProbe;
  pmtu?: PmtuProbe;
  remote?: RemoteSystemSnapshot;
}

export interface DimensionScore {
  category: AuditCategory;
  score: number;
  findingCount: number;
}

export interface AuditSummary {
  score: number;
  grade: Grade;
  errorCount: number;
  warningCount: number;
  infoCount: number;
}

export interface LinkSummary extends AuditSummary {
  preferredFamily: HostProbeReport["preferredFamily"];
  effectiveRttMs?: number;
  p95RttMs?: number;
  jitterMs?: number;
  lossRate: number;
  effectiveMtu: number;
  bdpBytes: number;
  /** Binary megabytes (MiB). */
  bdpMb: number;
  dimensionScores: DimensionScore[];
}

export interface RuleDefinition {
  ruleId: string;
  severity: Severity;
  category: AuditCategory;
  title: string;
  titleZh: string;
  message: string;
  messageZh: string;
  recommendation: string;
  recommendationZh: string;
}

export interface AuditFinding extends RuleDefinition {
  evidence?: string;
}

export interface SysctlParam {
  key: string;
  value: string;
  reason: string;
  reasonZh: string;
  category: "congestion" | "buffers" | "mtu" | "keepalive" | "queue" | "memory";
}

export interface MemoryPlan {
  enableZram: boolean;
  zramMb: number;
  enableSwapfile: boolean;
  swapfileMb: number;
  swappiness: number;
  vfsCachePressure: number;
  journalMaxUseMb: number;
  reason: string;
  reasonZh: string;
}

export interface FirewallPlan {
  isOciUbuntuQuirk: boolean;
  sshPort: number;
  preserveActiveSsh: boolean;
  openPorts: number[];
  useSafeIptablesRule: boolean;
  neverFlushWarning: string;
  neverFlushWarningZh: string;
}

export interface SshClientPlan {
  hostAlias: string;
  hostName: string;
  user: string;
  port: number;
  clientOs: ClientOs;
  addressFamily: "inet" | "inet6" | "any";
  serverAliveInterval: number;
  serverAliveCountMax: number;
  connectTimeout: number;
  tcpKeepAlive: boolean;
  controlMaster: boolean;
  controlPersist: string;
  ipQos: string;
  compression: boolean;
  proxyJump?: string;
  notes: Array<{ severity: "info" | "warning"; message: string; messageZh: string }>;
}

export interface OptimizationPlan {
  version: string;
  profile: VpsProfile;
  bandwidthMbps: number;
  probe: HostProbeReport;
  summary: LinkSummary;
  findings: AuditFinding[];
  sysctl: SysctlParam[];
  memory: MemoryPlan;
  firewall: FirewallPlan;
  sshClient: SshClientPlan;
}

export interface RouterUciChange {
  section: string;
  option: string;
  value: string;
  reason: string;
  reasonZh: string;
}

export interface RouterPlan {
  version: string;
  profile: RouterProfile;
  snapshot: RouterSystemSnapshot;
  summary: AuditSummary;
  findings: AuditFinding[];
  sysctl: SysctlParam[];
  uciChanges: RouterUciChange[];
  conntrackTimeoutSec: number;
  safeBoundaries: string[];
  safeBoundariesZh: string[];
}

export interface DualSyncAlignment {
  effectiveMtu: number;
  routerMtuFix: boolean;
  vpsMtuProbing: 1 | 2;
  congestionPair: string;
  qdiscPair: string;
  sshServerAliveSec: number;
  routerConntrackTimeoutSec: number;
  vpsKeepaliveSec: number;
  rationale: string;
  rationaleZh: string;
}

export interface DualSyncPlan {
  version: string;
  mode: TuningMode;
  vps?: OptimizationPlan;
  router?: RouterPlan;
  alignment?: DualSyncAlignment;
  combinedScore: number;
  combinedGrade: Grade;
}

export interface AnalyzePlanOptions {
  profileId?: VpsProfileId;
  bandwidthMbps?: number;
  clientOs?: ClientOs;
  sshUser?: string;
  sshAlias?: string;
  openPorts?: number[];
  proxyJump?: string;
  ignoreRules?: string[];
}

export interface NodeRankingEntry {
  rank: number;
  host: string;
  label?: string;
  summary: LinkSummary;
  plan: OptimizationPlan;
}

export interface MultiNodeComparison {
  rankings: NodeRankingEntry[];
  /** Absent when no reachable node was measured. */
  best?: NodeRankingEntry;
  verdict: string;
  verdictZh: string;
}

/** Deltas are after minus before. Missing measurements stay undefined. */
export interface PlanDiffReport {
  before: OptimizationPlan;
  after: OptimizationPlan;
  scoreDelta: number;
  rttDeltaMs?: number;
  jitterDeltaMs?: number;
  lossDelta: number;
  resolvedFindings: AuditFinding[];
  newFindings: AuditFinding[];
}

export interface ComparisonMetricDelta {
  key: string;
  label: string;
  labelZh: string;
  before: string;
  after: string;
  deltaText: string;
  improved: "better" | "worse" | "unchanged";
}

export type ConnectivityScope = "intranet" | "internet";

export interface ConnectivityCheckItem {
  id: string;
  scope: ConnectivityScope;
  target: string;
  label: string;
  labelZh: string;
  passed: boolean;
  latencyMs?: number;
  detail?: string;
  detailZh?: string;
}

export interface ConnectivityVerificationReport {
  checkedAt: string;
  intranetPassed: boolean;
  internetPassed: boolean;
  allPassed: boolean;
  autoRolledBack: boolean;
  rollbackSucceeded?: boolean;
  checks: ConnectivityCheckItem[];
  summaryText: string;
  summaryTextZh: string;
}

export type TuningDeliveryStatus =
  | "verified-delivered"
  | "rolled-back-on-check-failure"
  | "rollback-failed"
  | "offline-demo";

export interface BeforeIssueEntry {
  source: "vps" | "router";
  finding: AuditFinding;
  status: "resolved" | "remaining";
}

export interface TuningComparisonReport {
  mode: TuningMode;
  timestamp: string;
  beforeScore: number;
  afterScore: number;
  scoreDelta: number;
  beforeGrade: Grade;
  afterGrade: Grade;
  metrics: ComparisonMetricDelta[];
  vpsDiff?: PlanDiffReport;
  routerResolvedCount: number;
  vpsResolvedCount: number;
  resolvedFindings: AuditFinding[];
  remainingFindings: AuditFinding[];
  beforeIssues: BeforeIssueEntry[];
  connectivity?: ConnectivityVerificationReport;
  deliveryStatus: TuningDeliveryStatus;
  backups: {
    sshConfigBackup?: string;
    vpsBackupDir?: string;
    routerBackupDir?: string;
  };
  summaryText: string;
  summaryTextZh: string;
}
