import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PRESET_SCENARIOS, RULE_CATALOG, VPS_PROFILES, analyzeLinkAndPlan, createSimulatedProbe,
  formatPlanJson, ROUTER_PROFILES, ROUTER_PRESETS, type ClientOs, type TuningMode
} from "@vps-smooth/core";
import { generateOptimizationBundle, validateGeneratedBundle } from "@vps-smooth/generator";
import { findingResults } from "../src/audit.js";
import { artifact, highlight } from "../src/config.js";
import { modeText, render } from "../src/render.js";
import { fileTabs, simulateTuning, tuningPlan } from "../src/plans.js";
import { connectDevice, pickKeyFile, resetHostKeyAndConnect, runTuning } from "../src/tuning.js";
import { escape } from "../src/ui.js";
import { parseBootstrap, readReports, routerSnapshot, snapshot } from "../src/reports.js";
import {
  ApiError, active, chooseRank, comparison, createState, currentPlan, difference, files, loadReports, post,
  resetConnection, runLocal, selectNode, selectPreset, setProfile, simulate, stripSurroundingQuotes, views
} from "../src/state.js";

const sample = createSimulatedProbe({ host: "node.example.invalid", port: 2222, rttMs: 54, sampleCount: 8 });
const local = { mode: "local", apiBase: "", defaultOs: "windows", preloadedReports: [sample] } as const;
const bootstrap = () => parseBootstrap(JSON.stringify(local))!;
const api = (result: object) => vi.fn().mockResolvedValue(Response.json({ ok: true, ...result }));
beforeEach(() => vi.stubGlobal("navigator", { language: "zh-CN" }));
afterEach(() => vi.unstubAllGlobals());

describe("workbench rendering", () => {
  it("starts in Chinese on zh-CN, in light offline mode with a demo clearly identified", () => {
    const s = createState();
    expect(s.theme).toBe("light");
    expect(s.locale).toBe("zh");
    const html = render(s);
    for (const text of ["v1.0.3", "本地离线模式", "链路体检", "SSH 丝滑配置", "双端优调", "多节点横评",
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
            for (const label of ["Link Audit", "SSH Client", "Server & Router", "Multi-Node", "Before & After"]) {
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
    expect(findingResults(s).match(/class="finding"/g)).toHaveLength(RULE_CATALOG.length);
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
  it("recognizes SSH codes in HTTP and application failures and handles missing or malformed JSON", async () => {
    const s = createState(bootstrap());
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: "Refused", errorCode: "connection-refused" }, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ ok: false, error: {}, errorCode: "timeout" }))
      .mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    await expect(post(s, "inspect", {})).rejects.toMatchObject({
      name: "ApiError", message: "Refused", errorCode: "connection-refused"
    });
    await expect(post(s, "inspect", {})).rejects.toMatchObject({
      name: "ApiError", message: "Operation failed", errorCode: "timeout"
    });
    await expect(post(s, "inspect", {})).rejects.toThrow("Request failed");
    await expect(post(s, "inspect", {})).rejects.toThrow("Operation failed");
  });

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
    expect(render(s)).toContain("一键实测");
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

const modes: TuningMode[] = ["vps-only", "router-only", "dual-sync"];
function connected(mode: TuningMode) {
  const s = createState(bootstrap());
  s.mode = mode;
  s.router.host = "gateway.example.invalid";
  return s;
}

describe("device login and telemetry", () => {
  const common = {
    hostname: "edge-1", kernel: "6.8.0", cpuModel: "Ampere Altra", cpuCores: 4,
    loadAvg: "0.12 0.08 0.05", uptimeSec: 93780, ramMb: 24576, ramUsedMb: 1434,
    swapMb: 2048, swapUsedMb: 0, diskUsedPct: 25, netIface: "ens3", nicDriver: "virtio_net",
    linkSpeedMbps: 1000, linkDuplex: "full", linkState: "up", gatewayIp: "192.0.2.1",
    congestionControl: "bbr", defaultQdisc: "fq"
  };
  const vps = {
    ...common, distro: "Ubuntu 24.04", arch: "aarch64", isOci: true, sshDaemon: "openssh",
    diskTotalGb: 80, diskUsedGb: 20, diskAvailGb: 58, netMtu: 9000, ipv4Addr: "192.0.2.4",
    ipv6Addr: "2001:db8::4", firewallBackend: "ufw"
  };
  const router = {
    ...common, osFamily: "openwrt", distro: "OpenWrt 24.10", arch: "x86_64", sshDaemon: "dropbear",
    diskTotalMb: 512, diskUsedMb: 128, diskAvailMb: 384, overlayAvailMb: 310, linkSpeedMbps: 2500,
    netIface: "br-lan", wanMtu: 1492, lanIp: "192.168.1.1", wanIp: "198.51.100.5",
    firewallBackend: "fw4-nftables", conntrackCount: 203, conntrackMax: 65536,
    rpFilter: 0, mtuFixEnabled: true, conntrackTcpEstablished: 7440, flowOffloading: 0
  };

  it("whitelists both types of snapshot and rejects malformed values", () => {
    expect(snapshot({ ...vps, lanIp: "ignored", extra: true })).toEqual(vps);
    expect(routerSnapshot({ ...router, ipv6Addr: "ignored", extra: true })).toEqual(router);
    for (const parse of [snapshot, routerSnapshot]) {
      for (const bad of [{ cpuModel: 42 }, { uptimeSec: -1 }, { ramUsedMb: NaN }, { linkSpeedMbps: Infinity },
        { linkState: "ready" }, { linkDuplex: "auto" }, { sshDaemon: "other" }, { firewallBackend: "other" }]) {
        expect(() => parse(bad)).toThrow();
      }
    }
    expect(() => snapshot({ firewallBackend: "fw4-nftables" })).toThrow();
    expect(() => routerSnapshot({ firewallBackend: "ufw" })).toThrow();
    expect(() => routerSnapshot({ overlayAvailMb: "128" })).toThrow();
    expect(() => snapshot({ netMtu: "1500" })).toThrow();
  });

  it.each<ClientOs>(["windows", "macos", "linux"])("shows local key guidance only in key mode on %s", os => {
    const s = connected("dual-sync");
    s.os = os;
    const initial = render(s);
    expect(initial.match(/未连接/g)).toHaveLength(2);
    expect(initial.match(/连接登录/g)).toHaveLength(2);
    for (const device of ["vps", "router"]) expect(initial).toContain(`data-action="connect-${device}"`);
    expect(initial).not.toMatch(/pick-key-|keyHint|deviceSpecs/);
    s.authMode = s.router.authMode = "key";
    const zh = render(s);
    expect(zh.match(/data-action="pick-key-(?:vps|router)"/g)).toHaveLength(2);
    expect(zh).toContain("浏览…");
    expect(zh).toContain("绝不上传内容");
    expect(zh).toContain("自动去除引号");
    expect(zh).toContain(os === "windows" ? "例如 C:\\Users\\你的名字\\Downloads\\oci.key" : "例如 ~/.ssh/oci.key");
    s.locale = "en";
    const en = render(s);
    expect(en).toContain(os === "windows" ? "e.g. C:\\Users\\you\\Downloads\\oci.key" : "e.g. ~/.ssh/oci.key");
    expect(en).toContain("Browse…");
    expect(en).toContain("Quoted Windows paths are cleaned automatically.");
  });

  it("cleans only matching outer path quotes and preserves the current login on cancellation", async () => {
    const path = "C:\\Local Files\\oci.key";
    for (const quote of ["'", '"']) expect(stripSurroundingQuotes(" " + quote + path + quote + " ")).toBe(path);
    expect(stripSurroundingQuotes(" 'mixed\" ")).toBe("'mixed\"");
    expect(stripSurroundingQuotes("   ")).toBe("");
    const s = connected("dual-sync");
    s.router.authMode = "key";
    s.router.keyPath = path;
    s.connStatus.router = { state: "connected" };
    const fetch = api({ canceled: true, path: "ignored" });
    vi.stubGlobal("fetch", fetch);
    expect(await pickKeyFile(s, "router")).toEqual({ picked: false });
    expect(s.router.keyPath).toBe(path);
    expect(s.connStatus.router.state).toBe("connected");
    const picked = "'~/.ssh/router.pem'";
    fetch.mockResolvedValueOnce(Response.json({ ok: true, path: picked }));
    expect(await pickKeyFile(s, "router")).toEqual({ picked: true, path: picked });
    expect(s.router.keyPath).toBe("~/.ssh/router.pem");
    expect(s.connStatus.router.state).toBe("idle");
    expect(s.keyPath).toBe("");
  });

  it("replaces a preset with a real SSH-only report, then retains its snapshot through a TCP probe", async () => {
    const s = createState({ ...bootstrap(), preloadedReports: [] });
    const original = active(s);
    s.host = sample.host;
    s.port = sample.port;
    s.authMode = "key";
    s.keyPath = ' "C:\\Local Files\\oci.key" ';
    const fetch = api({ snapshot: vps });
    vi.stubGlobal("fetch", fetch);
    const pending = connectDevice(s, "vps", {});
    expect(s.connStatus.vps.state).toBe("connecting");
    expect(render(s)).toContain("连接中…");
    await pending;
    expect(fetch.mock.calls[0]![0]).toBe("/api/inspect");
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({
      host: sample.host, port: sample.port, user: s.user, authMode: "key", keyPath: "C:\\Local Files\\oci.key"
    });
    expect(s.connStatus.vps).toEqual({ state: "connected", target: sample.host + ":" + sample.port });
    expect(s.source).toBe("live");
    expect(active(s)).toMatchObject({ host: sample.host, port: sample.port, preferredFamily: "none", remote: vps });
    expect(active(s).ipv4).toBeUndefined();
    expect(original.remote).not.toEqual(vps);
    expect(s.profile).toBe("oci-arm-a1-max");
    const html = render(s);
    expect(html).toContain("链路待实测");
    expect(html).not.toContain("链路健康度");
    for (const text of ["设备硬件与网络参数", "重新连接", "Ubuntu 24.04", "aarch64", "6.8.0", "edge-1",
      "1 天 2 小时 3 分钟", "OpenSSH", "4 核", "Ampere Altra", "0.12, 0.08, 0.05", "1.4 / 24.0 GiB",
      "0.0 / 2.0 GiB", "20.0 / 80.0 GiB · 25%", "58.0 GiB", "ens3", "1 Gbps (1000 Mbps) · 全双工",
      "UP", "9000", "192.0.2.4", "2001:db8::4", "192.0.2.1", "virtio_net", "bbr", "fq", "ufw"]) {
      expect(html).toContain(text);
    }
    expect(html.match(/<progress value="[\d.]+" max="100"/g)).toHaveLength(3);
    expect(html).not.toMatch(/\sstyle\s*=|<script|<style\b/i);
    fetch.mockResolvedValueOnce(Response.json({ ok: true, report: sample }));
    await runTuning(s, "measure", {});
    expect(active(s).ipv4).toEqual(sample.ipv4);
    expect(render(s)).toContain("链路健康度");
    expect(active(s).remote).toBe(s.vpsRemote);
    expect(s.vpsRemote).toEqual(vps);
    selectPreset(s, PRESET_SCENARIOS[0]!.id);
    expect(s.connStatus.vps.state).toBe("idle");
    expect(s.vpsRemote).toBeUndefined();
  });

  it("preserves unrelated measurements, escapes text and tolerates sparse cloud snapshots", async () => {
    const s = connected("vps-only");
    const report = active(s);
    s.port++;
    vi.stubGlobal("fetch", api({ snapshot: { hostname: "<strong>server</strong>", ramMb: 512, swapMb: 0 } }));
    await connectDevice(s, "vps", {});
    expect(active(s)).toBe(report);
    const html = render(s);
    expect(html).toContain("虚拟网卡（云平台动态分配）");
    expect(html).toContain("&lt;strong&gt;server&lt;/strong&gt;");
    expect(html).not.toMatch(/<strong>server|NaN|Infinity|<progress/);
  });

  it("keeps both devices independent, infers the router profile and shows OpenWrt networking", async () => {
    const s = connected("dual-sync");
    const before = active(s);
    const fetch = api({ snapshot: vps });
    vi.stubGlobal("fetch", fetch);
    await connectDevice(s, "vps", {});
    expect(active(s).ipv4).toBe(before.ipv4);
    expect(active(s).remote).toBe(s.vpsRemote);
    fetch.mockResolvedValueOnce(Response.json({ ok: true, snapshot: router }));
    await connectDevice(s, "router", {});
    expect(s.routerProfile).toBe("openwrt-x86-main");
    expect(s.connStatus.router).toEqual({ state: "connected", target: s.router.host + ":22" });
    expect(s.connStatus.vps.state).toBe("connected");
    const html = render(s);
    expect(html.match(/class="specTile"/g)).toHaveLength(12);
    for (const text of ["OpenWrt 24.10", "Dropbear", "/overlay 可用", "310 MiB", "128 / 512 MiB",
      "br-lan", "2.5 Gbps (2500 Mbps) · 全双工", "1492", "192.168.1.1", "198.51.100.5", "fw4-nftables",
      "203 / 65536", "rp_filter", "mtu_fix", "7440 s", "流量分载", "关闭"]) expect(html).toContain(text);
    s.locale = "en";
    expect(render(s)).toContain("Flow Offloading");
    expect(render(s)).toContain("2.5 Gbps (2500 Mbps) · Full duplex");

    const vmRouter = { ...router, linkSpeedMbps: undefined, linkDuplex: undefined, nicDriver: "virtio_net" };
    const sVm = connected("router-only");
    sVm.snapshot = vmRouter;
    sVm.connStatus.router = { state: "connected", target: sVm.router.host + ":22" };
    expect(render(sVm)).toContain("虚拟网卡（宿主机动态分配）");
    sVm.locale = "en";
    expect(render(sVm)).toContain("Virtual NIC (host-managed speed)");
    sVm.snapshot = { ...vmRouter, nicDriver: "r8169" };
    expect(render(sVm)).not.toContain("Virtual NIC");
  });

  it.each([
    ["host-key-changed", "远端主机 SSH 指纹已变更（路由器重刷固件或 VPS 重装系统后常见），本机 known_hosts 拒绝连接。",
      "Remote SSH host key has changed (common after flashing OpenWrt or rebuilding a VPS)."],
    ["auth-failed", "SSH 身份验证被拒绝：请检查用户名、密码或私钥是否匹配（OpenWrt 请确认已允许密码登录）。",
      "SSH authentication failed. Check username, password, or private key."],
    ["connection-refused", "目标端口拒绝连接：请检查端口号以及设备上的 SSH / Dropbear 服务是否已开启。",
      "Connection refused. Verify the port and ensure sshd or Dropbear is running."],
    ["timeout", "连接超时：目标 IP 不可达或防火墙拦截了该端口。",
      "Connection timed out. Target may be unreachable or blocked by a firewall."],
    ["host-unreachable", "无法解析或到达目标地址：请检查 IP / 主机名与本机网络连接。",
      "Host unreachable or DNS lookup failed. Check the address and network."],
    ["key-permissions", "本机私钥文件权限过宽，OpenSSH 拒绝加载（Windows 可用 icacls 收紧为仅当前用户可读）。",
      "Private key permissions are too open for OpenSSH."],
    ["legacy-algorithm", "远端 SSH 仅支持旧版密钥或交换算法（老版本 OpenWrt / Dropbear 常见），与本机 OpenSSH 协商失败。",
      "Remote SSH only offers legacy key/KEX algorithms incompatible with local OpenSSH."],
    ["ssh-not-found", "本机未找到 ssh 客户端，请先启用系统 OpenSSH 客户端。",
      "Local ssh client not found. Enable OpenSSH Client on this computer."],
    ["unknown", "请检查 IP、端口、用户名以及本机免密/私钥/密码是否正确。",
      "Check IP, port, username and authentication settings."]
  ])("localizes %s from the code alone and only offers a reset for a changed host key", async (errorCode, zh, en) => {
    const s = connected("dual-sync");
    const detail = crypto.randomUUID();
    vi.stubGlobal("fetch", api({ ok: false, error: detail, errorCode }));
    await connectDevice(s, "router", {});
    expect(s.connStatus.router).toEqual({ state: "error", errorCode });
    expect(JSON.stringify(s).includes(detail)).toBe(false);
    for (const locale of ["zh", "en"] as const) {
      s.locale = locale;
      const html = render(s);
      expect(html.includes(detail)).toBe(false);
      const banner = html.match(/<div class="connError error" role="alert">([\s\S]*?)<\/div>/)?.[1];
      expect(banner).toContain(`<span>${locale === "zh" ? zh : en}</span>`);
      if (errorCode === "host-key-changed") {
        expect(banner).toContain('data-action="reset-host-key-router"');
        expect(banner).toContain(locale === "zh" ? "清除旧指纹并重连" : "Reset host key & retry");
        expect(html).not.toContain('data-action="reset-host-key-vps"');
      } else expect(html).not.toContain("reset-host-key-");
    }
  });

  it("falls back safely for unsupported or non-string error codes", async () => {
    const s = connected("vps-only");
    for (const errorCode of ["constructor", ["host-key-changed"]]) {
      vi.stubGlobal("fetch", api({ ok: false, errorCode }));
      await connectDevice(s, "vps", {});
      expect(s.connStatus.vps).toEqual({ state: "error", errorCode: "unknown" });
      expect(render(s)).not.toContain("reset-host-key-");
    }
  });

  it.each(["key", "password"] as const)("handles missing %s input without sending a request", async mode => {
    const s = connected("vps-only");
    s.authMode = mode;
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await connectDevice(s, "vps", {});
    expect(s.connStatus.vps).toEqual({ state: "error", errorCode: "unknown" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("skips the retry when the target changes during a reset", async () => {
    const s = connected("vps-only");
    s.connStatus.vps = { state: "error", errorCode: "host-key-changed" };
    const fetch = api({});
    vi.stubGlobal("fetch", fetch);
    const reset = resetHostKeyAndConnect(s, "vps", {});
    s.host = "replacement.example.invalid";
    resetConnection(s, "vps");
    await reset;
    expect(fetch).toHaveBeenCalledOnce();
    expect(s.connStatus.vps.state).toBe("idle");
  });

  it("validates the reset target and keeps the diagnosis when clearing the key fails", async () => {
    const s = connected("dual-sync");
    s.connStatus.router = { state: "error", errorCode: "host-key-changed" };
    const fetch = api({ ok: false, errorCode: "unknown" });
    vi.stubGlobal("fetch", fetch);
    s.router.port = 0;
    await expect(resetHostKeyAndConnect(s, "router", {})).rejects.toThrow();
    s.router.port = 2222;
    s.router.host = " ";
    await expect(resetHostKeyAndConnect(s, "router", {})).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    s.router.host = "gateway.example.invalid";
    const reset = runTuning(s, "reset-host-key-router", {});
    expect(s.busy).toBe("reset-host-key-router");
    await expect(reset).rejects.toBeInstanceOf(ApiError);
    expect(fetch).toHaveBeenCalledOnce();
    expect(s.busy).toBeUndefined();
    expect(s.connStatus.router).toEqual({ state: "error", errorCode: "host-key-changed" });
  });

  it("drops a pending response when its connection was reset and never stores raw failures", async () => {
    const s = connected("dual-sync");
    const fetch = api({ snapshot: vps });
    vi.stubGlobal("fetch", fetch);
    const pending = connectDevice(s, "vps", {});
    resetConnection(s, "vps");
    await pending;
    expect(s.vpsRemote).toBeUndefined();
    expect(s.connStatus.vps.state).toBe("idle");
    const ephemeral = crypto.randomUUID();
    s.router.authMode = "password";
    fetch.mockRejectedValueOnce(Error(ephemeral));
    await connectDevice(s, "router", { router: ephemeral });
    expect(s.connStatus.router).toEqual({ state: "error", errorCode: "unknown" });
    expect(render(s)).toContain("请检查 IP");
    expect((JSON.stringify(s) + render(s)).includes(ephemeral)).toBe(false);
  });
});

describe("mode-aware workbench", () => {
  it.each(["zh", "en"] as const)("labels both local agent buttons and explains key reuse in %s", locale => {
    const s = connected("dual-sync");
    s.locale = locale;
    const buttons = render(s).match(/<button[^>]*data-auth="agent"[^>]*>[^<]*<\/button>/g)!;
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button).toContain(locale === "zh" ? ">本机免密</button>" : ">SSH Agent</button>");
      expect(button).toMatch(/title="[^"]*ssh-agent[^"]*~\/\.ssh[^"]*"/);
      expect(button).toContain(locale === "zh" ? "无需输入密码" : "without entering a password");
    }
  });

  it.each([
    [["en-GB", "zh-Hant"], "en-US", "zh"],
    [["en-US"], "ZH-cn", "zh"],
    [[], "en-US", "en"],
    [["ja-JP"], "de-DE", "en"]
  ] as const)("checks browser hints %j and %s", (languages, language, expected) => {
    vi.stubGlobal("navigator", { languages, language });
    expect(createState().locale).toBe(expected);
    for (const defaultLocale of ["en", "zh"]) {
      const data = parseBootstrap(JSON.stringify({ ...local, defaultLocale }));
      expect(createState(data).locale).toBe(defaultLocale);
    }
  });

  it.each(modes)("renders active profiles, validated files and alignment for %s", mode => {
    const s = createState();
    s.view = "server";
    s.mode = mode;
    for (const profile of ROUTER_PROFILES) {
      s.routerProfile = profile.id;
      const html = render(s);
      expect(html.match(/data-mode=/g)).toHaveLength(3);
      expect(html.match(/data-profile=/g) ?? []).toHaveLength(mode === "router-only" ? 0 : 6);
      expect(html.match(/data-router-profile=/g) ?? []).toHaveLength(mode === "vps-only" ? 0 : 3);
      expect(html.includes("双端协同对齐")).toBe(mode === "dual-sync");
      expect(html).toContain("演练一键优调对比");
      expect(html).toContain("防锁死校验通过");
      expect(html).not.toContain("data-device=");
      if (mode !== "vps-only") {
        expect(html).toContain(`data-router-profile="${profile.id}" aria-pressed="true"`);
        for (const label of ["OpenWrt 旁路由（ARM / x86 / 虚拟机）", "OpenWrt x86 软路由", "Linux 网关"]) expect(html).toContain(label);
        expect(tuningPlan(s).router!.profile.id).toBe(profile.id);
        expect(tuningPlan(s).router!.uciChanges.length > 0).toBe(profile.osFamily === "openwrt");
      }
      if (mode === "dual-sync") {
        for (const label of ["MTU / MSS", "BBR / AQM", "KeepAlive", "dual-audit-plan.md"]) expect(html).toContain(label);
      }
      for (const [tab, name] of Object.entries(fileTabs(mode))) {
        s.tab = tab as typeof s.tab;
        const file = artifact(s);
        expect(file.name).toBe(name);
        expect(file.content.trim().length).toBeGreaterThan(30);
        expect(file.safety?.passed).toBe(true);
        expect(render(s)).toContain(`data-tab="${tab}" aria-pressed="true"`);
        if (name.startsWith("router-")) expect(file.content).toContain("/etc/vps-smooth-backup");
      }
    }
  });

  it.each(modes)("shares live connection actions across both views for %s", mode => {
    const s = connected(mode);
    s.authMode = s.router.authMode = "password";
    for (const view of ["probe", "server"] as const) {
      s.view = view;
      const html = render(s);
      for (const label of ["一键实测", "一键写入本机 ~/.ssh/config", "撤销写入", "预览并一键优调", "一键远程回滚",
        'data-auth="agent"', 'data-auth="key"', 'data-auth="password"', "本页内存", 'autocomplete="new-password"']) {
        expect(html).toContain(label);
      }
      expect(html.match(/type="password"/g)).toHaveLength(mode === "dual-sync" ? 2 : 1);
      expect(html).not.toMatch(/<input[^>]*type="password"[^>]*value=|localStorage|sessionStorage/);
    }
    s.authMode = s.router.authMode = "key";
    expect(render(s)).toContain('name="keyPath"');
  });

  it.each(modes)("calculates the offline report for %s without network or changes to presets", mode => {
    vi.stubGlobal("fetch", vi.fn());
    const s = createState();
    s.mode = mode;
    s.showHelp = true;
    const original = structuredClone(ROUTER_PRESETS);
    simulateTuning(s);
    expect(fetch).not.toHaveBeenCalled();
    expect(s.result!.mode).toBe(mode);
    expect(s.showHelp).toBe(false);
    expect(s.result!.deliveryStatus).toBe("offline-demo");
    expect(s.result!.connectivity?.allPassed).toBe(true);
    const checks = s.result!.connectivity!.checks;
    expect(checks.some(check => check.id === "vps-gateway")).toBe(mode !== "router-only");
    expect(checks.some(check => check.id === "router-ssh")).toBe(mode !== "vps-only");
    expect(checks.map(check => check.latencyMs)).toEqual(expect.arrayContaining([1.2, 14, 42]));
    expect(s.result!.scoreDelta).toBeGreaterThan(0);
    expect(s.result!.resolvedFindings.length).toBeGreaterThan(0);
    const html = render(s);
    expect(html).toContain('role="dialog" aria-modal="true"');
    expect(html).toContain(`+${s.result!.scoreDelta} 分`);
    expect(html.includes("/var/backups/vps-smooth/")).toBe(mode !== "router-only");
    expect(html.includes("/etc/vps-smooth-backup/")).toBe(mode !== "vps-only");
    expect(html).not.toMatch(/\sstyle=|<script/);
    expect(ROUTER_PRESETS).toEqual(original);
  });
});

describe("tuning comparison details", () => {
  it.each(["zh", "en"] as const)("shows every scoped check and original issue in both %s views", locale => {
    const zh = locale === "zh";
    const s = createState(undefined, locale);
    s.mode = "dual-sync";
    simulateTuning(s);
    const report = s.result!;
    const issues = report.beforeIssues;
    expect(new Set(issues.map(i => i.status))).toEqual(new Set(["resolved", "remaining"]));
    expect(new Set(issues.map(i => i.source))).toEqual(new Set(["vps", "router"]));
    issues[0]!.finding.severity = "error";
    for (const modal of [true, false]) {
      s.showResult = modal;
      s.view = modal ? "probe" : "diff";
      const page = render(s);
      const html = modal ? page.slice(page.indexOf("<dialog")) : page;
      const banner = zh ? "离线演练 · 内/外网双检验收示例" : "Offline demo · Verification preview";
      expect(html).toContain(banner);
      expect(html.indexOf(banner)).toBeLessThan(html.indexOf('class="scoreHero"'));
      for (const scope of ["intranet", "internet"] as const) {
        const card = html.split(`data-scope="${scope}">`)[1]!.split("</section>")[0]!;
        const checks = report.connectivity!.checks.filter(check => check.scope === scope);
        expect(card.match(/<li>/g)).toHaveLength(checks.length);
        expect(card).toContain(zh ? "通过" : "Passed");
        for (const check of checks) {
          expect(card).toContain(zh ? check.labelZh : check.label);
          expect(card).toContain(zh ? check.detailZh : check.detail);
          expect(card).toContain(`${check.latencyMs} ms`);
        }
      }
      const section = html.split('<section class="beforeIssues">')[1]!.split("</section>")[0]!;
      expect(section).toContain(zh ? "优调前发现的问题" : "Issues detected before tuning");
      const rows = section.match(/<li>[\s\S]*?<\/li>/g)!;
      expect(rows).toHaveLength(issues.length);
      const levels = zh ? { error: "严重", warning: "警告", info: "提示" } : { error: "Error", warning: "Warning", info: "Info" };
      issues.forEach(({ source, finding, status }, index) => {
        const row = rows[index]!;
        expect(row).toContain(source === "vps" ? "VPS" : zh ? "旁软路由" : "Router");
        expect(row).toContain(`class="badge ${finding.severity}">${levels[finding.severity]}`);
        expect(row).toContain(finding.ruleId);
        expect(row).toContain(escape(zh ? finding.titleZh : finding.title));
        expect(row).toContain(escape(zh ? finding.messageZh : finding.message));
        expect(row).toContain(status === "resolved" ? `class="badge good">${zh ? "已修复" : "Resolved"}` :
          `class="badge warning">${zh ? "仍需关注" : "Remaining"}`);
      });
      expect(html).not.toMatch(/\sstyle=|<script|undefined|NaN/);
    }
  });

  it("shows rollback failure and escapes localized check and issue text, including fallback details", () => {
    const s = createState();
    simulateTuning(s);
    const report = s.result!;
    report.deliveryStatus = "rollback-failed";
    const verification = report.connectivity!;
    verification.intranetPassed = false;
    Object.assign(verification.checks[0]!, { passed: false, labelZh: "<gateway>", detailZh: undefined, detail: "A & B" });
    report.beforeIssues[0]!.finding.messageZh = "<message>";
    const html = render(s);
    expect(html).toContain("内/外网验收未通过 · 自动回滚失败（请检查备份）");
    expect(html).toContain('class="badge error">未通过');
    expect(html).toContain("&lt;gateway&gt;");
    expect(html).toContain("A &amp; B");
    expect(html).toContain("&lt;message&gt;");
    expect(html).not.toMatch(/<gateway>|<message>/);
  });
});

describe("local tuning contracts", () => {
  it("rejects failed confirmations without reports and never accepts failed previews as comparisons", async () => {
    const s = connected("vps-only");
    const mock = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: false, comparison: {}, bundle: { safety: { passed: true }, applyScript: "preview" } }))
      .mockResolvedValueOnce(Response.json({ ok: false }));
    vi.stubGlobal("fetch", mock);
    s.showHelp = true;
    await expect(runTuning(s, "preview", {})).rejects.toThrow();
    expect(s.showHelp).toBe(false);
    expect(s.preview).toBeUndefined();
    s.preview = { scripts: [] };
    await expect(runTuning(s, "confirm", {})).rejects.toThrow();
    expect(s.showResult).toBe(false);
    expect(s.busy).toBeUndefined();
  });

  it("undoes only the successful write after a partial dual failure", async () => {
    const s = connected("dual-sync");
    const mock = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: false }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", mock);
    await expect(runTuning(s, "apply-ssh-config", {})).rejects.toThrow();
    expect(s.writtenAliases).toEqual({ vps: sample.host });
    await runTuning(s, "remove-ssh-config", {});
    expect(mock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(mock.mock.calls[2]![1].body)).toEqual({ alias: sample.host });
    expect(s.writtenAliases).toEqual({});
  });

  it("sends only the expected fields for probe, router inspection, SSH writes and undo", async () => {
    const s = connected("dual-sync");
    s.router.authMode = "key";
    s.router.keyPath = "selected-file";
    const mock = vi.fn(async (url: string, _options: { body: string }) => Response.json({
      ok: true, ...(url.endsWith("/probe") ? { report: sample } : { snapshot: ROUTER_PRESETS[0]!.snapshot })
    }));
    vi.stubGlobal("fetch", mock);
    await runTuning(s, "measure", {});
    await runTuning(s, "apply-ssh-config", {});
    s.alias = "another-alias";
    await runTuning(s, "remove-ssh-config", {});
    expect(s.writtenAliases).toEqual({});
    expect(mock.mock.calls.map(call => call[0])).toEqual([
      "/api/probe", "/api/inspect-router", "/api/apply-ssh-config", "/api/apply-ssh-config",
      "/api/remove-ssh-config", "/api/remove-ssh-config"
    ]);
    const bodies = mock.mock.calls.map(call => JSON.parse(call[1].body));
    expect(bodies[1]).toEqual(s.router);
    expect(s.snapshot).toEqual(ROUTER_PRESETS[0]!.snapshot);
    expect(s.connStatus.router).toEqual({ state: "connected", target: s.router.host + ":22" });
    for (const i of [2, 3]) {
      expect(Object.keys(bodies[i]).sort()).toEqual(["alias", "blockContent"]);
      expect(bodies[i].blockContent).toContain("HostName " + (i === 2 ? sample.host : s.router.host));
      expect(bodies[i + 2]).toEqual({ alias: bodies[i].alias });
    }
  });

  it("rejects unsafe previews, missing credentials, unconfirmed execution and offline requests", async () => {
    const s = connected("router-only");
    const mock = api({ routerBundle: { safety: { passed: false }, routerApplyScript: "blocked" } });
    vi.stubGlobal("fetch", mock);
    await expect(runTuning(createState(), "measure", {})).rejects.toThrow();
    await expect(runTuning(s, "confirm", {})).rejects.toThrow();
    s.router.authMode = "password";
    await expect(runTuning(s, "preview", {})).rejects.toThrow();
    expect(mock).not.toHaveBeenCalled();
    s.router.authMode = "agent";
    await expect(runTuning(s, "preview", {})).rejects.toThrow();
    expect(s.preview).toBeUndefined();
    expect(s.busy).toBeUndefined();
  });

  it("re-probes if the CLI omits the router comparison and after plan", async () => {
    const s = connected("router-only");
    const beforeRouter = tuningPlan({ ...s, snapshot: ROUTER_PRESETS[0]!.snapshot }).router;
    const mock = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, dryRun: true, routerBundle: { routerApplyScript: "preview", safety: { passed: true } } }))
      .mockResolvedValueOnce(Response.json({ ok: true, beforeRouter }))
      .mockResolvedValueOnce(Response.json({ ok: true, snapshot: ROUTER_PRESETS[1]!.snapshot }));
    vi.stubGlobal("fetch", mock);
    await runTuning(s, "preview", {});
    await runTuning(s, "confirm", {});
    expect(mock.mock.calls[2]![0]).toBe("/api/inspect-router");
    expect(s.result?.scoreDelta).toBeGreaterThan(0);
    expect(s.showResult).toBe(true);
  });
});
