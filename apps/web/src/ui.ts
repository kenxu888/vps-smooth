import type { AuditFinding, Locale, VpsProfile } from "@vps-smooth/core";
import type { ComparisonResult, State } from "./state.js";

export const translate = (locale: Locale) => (zh: string, en: string) => locale === "zh" ? zh : en;
export type T = ReturnType<typeof translate>;

// Legacy comparisons may omit status or default to verified even when execution failed.
export function deliveryWarning(report: ComparisonResult, t: T) {
  if (report.executionFailed) {
    return t("优调执行异常 · 请检查设备状态并重新实测", "Tuning failed · Check the devices and probe again");
  }
  if (!report.deliveryStatus) return t("未提供交付状态", "Delivery status unavailable");
}

export function escape(value: unknown) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export const num = (n?: number, units = "") => n === undefined ? "—" : Number(n.toFixed(2)) + units;
export const selected = (v: boolean) => v ? " selected" : "";
export const activeClass = (v: boolean) => v ? " active" : "";

const paths = {
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  terminal: "M4 5l7 7-7 7m9 0h7",
  server: "M5 3h14q2 0 2 2v4q0 2-2 2H5q-2 0-2-2V5q0-2 2-2zm0 10h14q2 0 2 2v4q0 2-2 2H5q-2 0-2-2v-4q0-2 2-2zM7 7h.1M7 17h.1",
  chart: "M4 20v-7m7 7V4m7 16V9",
  diff: "M3 7h17l-4-4m5 14H4l4 4",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 4.5 2.6Q12 12.5 12 14m0 3h.01",
  moon: "M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0Z",
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20m-10-10q-8 10 0 20 8-10 0-20Z",
  sliders: "M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0zm7 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  reset: "M3 4v6h6M3.5 10A9 9 0 1 1 5 17",
  upload: "M7 18H6a4.5 4.5 0 0 1-.6-9A7 7 0 0 1 19 9a4.6 4.6 0 0 1-1 9h-1m-5 3V11l-3 3m3-3 3 3",
  speed: "M4 19a10 10 0 1 1 16 0ZM12 14l5-6M5 12h1m6-7v1m6 6h1M11 14a1 1 0 1 1 2 0 1 1 0 1 1-2 0Z",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2",
  layers: "m2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5",
  shield: "M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5zM8 12l3 3 5-6",
  check: "m5 12 4 4L19 6",
  cross: "M6 6l12 12M6 18 18 6",
  list: "M9 4H6q-2 0-2 2v14q0 2 2 2h12q2 0 2-2V6q0-2-2-2h-3m-6-2h6v4H9zm0 10 2 2 4-4m-6 8h6",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6",
  copy: "M9 9h12v12H9ZM5 15H3V3h12v2",
  download: "M12 3v12m-5-5 5 5 5-5M3 15v5h18v-5",
  spark: "M11 4q2 8 9 9-7 1-9 9-1-8-9-9 8-1 9-9ZM19 2v5m-2.5-2.5h5",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  wave: "M2 12v1m4-5v9m4-14v18m4-14v10m4-8v6m4-4v2",
  chip: "M5 5h14v14H5Zm4 4h6v6H9Zm0-7v3m6-3v3m7 4h-3m3 6h-3M9 19v3m6-3v3M2 9h3m-3 6h3",
  signal: "M3 19h2v2H3Zm5-5h2v7H8Zm5-5h2v12h-2Zm5-6h2v18h-2Z",
  folder: "M2 5q0-1 1-1h6l2 3h10q1 0 1 1v11q0 1-1 1H3q-1 0-1-1ZM2 10h20",
  network: "M9 3h6v5H9ZM2 16h7v5H2Zm13 0h7v5h-7zM12 8v4m-7 4v-4h14v4"
};
export type Icon = keyof typeof paths;
export function icon(name: Icon) {
  return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
}

export function heading(name: Icon, title: string, extra = "") {
  return `<div class="heading row"><h2 class="row">${icon(name)}${title}</h2>${extra}</div>`;
}

export function button(action: string, label: string, name?: Icon, cls = "", disabled = false) {
  return `<button type="button" class="btn ${cls}" data-action="${action}"${disabled ? " disabled" : ""}>${name ? icon(name) : ""}${label}</button>`;
}

export function field(key: string, label: string, value: string | number | undefined, opts: {
  placeholder?: string; unit?: string; min?: number; max?: number; step?: number; optional?: boolean; disabled?: boolean;
} = {}) {
  const type = opts.min === undefined ? 'type="text"' :
    `type="number" min="${opts.min}" max="${opts.max}" step="${opts.step ?? 1}"${opts.optional ? "" : " required"}`;
  return `<label class="field">${label}<span class="control"><input name="${key}" ${type} value="${escape(value ?? "")}"
    placeholder="${escape(opts.placeholder ?? "")}" autocomplete="off" spellcheck="false"${opts.disabled ? " disabled" : ""}>
    ${opts.unit ? `<small>${opts.unit}</small>` : ""}</span></label>`;
}

export function toggle(key: string, title: string, checked: boolean) {
  return `<label class="toggle row"><input name="${key}" type="checkbox"${checked ? " checked" : ""}>${title}</label>`;
}

export function dropzone(t: T, id = "report", label = t("导入 probe.json", "Import probe.json")) {
  return `<label class="drop" data-drop="${id}"><input type="file" name="${id}" accept=".json,application/json">
    ${icon("upload")}<span><b>${label}</b><small>${t("点击选择或拖放 JSON 文件", "Choose or drop a JSON file")}</small></span></label>`;
}

export function profileName(t: T, profile: VpsProfile) {
  if (profile.vendor === "oci") return profile.id === "oci-amd-micro" ? "OCI AMD 1C1G" : profile.label;
  return t("通用 ", "Generic ") + profile.ramMb / 1024 + "G" + (profile.ramMb >= 8192 ? "+" : "");
}

export function severityLabel(t: T, severity: AuditFinding["severity"]) {
  const levels = { info: t("提示", "Info"), warning: t("警告", "Warning"), error: t("严重", "Error") };
  return levels[severity];
}

export function finding(s: State, f: AuditFinding, matched = true) {
  const t = translate(s.locale);
  return `<article class="finding">
    <div class="row"><span class="badge ${matched ? escape(f.severity) : ""}">${matched ? severityLabel(t, f.severity) : t("未触发", "Inactive")}</span>
    <b>${escape(t(f.titleZh, f.title))}</b><small>${escape(f.ruleId)}</small></div>
    <p>${escape(t(f.messageZh, f.message))} ${f.evidence ? `<code>${escape(f.evidence)}</code>` : ""}</p>
    <p class="fix">${icon("spark")}${escape(t(f.recommendationZh, f.recommendation))}</p></article>`;
}
