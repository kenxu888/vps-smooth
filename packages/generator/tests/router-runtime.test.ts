import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { analyzeRouterAndPlan, ROUTER_PRESETS } from "@vps-smooth/core";
import { generateRouterBundle } from "../src/index.js";

// Use a package-local filesystem and expose only file utilities to the script.
// Kernel and UCI operations are shell functions. Model latest on Windows too.
const sandbox = `
set -eu
root=$(pwd -P)
tools=$PATH
PATH=
for utility in cat chmod cp date grep mkdir mv rm; do
  eval "$utility() { PATH=\\$tools command $utility \\"\\$@\\"; }"
done
id() { if [ -f nonroot ]; then echo 1000; else echo 0; fi; }
ln() { echo "$2" > "$3"; }
cd() {
  if [ "$2" = "$BACKUP_ROOT/latest" ]; then
    command cd -P "$(cat "$2")"
  else
    command cd "$@"
  fi
}
modprobe() { return 1; }
sysctl() {
  case "$1" in
    -n)
      case "$2" in
        net.ipv4.tcp_congestion_control) echo cubic ;;
        net.netfilter.nf_conntrack_max) cat proc/sys/net/netfilter/nf_conntrack_max ;;
        *) echo 10 ;;
      esac ;;
    -p)
      if [ -f fallback ]; then return 1; fi
      cp "$2" loaded ;;
    --help) echo --system ;;
    --system) echo system >> events ;;
    *) return 1 ;;
  esac
}
`;

const openWrt = `
uci() {
  case "$1" in
    changes) if [ -f pending ]; then echo pending; fi ;;
    -q) [ "$2" = get ] ;;
    set) echo "$*" >> events ;;
    commit) echo "$*" >> events; echo changed >> "etc/config/$2" ;;
    *) return 1 ;;
  esac
}
`;

const shell = ["dash", "sh"].find(name =>
  spawnSync(name, ["-c", "command -v cp && command -v grep && command -v mv"], { timeout: 5000 }).status === 0);

it.skipIf(!shell)("runs guarded router apply and rollback with and without UCI", () => {
  const base = fileURLToPath(new URL("../.vps-smooth-tmp", import.meta.url));
  mkdirSync(base, { recursive: true });
  const cwd = mkdtempSync(join(base, "router-"));
  const read = (name: string) => readFileSync(join(cwd, name), "utf8");
  function write(name: string, value = "") {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value, { mode: 0o755 });
  }
  function run(script: string, uci: boolean, ok = true, args: string[] = []) {
    const local = script.replace(/#.*|\/(?:etc|proc)\b/g, part => part.startsWith("#") ? part : '"$root"' + part);
    const result = spawnSync(shell!, ["-s", "--", ...args], {
      input: sandbox + (uci ? openWrt : "") + local, cwd, encoding: "utf8", timeout: 15000
    });
    expect(result.status, result.stderr).toBe(ok ? 0 : 1);
    return result.stdout;
  }

  const linux = generateRouterBundle(analyzeRouterAndPlan({ osFamily: "linux", availableCongestion: ["bbr"] }));
  const router = generateRouterBundle(analyzeRouterAndPlan(ROUTER_PRESETS[0]!.snapshot), { locale: "zh" });
  const conf = "etc/sysctl.d/99-vps-smooth-router.conf";
  const latest = "etc/vps-smooth-backup/latest";
  const firewall = "etc/config/firewall";
  const network = "etc/config/network";
  try {
    write("nonroot");
    run(linux.routerApplyScript, false, false);
    expect(existsSync(join(cwd, "etc"))).toBe(false);
    rmSync(join(cwd, "nonroot"));

    const output = run(linux.routerApplyScript, false);
    const first = read(latest).trim();
    expect(output).toContain("VPS_SMOOTH_BACKUP_DIR=" + first);
    expect(read(conf)).toBe(read("loaded"));
    expect(read(conf)).not.toMatch(/nf_conntrack|tcp_congestion_control/);
    expect(read(conf)).toContain("net.ipv4.tcp_mtu_probing = 1");
    run(linux.routerRollbackScript, false);
    expect(existsSync(join(cwd, conf))).toBe(false);
    expect(read("loaded")).toContain("net.ipv4.tcp_mtu_probing = 10");

    write(conf, "net.ipv4.tcp_mtu_probing = 0\n");
    write(firewall, "original firewall\n");
    write(network, "original network\n");
    write("etc/init.d/firewall", '#!/bin/sh\necho "firewall $1" >> events\n');
    write("etc/init.d/network", '#!/bin/sh\necho "network $1" >> events\n');
    write("proc/sys/net/ipv4/tcp_available_congestion_control", "reno cubic bbr\n");
    write("proc/sys/net/netfilter/nf_conntrack_max", "16384\n");
    write("pending");
    run(router.routerApplyScript, true, false);
    expect(read(latest).trim()).toBe(first);
    expect(read(conf)).toContain("tcp_mtu_probing = 0");
    expect(existsSync(join(cwd, "events"))).toBe(false);
    rmSync(join(cwd, "pending"));

    run(router.routerApplyScript, true);
    expect(read(conf)).toBe(router.routerSysctlConf);
    expect(read("loaded")).toBe(read(conf));
    expect(read(firewall)).toContain("changed");
    expect(read(network)).toContain("changed");
    expect(read("events").trim().split("\n")).toEqual([
      "set firewall.@defaults[0].mtu_fix=1", "commit firewall", "firewall reload",
      "set network.globals.packet_steering=1", "commit network", "network reload"
    ]);
    run(router.routerRollbackScript, true, false, ["."]);
    expect(read(conf)).toBe(router.routerSysctlConf);
    run(router.routerRollbackScript, true);
    expect(read(conf)).toBe("net.ipv4.tcp_mtu_probing = 0\n");
    expect(read(firewall)).toBe("original firewall\n");
    expect(read(network)).toBe("original network\n");
    expect(read("events")).toMatch(/firewall reload\nnetwork reload\n$/);
    expect(read("loaded")).toContain("net.ipv4.tcp_congestion_control = cubic");
    expect(read("loaded")).toContain("net.netfilter.nf_conntrack_max = 16384");

    write("fallback");
    write("proc/sys/net/netfilter/nf_conntrack_max", "262144\n");
    run(linux.routerApplyScript, false);
    expect(read(conf)).not.toContain("nf_conntrack_max");
    expect(read("events")).toMatch(/system\n$/);
    rmSync(join(cwd, "fallback"));
    run(linux.routerRollbackScript, false, true, [first]);
    expect(existsSync(join(cwd, conf))).toBe(false);
  } finally {
    if (dirname(cwd) === base) rmSync(cwd, { recursive: true, force: true });
  }
}, 60000);
