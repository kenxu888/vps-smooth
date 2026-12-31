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

function readme(target, version, starters) {
  const portable = target === "portable";
  const cli = portable ? "node vps-smooth.cjs" : target === "win-x64" ? ".\\vps-smooth.exe" : "./vps-smooth";
  const mac = portable || target.startsWith("macos-");
  return `VPS Smooth ${version}

Extract the entire archive into its own folder.
${portable ? "Install Node.js 22 or later and make sure node is on PATH." : "Node.js is included."}
Start the local workbench with the launcher for your system.
${starters.map(({ name }) => "  " + name).join("\n")}

For command-line help, open a terminal in this folder and run
  ${cli} --help
${mac ? `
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
