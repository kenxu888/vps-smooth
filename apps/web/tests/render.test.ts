import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PRESET_SCENARIOS, RULE_CATALOG, VPS_PROFILES, analyzeLinkAndPlan, createSimulatedProbe,
  formatPlanJson, type ClientOs
} from "@vps-smooth/core";
import { generateOptimizationBundle, validateGeneratedBundle } from "@vps-smooth/generator";
import { findingResults } from "../src/audit.js";
import { artifact, highlight } from "../src/config.js";
import { modeText, render } from "../src/render.js";
import { parseBootstrap, readReports } from "../src/reports.js";
import {
  active, chooseRank, comparison, createState, currentPlan, difference, files, loadReports,
  runLocal, selectNode, selectPreset, setProfile, simulate, views
} from "../src/state.js";

const sample = createSimulatedProbe({ host: "node.example.invalid", port: 2222, rttMs: 54, sampleCount: 8 });
const local = { mode: "local", apiBase: "", defaultOs: "windows", preloadedReports: [sample] } as const;
const bootstrap = () => parseBootstrap(JSON.stringify(local))!;
const api = (result: object) => vi.fn().mockResolvedValue(Response.json({ ok: true, ...result }));
afterEach(() => vi.unstubAllGlobals());

describe("workbench rendering", () => {
  it("starts in Chinese, in light offline mode with a demo clearly identified", () => {
    const s = createState();
    expect(s.theme).toBe("light");
    expect(s.locale).toBe("zh");
    const html = render(s);
    for (const text of ["本地离线模式", "链路体检", "SSH 丝滑配置", "服务端优化", "多节点横评",
      "调优对比", "预设模拟", "导入 probe.json", "优选协议栈", "P50 / P95 延迟", "抖动 / 丢包",
      "有效 MTU / BDP", "延迟", "稳定性", "MTU", "OCI 适配", "SSH", "安全", "SSH Banner", "PMTU"]) {
      expect(html.includes(text), text).toBe(true);
    }
    expect(html).not.toContain("开始实测");
    expect(modeText(s)).toBe("100% 浏览器本地离线计算 · 零数据上传");
    expect(html.match(/class="kpi /g)).toHaveLength(4);
    expect(html.match(/class="meter"/g)).toHaveLength(8);
    expect(html).toContain('gradientUnits="userSpaceOnUse"');
    expect(html).toContain('name="mtu" type="number" min="1280" max="1500"');
    expect(html).toContain('data-drop="report"');
  });

  it.each(views)("renders %s in both locales, themes and runtime modes", view => {
    for (const runtime of [undefined, bootstrap()]) {
      const s = createState(runtime);
      s.view = view;
      for (const locale of ["zh", "en"] as const) {
        s.locale = locale;
        for (const theme of ["light", "dark"] as const) {
          s.theme = theme;
          const html = render(s);
          expect(html).toContain(`<main data-view-name="${view}"`);
          expect(html.match(/aria-current="page"/g)).toHaveLength(1);
          expect(html).not.toMatch(/\s(?:style|onclick|oninput|onchange)=|<script|<style|NaN|undefined/);
          if (locale === "en") {
            expect(html).toContain(theme === "light" ? "Dark Sapphire" : "Light Pearlescent");
            expect(html).toContain(runtime ? "Live Probe Ready" : "Offline Mode");
            for (const label of ["Link Audit", "SSH Client", "Server Tuning", "Multi-Node", "Before & After"]) {
              expect(html.includes(label), label).toBe(true);
            }
          }
        }
      }
    }
  });

  it.each(PRESET_SCENARIOS)("loads $id without changing built-in data", preset => {
    const s = createState();
    selectPreset(s, preset.id);
    expect(active(s)).toEqual(preset.reports[0]);
    expect(currentPlan(s).summary).toEqual(analyzeLinkAndPlan(preset.reports[0]!, preset.options).summary);
    expect(render(s)).toContain(`value="${preset.id}" selected`);
    const original = active(s);
    simulate(s, "rtt", 123);
    expect(active(s).ipv4!.p50Ms).toBe(123);
    expect(preset.reports[0]).toBe(original);
    selectPreset(s, preset.id);
    expect(active(s)).toBe(original);
  });

  it("updates timings, dual stack preference, loss, MTU and BDP live", () => {
    const s = createState();
    simulate(s, "rtt", 140);
    simulate(s, "rtt6", 68);
    simulate(s, "jitter", 29);
    simulate(s, "loss", 5.5);
    simulate(s, "mtu", 1280);
    s.bandwidth = 100;
    const p = currentPlan(s);
    expect(p.summary).toMatchObject({
      preferredFamily: 6, effectiveRttMs: 68, jitterMs: 29, lossRate: .055, effectiveMtu: 1280, bdpBytes: 850000
    });
    expect(p.sshClient.serverAliveInterval).toBe(15);
    expect(render(s)).toContain("模拟数据");
    simulate(s, "rtt6", undefined);
    expect(currentPlan(s).summary.preferredFamily).toBe(4);
    simulate(s, "loss", 100);
    expect(currentPlan(s).summary.score).toBe(0);
    expect(render(s)).toContain("暂无有效 RTT 样本");
  });

  it("searches evidence, filters severity and exposes the entire rule catalog", () => {
    const s = createState();
    selectPreset(s, "oci-seoul-amd-pppoe");
    s.query = "PPPoE";
    expect(findingResults(s)).toContain("VS-MTU-001");
    s.query = "";
    s.severity = "warning";
    expect(findingResults(s)).not.toContain("VS-SSH-002");
    s.severity = "catalog";
    expect(findingResults(s).match(/class="finding"/g)).toHaveLength(18);
    for (const rule of RULE_CATALOG) expect(findingResults(s).includes(rule.ruleId)).toBe(true);
  });
});

describe("generated artifacts", () => {
  it.each<ClientOs>(["windows", "macos", "linux"])("generates a %s config and supports editing", os => {
    const s = createState(undefined, "en");
    Object.assign(s, { os, view: "ssh", alias: "west", user: "ubuntu", sshPort: 2200, proxyJump: "bastion.example.invalid" });
    const { content } = artifact(s);
    expect(content).toContain("Host west");
    expect(content).toContain("User ubuntu");
    expect(content).toContain("Port 2200");
    expect(content).toContain("ProxyJump bastion.example.invalid");
    expect(content).toContain("IPQoS cs0");
    expect(content).toContain("AddressFamily inet6");
    expect(content.includes("ControlMaster auto")).toBe(os !== "windows");
    expect(render(s)).toContain("ServerAliveInterval 30");
    expect(currentPlan(s).firewall.sshPort).toBe(22);
    s.draft = "Host edited";
    expect(artifact(s).content).toBe("Host edited");
    s.proxyJump = "invalid jump";
    expect(render(s)).toContain('role="alert"');
    expect(highlight("<example>")).toBe("&lt;example&gt;");
    expect(highlight("echo '22'")).toContain('&#39;<span class="literal">22</span>&#39;');
  });

  it.each(VPS_PROFILES)("selects $id and uses bounded buffers", profile => {
    const s = createState();
    s.view = "server";
    setProfile(s, profile.id);
    const html = render(s);
    expect(html.match(/data-profile=/g)).toHaveLength(6);
    expect(html).toContain(`data-profile="${profile.id}" aria-pressed="true"`);
    expect(currentPlan(s).profile).toBe(profile);
    expect(currentPlan(s).bandwidthMbps).toBe(profile.defaultBandwidthMbps);
    expect(html).toContain("防锁死校验通过 · 零 iptables -F · 保留 SSH 端口 · 一键可回滚");
  });

  it("preserves user bandwidth and measured RAM when changing target profile", () => {
    const s = createState();
    s.customBandwidth = true;
    s.bandwidth = 70;
    loadReports(s, [{ ...sample, remote: { ramMb: 1024 } }], "import");
    simulate(s, "rtt", 100);
    setProfile(s, "generic-8g-plus");
    expect(currentPlan(s).bandwidthMbps).toBe(70);
    expect(currentPlan(s).probe.remote?.ramMb).toBe(1024);
  });

  it("shows exactly the validated output in each server tab and honors both toggles", () => {
    const s = createState();
    selectPreset(s, "oci-seoul-amd-pppoe");
    s.view = "server";
    s.ports = "80, 443";
    s.hardenSsh = true;
    const plan = currentPlan(s);
    const bundle = generateOptimizationBundle(plan, { locale: "zh", hardenSsh: true, applyFirewall: true });
    expect(validateGeneratedBundle(bundle, plan).passed).toBe(true);
    for (const key of Object.keys(files) as (keyof typeof files)[]) {
      s.tab = key;
      expect(artifact(s)).toMatchObject({ name: files[key], content: bundle[key], safety: { passed: true } });
      expect(render(s)).toContain(`data-tab="${key}" aria-pressed="true"`);
    }
    s.tab = "applyScript";
    expect(artifact(s).content).toContain("PasswordAuthentication no");
    expect(artifact(s).content).toContain("ensure_accept -p tcp --dport 443");
    s.ports = "99999";
    expect(render(s)).not.toContain("防锁死校验通过");
    s.applyFirewall = false;
    s.hardenSsh = false;
    expect(artifact(s).content).not.toContain("ensure_accept -p tcp");
    expect(artifact(s).content).not.toContain("PasswordAuthentication no");
  });
});

describe("reports and comparisons", () => {
  it("accepts CLI files, arrays, plans and envelopes while dropping unrelated fields", () => {
    expect(readReports({ reports: [sample, sample] })).toHaveLength(2);
    expect(readReports({ report: sample })).toEqual([sample]);
    expect(readReports(JSON.parse(formatPlanJson(analyzeLinkAndPlan(sample))))).toEqual([sample]);
    expect(readReports({ ...sample, extra: "unused" })[0]).not.toHaveProperty("extra");
    for (const bad of [null, [], {}, { ...sample, port: 0 }, { ...sample, remote: { ramMb: "1" } },
      { ...sample, ipv4: { ...sample.ipv4, lossRate: 2 } }]) expect(() => readReports(bad)).toThrow();
    const s = createState();
    loadReports(s, readReports({ ...sample, sshBanner: { reachable: true, banner: "<b>text</b>" } }), "import");
    expect(render(s)).toContain("&lt;b&gt;text&lt;/b&gt;");
  });

  it("uses the regional fallback and selects a ranked node by report identity", () => {
    const s = createState();
    s.view = "compare";
    expect(comparison(s).rankings).toHaveLength(3);
    expect(render(s)).toContain("Rank #1");
    chooseRank(s, 1);
    expect(s.view).toBe("probe");
    expect(active(s).host).toBe("seoul-arm.example.invalid");
    const second = createSimulatedProbe({ rttMs: 19, label: "near" });
    loadReports(s, [sample, second], "import");
    chooseRank(s, 1);
    expect(active(s)).toBe(second);
    selectNode(s, 0);
    expect(active(s)).toBe(sample);
  });

  it("compares the base and head independently, including regressions", () => {
    const s = createState(undefined, "en");
    s.view = "diff";
    expect(difference(s)).toMatchObject({ scoreDelta: 80, rttDeltaMs: -148, jitterDeltaMs: -35, lossDelta: -.08 });
    expect(difference(s).resolvedFindings.length).toBeGreaterThan(0);
    const html = render(s);
    for (const item of ["Resolved findings", "Remaining findings", "+80", 'data-drop="before"', 'data-drop="after"']) {
      expect(html.includes(item), item).toBe(true);
    }
    s.before = readReports(sample)[0]!;
    s.after = readReports(createSimulatedProbe({ rttMs: 240 }))[0]!;
    expect(difference(s).rttDeltaMs).toBe(186);
    expect(render(s)).toContain("+186 ms");
  });
});

describe("CLI bootstrap and POST contracts", () => {
  it("rejects invalid bootstraps and prevents offline requests", async () => {
    for (const text of [null, "", "{", "{}", '{"mode":"offline"}',
      '{"mode":"local","apiBase":"//example.invalid"}']) expect(parseBootstrap(text)).toBeUndefined();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(runLocal(createState(), "probe")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads OS, preloaded reports, language and the local status", () => {
    const s = createState(bootstrap());
    expect(s.os).toBe("windows");
    expect(s.host).toBe(sample.host);
    expect(modeText(s)).toBe("本地实测引擎已连接");
    expect(render(s)).toContain("本地实测已连接");
    expect(render(s)).toContain("开始实测");
    expect(render(s)).not.toContain("链路模拟器");
    const plain = createState(parseBootstrap(JSON.stringify({ ...local, preloadedReports: [] })));
    expect([plain.port, plain.count]).toEqual([22, 8]);
  });

  it("posts a dual-stack probe and merges a read-only snapshot for the same host", async () => {
    const s = createState(bootstrap());
    const fetch = api({ report: { ...sample, remote: { kernel: "6.1" } } });
    vi.stubGlobal("fetch", fetch);
    s.includePmtu = true;
    await runLocal(s, "probe");
    const [path, options] = fetch.mock.calls[0]!;
    expect(path).toBe("/api/probe");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toEqual({ host: sample.host, port: 2222, family: "both", count: 8, includePmtu: true });
    expect(s.source).toBe("live");
    s.inspectTarget = "ubuntu@other.example.invalid";
    await expect(runLocal(s, "inspect")).rejects.toThrow();
    s.inspectTarget = "ubuntu@" + sample.host;
    fetch.mockResolvedValueOnce(Response.json({ ok: true, snapshot: { arch: "aarch64", ramMb: 12288, isOci: true } }));
    await runLocal(s, "inspect");
    expect(fetch.mock.calls[1]![0]).toBe("/api/inspect");
    expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({ user: "ubuntu", host: sample.host, port: 2222 });
    expect(active(s).remote).toMatchObject({ kernel: "6.1", ramMb: 12288 });
    expect(currentPlan(s).profile.id).toBe("oci-arm-a1-small");
  });

  it("posts one spec per line and handles failures without losing measurements", async () => {
    const s = createState(bootstrap());
    s.view = "compare";
    expect(render(s)).toContain("并发实测");
    s.targets = " a=198.51.100.10:22\r\n\nb=198.51.100.20:22 ";
    const fetch = api({ reports: [sample, createSimulatedProbe({ rttMs: 10 })] });
    vi.stubGlobal("fetch", fetch);
    await runLocal(s, "probe-many");
    expect(fetch.mock.calls[0]![0]).toBe("/api/probe-many");
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ targets: ["a=198.51.100.10:22", "b=198.51.100.20:22"], count: 8 });
    expect(comparison(s).best?.summary.effectiveRttMs).toBe(10);
    fetch.mockResolvedValueOnce(Response.json({ ok: false }, { status: 400 }));
    await expect(runLocal(s, "probe-many")).rejects.toThrow();
    expect(s.busy).toBeUndefined();
    expect(s.reports).toHaveLength(2);
  });
});
