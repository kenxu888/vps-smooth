import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  analyzeDualSyncPlan, analyzeRouterAndPlan, auditRouterScriptText, createSimulatedProbe,
  ROUTER_PROFILES, type RouterProfile
} from "@vps-smooth/core";
import {
  generateDualAuditPlanMarkdown, generateDualOptimizationBundle, generateRouterApplyScript,
  generateRouterBundle, generateRouterRollbackScript, generateRouterSysctlConf, validateRouterBundle
} from "../src/index.js";

const locales = ["zh", "en"] as const;
const profiles = ROUTER_PROFILES.flatMap(profile => locales.map(locale => ({ profile, locale })));
const modes = (["vps-only", "router-only", "dual-sync"] as const).flatMap(mode => locales.map(locale => ({ mode, locale })));
const clean = { passed: true, errors: [], warnings: [] };

function planFor(profile: RouterProfile) {
  return analyzeRouterAndPlan({
    osFamily: profile.osFamily, cpuCores: 4, ramMb: profile.defaultRamMb,
    availableQdiscs: ["fq_codel", "cake"], availableCongestion: ["cubic", "bbr"]
  }, { profileId: profile.id });
}

const shell = [
  { name: "sh", args: [] },
  { name: "bash", args: ["--noprofile", "--norc", "--posix"] }
].find(({ name, args }) => spawnSync(name, [...args, "-c", "exit 0"], { timeout: 5000 }).status === 0);

describe("router scripts", () => {
  it.each(profiles)("$profile.id / $locale", ({ profile, locale }) => {
    const plan = planFor(profile);
    const bundle = generateRouterBundle(plan, { locale });
    const { routerApplyScript: apply, routerRollbackScript: rollback, routerSysctlConf: conf } = bundle;
    expect(bundle.safety).toEqual(clean);
    expect(validateRouterBundle(bundle, plan)).toEqual(clean);
    expect(conf).toBe(generateRouterSysctlConf(plan, { locale }));
    expect(apply).toBe(generateRouterApplyScript(plan, { locale }));
    expect(rollback).toBe(generateRouterRollbackScript(plan, { locale }));
    expect(conf).toContain(profile.id);
    expect(conf).toContain(profile.role);
    expect(conf).toContain("RAM " + profile.defaultRamMb + " MiB");
    expect(conf).not.toContain("\r");
    expect(conf.endsWith("\n")).toBe(true);
    for (const { key, value } of plan.sysctl) expect(conf).toContain("\n" + key + " = " + value + "\n");
    for (const boundary of locale === "zh" ? plan.safeBoundariesZh : plan.safeBoundaries) {
      expect(conf).toContain("# " + boundary);
    }
    expect(apply).toContain(conf);
    expect(apply).toContain(locale === "zh" ? "已应用路由器设置" : "Router settings applied");
    expect(rollback).toContain(locale === "zh" ? "已恢复路由器备份" : "Router backup restored");
    for (const script of [apply, rollback]) {
      expect(script.startsWith("#!/bin/sh\nset -eu\numask 077\n")).toBe(true);
      expect(script.endsWith("\n")).toBe(true);
      expect(script).not.toMatch(/\r|\[\[|\]\]|\b(?:bash|pipefail|function|local|source)\b|<<<|[<>]\(|\w+=\(/);
      expect(script).not.toMatch(/ip6?tables|--flush|nft\s+flush|network\.lan|\bpasswd\b|\/etc\/config\/(?:dropbear|proxy)|\brestart\b/);
      expect(script).toContain('[ "$(id -u)" -eq 0 ]');
      expect(script).toContain("/etc/vps-smooth-backup");
      expect(script).toContain("/etc/sysctl.d/99-vps-smooth-router.conf");
      expect(script).toContain('sysctl -p "$SYSCTL"');
      expect(script).toContain("sysctl --system");
      expect(auditRouterScriptText(script)).toEqual([]);
    }
    const reload = "[ -x /etc/init.d/firewall ] && /etc/init.d/firewall reload || true";
    expect(rollback).toContain(reload);
    expect(apply.includes(reload)).toBe(profile.osFamily === "openwrt");
    expect(apply).toContain("/proc/sys/net/ipv4/tcp_available_congestion_control");
    expect(apply).toContain("/proc/sys/net/netfilter/nf_conntrack_max");
    expect(apply).toContain('ln -sfn "$BACKUP_DIR" "$BACKUP_ROOT/latest"');
    expect(apply).toContain('echo "VPS_SMOOTH_BACKUP_DIR=$BACKUP_DIR"');
    expect(rollback).toContain("\${1:-$BACKUP_ROOT/latest}");
    expect(rollback).toContain('rm -f "$SYSCTL"');
    expect(apply.match(/^\s*uci set .*$/gm)?.map(line => line.trim()) ?? []).toEqual(
      plan.uciChanges.map(change => `uci set ${change.section}.${change.option}='${change.value}'`)
    );
    expect(apply).not.toMatch(/^\s*uci commit\s*$/m);
  });

  it.skipIf(!shell).each(profiles)("parses $profile.id / $locale in POSIX sh", ({ profile, locale }) => {
    const { routerApplyScript, routerRollbackScript } = generateRouterBundle(planFor(profile), { locale });
    for (const input of [routerApplyScript, routerRollbackScript]) {
      const result = spawnSync(shell!.name, [...shell!.args, "-n"], { input, encoding: "utf8", timeout: 5000 });
      expect(result.status, result.stderr).toBe(0);
    }
  });

  it("honors omitted settings on a single-core router with a large live table", () => {
    const plan = analyzeRouterAndPlan({ osFamily: "openwrt", cpuCores: 1, conntrackMax: 262144, availableQdiscs: [] });
    const bundle = generateRouterBundle(plan);
    expect(bundle.safety).toEqual(clean);
    expect(bundle.routerSysctlConf).not.toMatch(/nf_conntrack_max|default_qdisc|tcp_congestion_control/);
    expect(bundle.routerApplyScript).not.toMatch(/packet_steering|uci commit network/);
  });

  it("refuses unplanned UCI operations and malformed or unknown kernel settings before rendering", () => {
    const plan = analyzeRouterAndPlan({ osFamily: "openwrt" });
    for (const change of [
      { section: "network.lan", option: "ipaddr" }, { section: "dropbear" }, { option: "other" }, { value: "1\nexit" }
    ]) {
      const uciChanges = [{ ...plan.uciChanges[0]!, ...change }];
      expect(() => generateRouterApplyScript({ ...plan, uciChanges })).toThrow(/UCI/);
    }
    for (const change of [{ key: "net.ipv4.ip_forward" }, { value: "1\nROUTER_SYSCTL\nexit" }]) {
      const sysctl = [{ ...plan.sysctl[0]!, ...change }];
      expect(() => generateRouterBundle({ ...plan, sysctl })).toThrow(/sysctl/);
    }
  });

  it.each([
    "iptables -F", "ip6tables --flush", "iptables -t filter --flush", "nft flush ruleset",
    "uci set network.lan.ipaddr=0", "uci delete network.lan", "uci set network.lan.gateway=0",
    "uci set dropbear.main.enable=0", "passwd", "/etc/init.d/network restart", "[[ -f file ]]"
  ])("rejects an appended command in either script (%s)", command => {
    const plan = analyzeRouterAndPlan({});
    const bundle = generateRouterBundle(plan);
    for (const name of ["routerApplyScript", "routerRollbackScript"] as const) {
      const result = validateRouterBundle({ ...bundle, [name]: bundle[name] + command + "\n" }, plan);
      expect(result.passed).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  it("checks line endings, backup paths, sh preambles and consistency with the plan", () => {
    const plan = analyzeRouterAndPlan({});
    const bundle = generateRouterBundle(plan);
    for (const name of ["routerSysctlConf", "routerApplyScript", "routerRollbackScript"] as const) {
      expect(validateRouterBundle({ ...bundle, [name]: bundle[name] + "\r\n" }, plan).passed).toBe(false);
    }
    for (const name of ["routerApplyScript", "routerRollbackScript"] as const) {
      for (const term of ["/etc/vps-smooth-backup", "#!/bin/sh", "set -eu"]) {
        expect(validateRouterBundle({ ...bundle, [name]: bundle[name].replace(term, "") }, plan).passed).toBe(false);
      }
    }
    expect(validateRouterBundle(bundle, analyzeRouterAndPlan({ osFamily: "openwrt" })).passed).toBe(false);
  });
});

describe("coordinated audit plans", () => {
  it.each(modes)("$mode / $locale", ({ mode, locale }) => {
    const dual = analyzeDualSyncPlan({
      mode, probe: createSimulatedProbe(), routerSnapshot: { osFamily: "openwrt", cpuCores: 4, wanMtu: 1360 }
    });
    const result = generateDualOptimizationBundle(dual, { locale, includeComments: false });
    expect(result.mode).toBe(mode);
    expect(result.safety).toEqual(clean);
    const guide = result.dualAuditPlanMarkdown;
    expect(guide).toBe(generateDualAuditPlanMarkdown(dual, { locale }));
    expect(guide).toContain(mode);
    expect(guide).toContain(locale === "zh" ? "安全边界" : "Safety boundaries");
    expect(guide).toContain("| MTU/MSS |");
    expect(guide).toContain("| BBR + AQM |");
    expect(guide).not.toContain("undefined");
    expect(guide).not.toContain("\r");
    expect(guide.endsWith("\n")).toBe(true);
    if (mode !== "router-only") {
      expect(result.vps?.safety).toEqual(clean);
      expect(result.vps?.sshConfig.startsWith("Host ")).toBe(true);
      expect(guide).toContain("sudo ./apply.sh");
      expect(guide).toContain("sudo ./rollback.sh");
    } else {
      expect(result).not.toHaveProperty("vps");
      expect(guide).not.toMatch(/sudo \.\//);
    }
    if (mode !== "vps-only") {
      expect(result.router?.safety).toEqual(clean);
      expect(guide).toContain("router-apply.sh");
      expect(guide).toContain("router-rollback.sh");
      for (const boundary of locale === "zh" ? dual.router!.safeBoundariesZh : dual.router!.safeBoundaries) {
        expect(guide).toContain(boundary);
      }
    } else {
      expect(result).not.toHaveProperty("router");
      expect(guide).not.toContain("router-apply.sh");
    }
    if (mode === "dual-sync") {
      const a = dual.alignment!;
      for (const term of ["1360", "tcp_mtu_probing=2", a.qdiscPair, a.congestionPair, "ServerAliveInterval",
        "tcp_keepalive_time", "conntrack", a.sshServerAliveSec, a.vpsKeepaliveSec, a.routerConntrackTimeoutSec]) {
        expect(guide).toContain(String(term));
      }
      expect(guide.indexOf("router-rollback.sh")).toBeLessThan(guide.indexOf("sudo ./rollback.sh"));
    }
  });

  it("flags stale alignment values even when standalone audits pass", () => {
    const dual = analyzeDualSyncPlan({ mode: "dual-sync", probe: createSimulatedProbe(), routerSnapshot: {} });
    dual.alignment!.vpsMtuProbing = dual.alignment!.vpsMtuProbing === 1 ? 2 : 1;
    dual.alignment!.routerConntrackTimeoutSec = 30;
    const { vps, router, safety } = generateDualOptimizationBundle(dual);
    expect(vps?.safety).toEqual(clean);
    expect(router?.safety).toEqual(clean);
    expect(safety.passed).toBe(false);
    expect(safety.errors.join(" ")).toMatch(/MTU.*conntrack/);
  });

  it("propagates component failures and rejects incomplete dual plans", () => {
    const dual = analyzeDualSyncPlan({ mode: "dual-sync", probe: createSimulatedProbe(), routerSnapshot: {} });
    dual.vps!.sysctl.find(p => p.key === "net.core.rmem_max")!.value = "999999999";
    const bundle = generateDualOptimizationBundle(dual);
    expect(bundle.safety.passed).toBe(false);
    expect(bundle.safety.errors.join(" ")).toContain("vps VS-OCI-001");
    expect(() => generateDualOptimizationBundle({ ...dual, router: undefined })).toThrow(/Incomplete/);
  });
});
