import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildStandalone } from "../build-standalone.mjs";
import { buildSea, launchers, packageRelease, readme } from "../package-release.mjs";
import { runProcess } from "../run-process.mjs";
import { createTarGz } from "../tar.mjs";
import { crc32, createZip } from "../zip.mjs";
import { readTarGz, readZip, type Entry } from "./archives.js";

const project = resolve(import.meta.dirname, "../..");
const scripts = join(project, "scripts");
const text = (path: string) => readFileSync(path, "utf8");
const node = (cwd: string, ...args: string[]) => runProcess(process.execPath, args, cwd).trim();
const version = JSON.parse(text(join(project, "package.json"))).version;
const temporary: string[] = [];

function scratch() {
  const root = mkdtempSync(join(scripts, ".release fixture "));
  temporary.push(root);
  return root;
}

afterEach(() => {
  for (const root of temporary.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

function put(root: string, file: string, data: string | Buffer) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

function extract(root: string, entries: Entry[]) {
  for (const { name, mode, data } of entries) {
    expect(resolve(root, name).startsWith(join(root, "/"))).toBe(true);
    put(root, name, data);
    chmodSync(join(root, name), mode);
  }
}

const assets = {
  "index.html": "<!doctype html>\r\n<title>VPS Smooth</title>\r\n",
  "styles.css": "body { font-family: 'Test Font'; }\n",
  "app.js": "console.log('工作台');\r\n"
};

function fixture() {
  const root = scratch();
  for (const file of ["build-standalone", "package-release", "run-process", "tar", "zip"]) {
    put(root, `scripts/${file}.mjs`, text(join(scripts, file + ".mjs")));
  }
  put(root, "package.json", JSON.stringify({ version, type: "module" }));
  put(root, "LICENSE", "Test license\n");
  for (const [name, data] of Object.entries(assets)) put(root, "apps/web/dist/" + name, data);
  put(root, "packages/core/dist/index.js", 'export { value as base } from "./nested/value.js";\n');
  put(root, "packages/core/dist/nested/value.js", 'export const value = "core";\r\n');
  put(root, "packages/probe/dist/index.js", `import { base as label } from "@vps-smooth/core";
export const probe = label + "/probe";
`);
  put(root, "packages/generator/dist/index.js", 'export * from "./generate.js";\n');
  put(root, "packages/generator/dist/generate.js", `import { join } from "node:path";
export function generate() { return join("generator"); }
`);
  put(root, "packages/cli/dist/index.js", `import * as lib from "@vps-smooth/probe";
import {
  generate
} from "@vps-smooth/generator";
const web = globalThis.__VPS_SMOOTH_WEB_ASSETS__;
if (!web?.["app.js"]) throw new Error("Assets must exist before CLI evaluation");
export async function runCli(args) {
  if (args[0] === "--version") console.log("VPS Smooth v${version}");
  else console.log(JSON.stringify({ args, web, result: lib.probe + "/" + generate() }));
  return args[0] === "fail" ? 7 : 0;
}
`);
  put(root, "packages/cli/dist/bin.js", `#!/usr/bin/env node
import { runCli } from "./index.js";
process.exitCode = await runCli(process.argv.slice(2));
`);
  return root;
}

describe("release archives", () => {
  const files = [
    { name: "With spaces/empty", data: Buffer.alloc(0) },
    { name: "With spaces/Start.command", data: Buffer.from("#!/bin/sh\n") },
    { name: "With spaces/run.sh", data: Buffer.alloc(512, 10) },
    { name: "With spaces/二进制", data: Buffer.alloc(513, 255), executable: true },
    { name: "With spaces/data", data: Buffer.from([0, 13, 10, 128, 255]) }
  ];

  it("matches the standard CRC-32 check value", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  for (const [format, create, read] of [
    ["ZIP", createZip, readZip], ["ustar", createTarGz, readTarGz]
  ] as const) {
    it(`round-trips deterministic ${format} names, bytes and file permissions`, () => {
      const blob = create(files);
      expect(create([...files].reverse())).toEqual(blob);
      const entries = read(blob);
      expect(entries.map(file => file.name)).toEqual(files.map(file => file.name).sort());
      for (const file of files) {
        const match = entries.find(entry => entry.name === file.name);
        expect(match?.data).toEqual(file.data);
        expect(match?.mode).toBe(file.executable || /\.(command|sh)$/.test(file.name) ? 0o755 : 0o644);
      }
      expect(read(create([]))).toEqual([]);
    });

    it(`rejects duplicate or unsafe ${format} paths`, () => {
      for (const name of ["", "/abs", "../out", "a/../b", "a\\b", "D:/bad", "a//b", "a\0b"]) {
        expect(() => create([{ name, data: "" }])).toThrow(/Unsafe/);
      }
      expect(() => create([files[0], files[0]])).toThrow(/Duplicate/);
    });
  }

  it("supports ustar prefixes and enforces byte limits in both formats", () => {
    const name = "a".repeat(144) + "/space here/" + "中".repeat(33);
    expect(readTarGz(createTarGz([{ name, data: "" }]))[0]?.name).toBe(name);
    expect(() => createTarGz([{ name: "a" + name, data: "" }])).toThrow(/ustar/);
    expect(() => createTarGz([{ name: "中".repeat(34), data: "" }])).toThrow(/ustar/);
    expect(() => createZip([{ name: "中".repeat(22000), data: "" }])).toThrow(/ZIP32/);
  });

  it("writes only sorted release digests with two spaces and LF, including on reruns", () => {
    const root = scratch();
    const inputs = { "z file.zip": Buffer.from([0, 255, 10]), "a.tar.gz": Buffer.from("archive") };
    for (const [name, bytes] of Object.entries(inputs)) put(root, name, bytes);
    put(root, "README.txt", "ignored");
    put(root, "SHA256SUMS.txt", "old contents");
    mkdirSync(join(root, "skip.zip"));
    const expected = Object.entries(inputs).reverse().map(([name, data]) =>
      createHash("sha256").update(data).digest("hex") + "  " + name + "\n"
    ).join("");
    for (let i = 0; i < 2; i++) {
      const file = node(root, join(scripts, "checksums.mjs"), ".");
      expect(file).toBe(join(root, "SHA256SUMS.txt"));
      expect(text(file)).toBe(expected);
    }
  });
});

describe("standalone CommonJS", () => {
  it("runs a detached LF-only bundle with aliased imports, re-exports and exact embedded bytes", () => {
    const root = fixture();
    const path = node(root, "scripts/build-standalone.mjs");
    expect(path).toBe(join(root, "dist/standalone/vps-smooth.cjs"));
    const source = text(path);
    expect(source).not.toMatch(/\r|^#!|sourceMappingURL|@vps-smooth\//);
    expect(source).not.toContain(root);
    expect(text(buildStandalone({ root }).bundlePath)).toBe(source);
    const other = scratch();
    copyFileSync(path, join(other, "stand alone.cjs"));
    expect(JSON.parse(node(other, "stand alone.cjs", "arg with spaces"))).toEqual({
      args: ["arg with spaces"], web: assets, result: "core/probe/generator"
    });
    expect(() => node(other, "stand alone.cjs", "fail")).toThrow(/exited with 7/);
  });

  it("calls an exported runCli when only index.js is built", () => {
    const root = fixture();
    rmSync(join(root, "packages/cli/dist/bin.js"));
    const { bundlePath } = buildStandalone({ root });
    expect(node(root, bundlePath, "--version")).toBe("VPS Smooth v" + version);
    expect(JSON.parse(node(root, bundlePath, "ui")).args).toEqual(["ui"]);
  });

  it("links literal imports and CommonJS without rewriting text in the generated scripts", () => {
    const root = fixture();
    put(root, "packages/cli/dist/label.js", 'export default "linked";\n');
    put(root, "packages/cli/dist/read.js", 'module.exports = require("@vps-smooth/core");\n');
    const sample = 'export const label = "literal";\nrequire("literal")\nimport "literal";';
    put(root, "packages/cli/dist/bin.js", [
      'import label from "./label.js"; const { base } = require("./read.js");',
      '// require("comment")',
      'const sample = `' + sample + '`;',
      'const { probe } = await import("@vps-smooth/probe");',
      'console.log(JSON.stringify({ label, base, sample, probe }));'
    ].join("\n"));
    const { bundlePath } = buildStandalone({ root });
    expect(JSON.parse(node(scratch(), bundlePath))).toEqual({ label: "linked", base: "core", sample, probe: "core/probe" });
  });

  it("reports incomplete inputs and unbundled dependencies before writing output", () => {
    const root = fixture();
    put(root, "packages/cli/dist/bin.js", 'import "unlinked-package";\n');
    expect(() => buildStandalone({ root })).toThrow(/Unresolved import unlinked-package in cli\/bin.js/);
    put(root, "packages/cli/dist/bin.js", 'require(process.argv[2]);\n');
    expect(() => buildStandalone({ root })).toThrow(/Non-literal require/);
    rmSync(join(root, "apps/web/dist/app.js"));
    expect(() => buildStandalone({ root })).toThrow(/Missing web asset .*app\.js/);
    expect(existsSync(join(root, "dist/standalone/vps-smooth.cjs"))).toBe(false);
  });

  it("bundles the current workspace CLI, web build and all three libraries in isolation", () => {
    const root = scratch();
    // CI builds first. On a fresh checkout compile missing workspaces in the
    // fixture, keeping the developer's dist directories untouched.
    copyFileSync(join(project, "tsconfig.base.json"), join(root, "tsconfig.base.json"));
    for (const pkg of ["core", "probe", "generator", "cli"]) {
      const dir = join(root, "packages", pkg);
      const original = join(project, "packages", pkg);
      mkdirSync(dir, { recursive: true });
      copyFileSync(join(original, "package.json"), join(dir, "package.json"));
      if (existsSync(join(original, "dist/index.js"))) {
        cpSync(join(original, "dist"), join(dir, "dist"), { recursive: true });
      } else {
        cpSync(join(original, "src"), join(dir, "src"), { recursive: true });
        copyFileSync(join(original, "tsconfig.json"), join(dir, "tsconfig.json"));
        node(dir, join(project, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json");
      }
      if (pkg !== "cli") {
        const installed = join(root, "node_modules/@vps-smooth", pkg);
        cpSync(join(dir, "dist"), join(installed, "dist"), { recursive: true });
        copyFileSync(join(dir, "package.json"), join(installed, "package.json"));
      }
    }
    const web = join(root, "apps/web");
    const original = join(project, "apps/web");
    if (existsSync(join(original, "dist/index.html"))) {
      cpSync(join(original, "dist"), join(web, "dist"), { recursive: true });
    } else {
      cpSync(original, web, { recursive: true, filter: path => !path.endsWith("node_modules") });
      node(web, "scripts/build.mjs");
    }
    const { bundlePath } = buildStandalone({ root });
    expect(text(bundlePath)).not.toContain("\r");
    expect(node(root, bundlePath, "--version").replace(/^(?:vps[- ]smooth\s+)?v?/i, "")).toBe(version);
    put(root, "packages/cli/dist/bin.js", `import { CORE_VERSION } from "@vps-smooth/core";
import { PROBE_VERSION } from "@vps-smooth/probe";
import { GENERATOR_VERSION } from "@vps-smooth/generator";
console.log(JSON.stringify([CORE_VERSION, PROBE_VERSION, GENERATOR_VERSION, globalThis.__VPS_SMOOTH_WEB_ASSETS__]));
`);
    const expected = Object.fromEntries(["index.html", "app.js", "styles.css"]
      .filter(name => existsSync(join(web, "dist", name)))
      .map(name => [name, text(join(web, "dist", name))]));
    const detached = scratch();
    const rebuilt = buildStandalone({ root, outDir: detached });
    expect(JSON.parse(node(detached, rebuilt.bundlePath))).toEqual([version, version, version, expected]);
    const askpassSecret = "p@ss!word & %secret%";
    const askpassOut = execFileSync(process.execPath, [rebuilt.bundlePath, "root@192.168.1.1's password:"], {
      cwd: detached,
      encoding: "utf8",
      env: { ...process.env, VPS_SMOOTH_ASKPASS_MODE: "1", VPS_SMOOTH_SSH_SECRET: askpassSecret }
    });
    expect(askpassOut).toBe(askpassSecret + "\n");
  });
});

describe("packaging and launchers", () => {
  function expectGuide(guide: string, target: string) {
    const portable = target === "portable";
    const cli = portable ? "node vps-smooth.cjs" : target === "win-x64" ? ".\\vps-smooth.exe" : "./vps-smooth";
    for (const phrase of [
      "VPS Smooth " + version, "快速入门与安全指南", "Quick Start & Safety Guide",
      "解压", "双击", "Extract the entire archive into its own folder.", "Double-click",
      "中文系统默认以简体中文启动", "OS language", "Simplified Chinese",
      "本机免密 SSH Agent", "私钥文件", "密码仅驻留内存，绝不落盘", "private key file", "never written to disk",
      "仅调 VPS", "仅调 OpenWrt·ImmortalWrt 旁软路由", "双端联动优调", "VPS only", "side router only", "Dual-sync",
      "内网和外网连通性检查", "自动回滚", "调优前后对比报告", "一键回滚",
      "Intranet and Internet connectivity checks are mandatory", "automatic rollback", "before/after",
      "all pre-tuning issues", "one-click rollback", cli + " --help",
      portable ? "Node.js 22" : "Node.js is included."
    ]) expect(guide).toContain(phrase);
    for (const { name } of launchers("portable")) {
      expect(guide.includes(name)).toBe(launchers(target).some(file => file.name === name));
    }
    if (portable || target.startsWith("macos-")) {
      expect(guide).toContain("Gatekeeper");
      expect(guide).toContain("SHA256SUMS.txt. Only for a trusted download");
      expect(guide).toContain("xattr -dr com.apple.quarantine .");
    } else {
      expect(guide).not.toContain("xattr");
    }
  }

  it.each(["win-x64", "macos-arm64", "macos-x64", "linux-x64"])("includes a bilingual safety guide for %s", target => {
    expectGuide(readme(target, version, launchers(target)), target);
  });

  it("builds a fresh portable ZIP, extracts it into a path with spaces and starts the workbench", () => {
    const root = fixture();
    put(root, "dist/standalone/vps-smooth.cjs", "stale");
    const archive = node(root, "scripts/package-release.mjs", "--target", "portable");
    expect(archive).toBe(join(root, "dist/release/vps-smooth-portable.zip"));
    const entries = readZip(readFileSync(archive));
    const folder = "vps-smooth-portable";
    expect(entries.map(file => file.name)).toEqual([
      "LICENSE", "README.txt", "Start-Workbench.bat", "Start-Workbench.command",
      "start-workbench.sh", "vps-smooth.cjs"
    ].map(name => folder + "/" + name));
    const out = scratch();
    extract(out, entries);
    const dir = join(out, folder);
    expect(text(join(dir, "LICENSE"))).toBe("Test license\n");
    expectGuide(text(join(dir, "README.txt")), "portable");
    expect(node(out, join(dir, "vps-smooth.cjs"), "--version")).toBe("VPS Smooth v" + version);
    const bat = text(join(dir, "Start-Workbench.bat"));
    expect(bat).toContain('node "%~dp0vps-smooth.cjs" ui %*');
    expect(bat.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    expect(bat).toContain("exit /b %status%");
    const args = ["--no-open", "two words"];
    const output: string[] = [];
    if (process.platform === "win32") {
      output.push(runProcess("cmd.exe", ["/d", "/c", "Start-Workbench.bat", ...args], dir));
    }
    for (const file of ["Start-Workbench.command", "start-workbench.sh"]) {
      const script = join(dir, file);
      expect(entries.find(entry => entry.name === folder + "/" + file)?.mode).toBe(0o755);
      expect(text(script)).toMatch(/^#!\/bin\/sh\n/);
      expect(text(script)).not.toMatch(/\r|xattr/);
      expect(text(script)).toContain('cd -P "$(dirname "$0")"');
      expect(text(script)).toContain('exec node ./vps-smooth.cjs ui "$@"');
      if (process.platform !== "win32") {
        runProcess("sh", ["-n", script], out);
        output.push(runProcess(script, args, out));
      }
    }
    for (const result of output) expect(JSON.parse(result).args).toEqual(["ui", ...args]);
  });

  it("fails on the root version mismatch before archiving unless explicitly skipped", () => {
    const root = fixture();
    put(root, "package.json", JSON.stringify({ version: "1.2.3" }));
    const args = ["scripts/package-release.mjs", "--target", "portable"];
    expect(() => node(root, ...args)).toThrow(/Version smoke test failed: expected 1\.2\.3/);
    expect(readdirSync(join(root, "dist/release"))).toEqual([]);
    expect(existsSync(node(root, ...args, "--skip-smoke"))).toBe(true);
  });

  it("uses a single matching native launcher for each SEA platform", () => {
    for (const target of ["linux-x64", "macos-arm64", "macos-x64", "win-x64"]) {
      const files = launchers(target);
      expect(files).toHaveLength(1);
      const file = files[0]!;
      if (target === "win-x64") {
        expect(file.name).toBe("Start-Workbench.bat");
        expect(file.data).toContain('"%~dp0vps-smooth.exe" ui %*');
      } else {
        expect(file.name).toBe(target === "linux-x64" ? "start-workbench.sh" : "Start-Workbench.command");
        expect(file.data).toContain('exec ./vps-smooth ui "$@"');
      }
    }
  });

  it("plans native SEA injection before ad-hoc signing on both macOS targets only", () => {
    for (const target of ["linux-x64", "macos-arm64", "macos-x64", "win-x64"]) {
      const dir = scratch();
      const input = join(dir, "standalone bundle.cjs");
      const output = join(dir, target === "win-x64" ? "vps-smooth.exe" : "vps-smooth");
      const commands: string[][] = [];
      const binary = buildSea(input, dir, target, (command: string, args: string[], cwd?: string) => {
        expect(cwd).toBe(dir);
        commands.push([command, ...args]);
        if (command === process.execPath) {
          expect(JSON.parse(text(join(dir, "sea-config.json")))).toMatchObject({
            main: input, output, disableExperimentalSEAWarning: true, useCodeCache: false
          });
          writeFileSync(output, "test binary");
        }
        return "";
      });
      expect(binary).toBe(output);
      const expected = [[process.execPath, "--build-sea", "sea-config.json"]];
      if (target.startsWith("macos-")) expected.push(["codesign", "--force", "--sign", "-", output]);
      expect(commands).toEqual(expected);
    }
  });

  it("rejects unknown and cross-host targets before creating output", () => {
    const root = scratch();
    expect(() => packageRelease({ root, target: "unknown" })).toThrow(/--target/);
    const target = process.platform === "linux" ? "win-x64" : "linux-x64";
    expect(() => packageRelease({ root, target })).toThrow(/matching host/);
    expect(readdirSync(root)).toEqual([]);
  });

  const host = ({
    "linux-x64": "linux-x64", "win32-x64": "win-x64",
    "darwin-arm64": "macos-arm64", "darwin-x64": "macos-x64"
  } as Record<string, string>)[process.platform + "-" + process.arch];

  if (!host || parseInt(process.versions.node, 10) < 26) {
    it("explains why native SEA packaging cannot run here", () => {
      expect(() => packageRelease({ target: "sea" })).toThrow(host ? /Node\.js 26.*--build-sea/ : /matching host/);
    });
  } else {
    it("builds, extracts and runs the host's Node 26 SEA with --target sea", () => {
      const root = fixture();
      const archive = node(root, "scripts/package-release.mjs", "--target", "sea");
      const win = process.platform === "win32";
      const name = "vps-smooth-" + host;
      expect(archive).toBe(join(root, "dist/release", name + (win ? ".zip" : ".tar.gz")));
      const entries = (win ? readZip : readTarGz)(readFileSync(archive));
      const binary = name + (win ? "/vps-smooth.exe" : "/vps-smooth");
      expect(entries.find(entry => entry.name === binary)?.mode).toBe(0o755);
      const out = scratch();
      extract(out, entries);
      const program = join(out, binary);
      expectGuide(text(join(out, name, "README.txt")), host);
      expect(runProcess(program, ["--version"], out).trim()).toBe("VPS Smooth v" + version);
      expect(JSON.parse(runProcess(program, ["ui"], out)).web).toEqual(assets);
      if (process.platform === "darwin") runProcess("codesign", ["--verify", program], out);
    }, 120_000);
  }
});

describe("workflow contracts", () => {
  const workflow = (name: string) => text(join(project, ".github/workflows", name + ".yml")).replace(/\r\n/g, "\n");
  const release = workflow("release");
  const ci = workflow("ci");
  const pages = workflow("pages");
  const job = (name: string) => release.split("\n  " + name + ":\n")[1]!.split(/\n  \w+:\n/)[0]!;

  it("uses the checked-in npm commands and pinned official actions", () => {
    expect(JSON.parse(text(join(project, "package.json"))).scripts).toMatchObject({
      "build:standalone": "node scripts/build-standalone.mjs",
      "package:portable": "node scripts/package-release.mjs --target portable",
      "package:sea": "node scripts/package-release.mjs --target sea",
      "test:release": "node scripts/run-release-tests.mjs"
    });
    for (const yaml of [release, ci, pages]) {
      expect(yaml).toContain("actions/checkout@v4");
      expect(yaml).toContain("actions/setup-node@v4");
      for (const [, name, tag] of yaml.matchAll(/uses: actions\/([\w-]+)@(\S+)/g)) {
        expect(tag).toBe(name === "upload-pages-artifact" ? "v3" : "v4");
      }
    }
  });

  it("builds before packaging on the Node 22 portable and four Node 26 native runners", () => {
    const portable = job("portable");
    expect(portable).toContain("runs-on: ubuntu-latest");
    expect(portable).toContain("node-version: 22");
    expect(portable).toMatch(/npm ci[\s\S]+npm run build[\s\S]+npm run package:portable/);
    expect(portable).toContain("path: dist/release/vps-smooth-portable.zip");
    const sea = job("sea");
    expect(sea).toContain("node-version: 26");
    expect(sea).toContain("runs-on: ${{ matrix.os }}");
    expect(sea).toMatch(/npm ci[\s\S]+npm run build[\s\S]+node scripts\/package-release\.mjs --target \$\{\{ matrix\.target \}\}/);
    const matrix = [...sea.matchAll(/- os: (\S+)\s+target: (\S+)\s+ext: (\S+)/g)].map(match => match.slice(1));
    expect(matrix).toEqual([
      ["ubuntu-latest", "linux-x64", "tar.gz"], ["windows-latest", "win-x64", "zip"],
      ["macos-latest", "macos-arm64", "tar.gz"], ["macos-15-intel", "macos-x64", "tar.gz"]
    ]);
    expect(sea).toContain("path: dist/release/vps-smooth-${{ matrix.target }}.${{ matrix.ext }}");
    for (const section of [portable, sea]) expect(section).toContain("actions/upload-artifact@v4");
  });

  it("merges downloads before checksumming and publishes archives and sums on version tags", () => {
    const publish = job("publish");
    expect(release).toContain('tags:\n      - "v*"');
    expect(publish).toContain("needs: [portable, sea]");
    expect(publish).toMatch(/actions\/download-artifact@v4[\s\S]+merge-multiple: true[\s\S]+node scripts\/checksums\.mjs dist\/release[\s\S]+softprops\/action-gh-release@v2/);
    expect(publish).toContain("if: startsWith(github.ref, 'refs/tags/v')");
    for (const file of ["vps-smooth-*.zip", "vps-smooth-*.tar.gz", "SHA256SUMS.txt"]) {
      expect(publish).toContain("dist/release/" + file);
    }
  });

  it("keeps cross-platform release testing and publishes the built web assets to Pages", () => {
    expect(ci).toContain("os: [ubuntu-latest, windows-latest, macos-latest]");
    expect(ci).toContain("node-version: 22");
    expect(ci).toMatch(/npm ci[\s\S]+npm run build[\s\S]+npm run check:bundle[\s\S]+npm run test:release/);
    expect(pages).toContain("node-version: 22");
    expect(pages).toMatch(/npm run build[\s\S]+actions\/configure-pages@v4[\s\S]+actions\/upload-pages-artifact@v3[\s\S]+path: apps\/web\/dist/);
    expect(pages).toContain("uses: actions/deploy-pages@v4");
    expect(pages).toContain("needs: build");
  });
});
