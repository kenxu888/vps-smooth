export const ACTION_MANIFEST = {
  name: "VPS Smooth",
  description: "Audit VPS Smooth probes, SSH configs, OCI/Linux sysctl plans, and OpenWrt/Linux router scripts for lockout risks.",
  using: "node20",
  main: "packages/action/dist/action.cjs"
} as const;

export const ACTION_INPUT_NAMES = [
  "files", "profile", "client-os", "locale", "fail-on", "write-summary", "annotate",
  "comment-pr", "github-token", "working-directory"
] as const;

export const ACTION_OUTPUT_NAMES = [
  "score", "grade", "error-count", "warning-count", "info-count", "passed",
  "report-json-path", "report-markdown-path"
] as const;

export const INPUT_DEFAULTS = {
  profile: "oci-amd-micro",
  "client-os": "linux",
  locale: "en",
  "fail-on": "error",
  "write-summary": "true",
  annotate: "true",
  "comment-pr": "false"
} as const;
