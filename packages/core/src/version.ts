import type { Locale } from "./types.js";

export const CORE_VERSION = "1.0.1";

export function detectDefaultLocale(localeHint?: string | readonly string[]): Locale {
  const hints = typeof localeHint === "string" ? [localeHint] : localeHint;
  return hints?.some(hint => /^zh/i.test(hint)) ? "zh" : "en";
}
