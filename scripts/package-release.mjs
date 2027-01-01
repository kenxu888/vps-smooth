import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { buildStandalone, projectRoot } from "./build-standalone.mjs";
import { runProcess } from "./run-process.mjs";
import { createTarGz } from "./tar.mjs";
import { createZip } from "./zip.mjs";

const hosts = {
  "linux-x64": "linux-x64",
  "win32-x64": "win-x64",
  "darwin-arm64": "macos-arm64",
  "darwin-x64": "macos-x64"
};

function selectTarget(target) {
  if (target === "portable") return target;
  if (target !== "sea" && !Object.values(hosts).includes(target)) {
    throw new Error("Specify --target portable, sea, linux-x64, win-x64, macos-arm64 or macos-x64");
  }
  const host = hosts[process.platform + "-" + process.arch];
  if (!host || (target !== "sea" && target !== host)) {
    throw new Error(`Cannot build ${target} on ${process.platform}-${process.arch}. Use a matching host.`);
  }
  if (Number.parseInt(process.versions.node, 10) < 26) {
    throw new Error("Native packaging requires Node.js 26 with --build-sea. Use --target portable on older Node.js.");
  }
  return host;
}

export function buildSea(bundlePath, directory, target, run = runProcess) {
  const output = join(directory, target === "win-x64" ? "vps-smooth.exe" : "vps-smooth");
  const config = {
    main: bundlePath,
    output,
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
    useSnapshot: false
  };
  writeFileSync(join(directory, "sea-config.json"), JSON.stringify(config));
  run(process.execPath, ["--build-sea", "sea-config.json"], directory);
  if (target !== "win-x64") chmodSync(output, 0o755);
  if (target.startsWith("macos-")) {
    run("codesign", ["--force", "--sign", "-", output], directory);
  }
  return output;
}

function smokeTest(program, portable, directory, version) {
  const result = portable
    ? runProcess(process.execPath, [program, "--version"], directory)
    : runProcess(program, ["--version"], directory);
  if (result.trim().replace(/^(?:vps[- ]smooth\s+)?v?/i, "") !== version) {
    throw new Error(`Version smoke test failed: expected ${version}, got ${result.trim()}`);
  }
}

export function launchers(target) {
  const portable = target === "portable";
  const files = [];
  if (portable || target === "win-x64") {
    const command = portable ? 'node "%~dp0vps-smooth.cjs"' : '"%~dp0vps-smooth.exe"';
    files.push({
      name: "Start-Workbench.bat",
      data: [
        "@echo off", "setlocal", 'pushd "%~dp0" || exit /b 1',
        command + " ui %*", 'set "status=%errorlevel%"', "popd", "exit /b %status%", ""
      ].join("\r\n")
    });
  }
  const command = portable ? "node ./vps-smooth.cjs" : "./vps-smooth";
  const start = `#!/bin/sh
CDPATH= cd -P "$(dirname "$0")" || exit 1
exec ${command} ui "$@"
`;
  if (portable || target.startsWith("macos-")) files.push({ name: "Start-Workbench.command", data: start });
  if (portable || target === "linux-x64") files.push({ name: "start-workbench.sh", data: start });
  return files;
}

export function readme(target, version, starters) {
  const portable = target === "portable";
  const cli = portable ? "node vps-smooth.cjs" : target === "win-x64" ? ".\\vps-smooth.exe" : "./vps-smooth";
  const mac = portable || target.startsWith("macos-");
  const systems = {
    "Start-Workbench.bat": "Windows",
    "Start-Workbench.command": "macOS",
    "start-workbench.sh": "Linux"
  };
  return `VPS Smooth ${version}
快速入门与安全指南 / Quick Start & Safety Guide

1. 启动本地工作台 / Launch the local workbench
请将整个压缩包解压到独立文件夹，再双击对应系统的启动器。
${portable ? "便携版需要 Node.js 22 或更高版本，请确保可在终端运行 node。" : "已内置 Node.js，无需另行安装。"}
Extract the entire archive into its own folder.
${portable ? "Install Node.js 22 or later and make sure node is on PATH." : "Node.js is included."}
Start the local workbench with the launcher for your system.
Double-click the matching file below.
${starters.map(({ name }) => "  " + systems[name].padEnd(10) + name).join("\n")}
${portable || target === "linux-x64" ? "Linux 也可在解压目录运行以下命令 / On Linux you can also run\n  sh ./start-workbench.sh\n" : ""}
工作台自动跟随系统语言，中文系统默认以简体中文启动。
The workbench follows the OS language and opens in Simplified Chinese on Chinese systems.

2. 连接设备 / Connect your devices
输入主机、端口和用户名。可选择本机免密 SSH Agent、私钥文件或密码。
密码仅驻留内存，绝不落盘。
Enter the host, port and username. Choose your local SSH Agent for passwordless
access, a private key file or a password. Passwords stay in memory and are never written to disk.

3. 选择调优模式 / Choose a tuning mode
  仅调 VPS / VPS only
  仅调 OpenWrt·ImmortalWrt 旁软路由 / OpenWrt or ImmortalWrt side router only
  双端联动优调 / Dual-sync (router first, then VPS)
请先预览脚本，确认目标设备和改动后再应用。
Preview the scripts and confirm the targets and changes before applying.

4. 验收与回滚 / Verification and rollback
调优后必须通过内网和外网连通性检查，任一检查失败即触发自动回滚。
查看完整的调优前后对比报告，核对所有原有问题、检查结果和备份路径。
需要恢复时可一键回滚。若自动回滚失败，请检查设备和备份后再继续。
Post-tuning Intranet and Internet connectivity checks are mandatory.
Failure of either check triggers automatic rollback. Review the full before/after
comparison report for all pre-tuning issues, check results and backup paths.
Use one-click rollback to restore a backup. If automatic rollback fails, inspect
the devices and backups before continuing.

命令行帮助 / CLI help
在解压目录打开终端并运行以下命令。
For command-line help, open a terminal in this folder and run
  ${cli} --help
${mac ? `
macOS Gatekeeper
若启动器被拦截，请先对照 SHA256SUMS.txt 校验压缩包。仅在确认来源可信后，
在解压目录内运行下方命令。
If macOS Gatekeeper blocks the launcher, first verify the archive against
SHA256SUMS.txt. Only for a trusted download, run this inside the extracted folder
  xattr -dr com.apple.quarantine .
` : ""}`;
}

export function packageRelease({ target, root = projectRoot, outDir = join(root, "dist", "release"), skipSmoke = false }) {
  const platform = selectTarget(target);
  const portable = platform === "portable";
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const { bundlePath } = buildStandalone({ root });
  const output = resolve(outDir);
  mkdirSync(output, { recursive: true });
  const directory = mkdtempSync(join(output, ".package-"));
  try {
    const program = portable ? bundlePath : buildSea(bundlePath, directory, platform);
    if (!skipSmoke) smokeTest(program, portable, directory, version);

    const name = "vps-smooth-" + platform;
    const starters = launchers(platform);
    const entries = [
      { name: basename(program), data: readFileSync(program), executable: !portable },
      ...starters,
      { name: "README.txt", data: readme(platform, version, starters) },
      { name: "LICENSE", data: readFileSync(join(root, "LICENSE")) }
    ].map(file => ({ ...file, name: name + "/" + file.name }));
    const zip = portable || platform === "win-x64";
    const archive = join(output, name + (zip ? ".zip" : ".tar.gz"));
    writeFileSync(archive, zip ? createZip(entries) : createTarGz(entries));
    return archive;
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2);
  let target;
  let skipSmoke = false;
  while (args.length) {
    const arg = args.shift();
    if (arg === "--target" && !target) target = args.shift();
    else if (arg === "--skip-smoke") skipSmoke = true;
    else throw new Error("Unexpected argument: " + arg);
  }
  console.log(packageRelease({ target, skipSmoke }));
}
