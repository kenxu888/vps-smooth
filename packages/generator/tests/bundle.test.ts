import { describe, expect, it } from "vitest";
import {
  analyzeLinkAndPlan, auditSshConfigText, auditSysctlText, createSimulatedProbe, PRESET_SCENARIOS, VPS_PROFILES
} from "@vps-smooth/core";
import { GENERATOR_VERSION, generateOptimizationBundle, validateGeneratedBundle } from "../src/index.js";

const combinations = PRESET_SCENARIOS.flatMap(preset => VPS_PROFILES.flatMap(({ id: profileId }) =>
  (["windows", "macos", "linux"] as const).flatMap(clientOs =>
    (["zh", "en"] as const).map(locale => ({ preset, profileId, clientOs, locale }))
  )
));

describe("generator release matrix", () => {
  it("covers all 144 requested combinations", () => {
    expect(GENERATOR_VERSION).toBe("1.0.0");
    expect(combinations).toHaveLength(144);
  });

  it.each(combinations)("$preset.id / $profileId / $clientOs / $locale", ({ preset, profileId, clientOs, locale }) => {
    for (const report of preset.reports) {
      const plan = analyzeLinkAndPlan(report, { ...preset.options, profileId, clientOs });
      const bundle = generateOptimizationBundle(plan, { locale });
      expect(bundle.safety).toEqual({ passed: true, errors: [], warnings: [] });
      expect(auditSshConfigText(bundle.sshConfig, clientOs)).toEqual([]);
      expect(auditSysctlText(bundle.sysctlConf, profileId)).toEqual([]);
      for (const value of Object.values(bundle)) {
        if (typeof value === "string") {
          expect(value).not.toContain("\r");
          expect(value.endsWith("\n")).toBe(true);
        }
      }
      expect(bundle.applyScript + bundle.rollbackScript).not.toMatch(/ip6?tables\s+-F\b|--flush|ufw .*reset/);
    }
  });
});

describe("bundle safety checks", () => {
  const plan = analyzeLinkAndPlan(createSimulatedProbe({ port: 2222 }), { clientOs: "windows", openPorts: [443] });
  const bundle = generateOptimizationBundle(plan, { hardenSsh: true });

  it.each([
    "iptables -F", "ip6tables -F INPUT", "iptables -t filter --flush", "ip6tables-nft -w 5 -F",
    "ufw --force reset", "nft flush ruleset", "iptables-restore"
  ])("detects destructive firewall commands in either script (%s)", command => {
    for (const name of ["applyScript", "rollbackScript"] as const) {
      const changed = { ...bundle, [name]: bundle[name] + command + "\n" };
      expect(validateGeneratedBundle(changed, plan).passed).toBe(false);
    }
  });

  it("detects missing guards, CRLF, and independent core audit failures", () => {
    for (const changed of [
      { applyScript: bundle.applyScript.replace("if ! sshd -t", "if false") },
      { rollbackScript: bundle.rollbackScript.replace("if ! sshd -t", "if false") },
      { applyScript: bundle.applyScript.replace('save_file "$SSHD"', "true") },
      { applyScript: bundle.applyScript.replace("SSH_PORT=2222", "SSH_PORT=22") },
      { applyScript: bundle.applyScript.replace("ESTABLISHED,RELATED\n", "NEW\n") },
      { auditPlanMarkdown: bundle.auditPlanMarkdown + "\r\n" },
      { sysctlConf: bundle.sysctlConf + "net.core.rmem_max = 999999999\n" },
      { sshConfig: bundle.sshConfig + "    ControlMaster auto\n" },
      { sshConfig: bundle.sshConfig.replace("ServerAliveInterval", "MissingInterval") }
    ]) {
      expect(validateGeneratedBundle({ ...bundle, ...changed }, plan).passed).toBe(false);
    }
  });
});
