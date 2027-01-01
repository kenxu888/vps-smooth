import type { LinkSummary, Locale, OptimizationPlan } from "@vps-smooth/core";
import { positiveInteger } from "./sanitize.js";

export const GENERATOR_VERSION = "1.0.1";

export function translate(locale?: Locale) {
  return (en: string, zh: string) => locale === "zh" ? zh : en;
}

export function measurement(value: number | undefined, unit: string): string {
  return value === undefined ? "—" : Number(value.toFixed(2)) + unit;
}

export function linkLine(summary: LinkSummary, locale?: Locale): string {
  const t = translate(locale);
  const family = summary.preferredFamily === 4 ? "IPv4"
    : summary.preferredFamily === 6 ? "IPv6" : t("auto", "自动");
  return [
    "RTT " + measurement(summary.effectiveRttMs, " ms"),
    t("Jitter", "抖动") + " " + measurement(summary.jitterMs, " ms"),
    t("Loss", "丢包率") + " " + measurement(summary.lossRate * 100, "%"),
    t("Preferred stack", "首选协议栈") + " " + family
  ].join(" · ");
}

/** Core sizes TCP windows against the smaller of measured and profile RAM. */
export function ramLimit(plan: OptimizationPlan): number {
  const observed = plan.probe.remote?.ramMb;
  const profile = positiveInteger(plan.profile.ramMb);
  return observed && Number.isFinite(observed) && observed > 0 ? Math.min(profile, observed) : profile;
}

export function singleLine(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");
}
