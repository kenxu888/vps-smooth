import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { analyzeLinkAndPlan, createSimulatedProbe } from "@vps-smooth/core";
import { generateOptimizationBundle } from "../src/index.js";

// Run unprivileged in a new package-local directory. Only allow file utilities on PATH,
// redirect system paths into the fixture, and replace all service/kernel commands.
const sandbox = `
set -euo pipefail
tools=$PATH
PATH=
for utility in cat chmod cp cut date grep install mkdir mktemp rm rmdir sed stat tail; do
  eval "$utility() { PATH=\\$tools command $utility \\"\\$@\\"; }"
done
id() { echo 0; }
modprobe() { return 1; }
sysctl() {
  case "$1" in
    -n) echo 10 ;;
    -p) cp "$2" runtime-restored ;;
    --system) echo sysctl >> events ;;
  esac
}
systemctl() { echo "$*" >> events; }
getent() { echo 'operator:x:1000:1000::./home:/bin/sh'; }
ssh-keygen() { [[ -e valid-key ]]; }
sshd() {
  if [[ "$1" == -T ]]; then
    [[ "$3" == user=operator ]] || return 1
    echo 'pubkeyauthentication yes'
    echo 'authorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2'
    cat auth-policy
    return
  fi
  echo validate >> events
  [[ ! -e invalid-sshd ]]
}
fallocate() { return 1; }
dd() { echo allocated >> events; [[ ! -e disk-full ]]; }
mkswap() { :; }
swapon() {
  if [[ "$1" == --show* ]]; then cat active-swap; else echo "$1" > active-swap; fi
}
swapoff() { [[ ! -e swap-busy ]] && : > active-swap; }
iptables-save() { cat rules; }
netfilter-persistent() { echo "$*" >> events; }
iptables() {
  local op=$1
  shift 2
  case "$op" in
    -S) cat rules ;;
    -C) grep -Fx -- "-A INPUT $*" rules >/dev/null ;;
    -I) shift; echo "-A INPUT $*" > inserted
        cat rules >> inserted; cp inserted rules ;;
    *) return 1 ;;
  esac
}
# Model the latest link on filesystems without symlink support.
ln() { echo "$2" > "$3"; }
realpath() {
  if [[ "$3" == */latest ]]; then cat "$3"; else echo "$3"; fi
}
`;

const available = spawnSync("sh", ["-c", "command -v bash && install --version && stat --version"]).status === 0;

it.skipIf(!available)("applies twice and recovers safely from SSH validation and swapoff failures in Bash", () => {
  const base = fileURLToPath(new URL("../.vps-smooth-tmp", import.meta.url));
  mkdirSync(base, { recursive: true });
  const cwd = mkdtempSync(join(base, "script-test-"));
  const read = (name: string) => readFileSync(join(cwd, name), "utf8");
  function write(name: string, value = "") {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  }
  function run(script: string, args: string[] = [], success = true) {
    const local = script.replace(/\/(etc|var|proc|run|usr|dev\/zram0|swapfile-vps-smooth)\b/g, "./$1");
    const result = spawnSync("sh", ["-c", 'bash --noprofile --norc -s -- "$@"', "test", ...args], {
      input: sandbox + local, cwd, encoding: "utf8", timeout: 15000
    });
    expect(result.status, result.stderr).toBe(success ? 0 : 1);
    return result.stderr;
  }

  const plan = analyzeLinkAndPlan(createSimulatedProbe({ port: 2222 }), {
    profileId: "oci-amd-micro", openPorts: [443], sshUser: "operator"
  });
  const { applyScript, rollbackScript } = generateOptimizationBundle(plan, { hardenSsh: true });
  const ssh = "etc/ssh/sshd_config.d/99-vps-smooth.conf";
  const conf = "etc/sysctl.d/99-vps-smooth.conf";
  const journal = "etc/systemd/journald.conf.d/99-vps-smooth.conf";
  const originalRules = "-A INPUT -j REJECT\n-A INPUT -p tcp --dport 2222 -j ACCEPT\n";
  const fstab = "existing entry # vps-smooth-managed\n";
  try {
    write(ssh, "UseDNS yes\n");
    write(conf, "vm.swappiness = 10\n");
    write("etc/fstab", fstab);
    write("run/systemd/system/active");
    write("active-swap");
    write("rules", originalRules);
    write("home/.ssh/authorized_keys");
    run(applyScript);
    const first = read("var/backups/vps-smooth/latest").trim();
    expect(read(first + "/iptables.rules")).toBe(originalRules);
    expect(read(ssh)).not.toContain("PasswordAuthentication no");
    expect(read(conf)).not.toContain("tcp_congestion_control = bbr");
    expect(read(journal)).toContain("SystemMaxUse=128M");
    expect(read("events")).toContain("validate\nreload ssh");
    const rules = read("rules");
    expect(rules.indexOf("--dport 2222")).toBeLessThan(rules.indexOf("-j REJECT"));
    expect(rules).toContain("ESTABLISHED,RELATED");
    expect(rules).toContain("--dport 443");

    write("home/.ssh/authorized_keys", "fixture");
    write("valid-key");
    write("auth-policy", "authenticationmethods publickey,password\n");
    run(applyScript);
    expect(read(ssh)).not.toContain("PasswordAuthentication no");
    write("auth-policy", "authenticationmethods any\n");
    write("proc/sys/net/ipv4/tcp_available_congestion_control", "cubic bbr\n");
    run(applyScript);
    expect(read(ssh)).toContain("Match User operator\n    PasswordAuthentication no");
    expect(read(conf)).toContain("tcp_congestion_control = bbr");
    expect(read("rules")).toBe(rules);
    expect(read("etc/fstab").match(/swapfile-vps-smooth/g)).toHaveLength(1);
    expect(read("events").match(/allocated/g)).toHaveLength(1);

    run(rollbackScript);
    expect(read(ssh)).not.toContain("PasswordAuthentication no");
    expect(read("active-swap")).toContain("swapfile-vps-smooth");
    write("swap-busy");
    run(rollbackScript, [first], false);
    expect(existsSync(join(cwd, "swapfile-vps-smooth"))).toBe(true);
    rmSync(join(cwd, "swap-busy"));
    run(rollbackScript, [first]);
    run(rollbackScript, [first]);
    expect(read("active-swap")).toBe("");
    expect(existsSync(join(cwd, "swapfile-vps-smooth"))).toBe(false);
    expect(read("etc/fstab")).toBe(fstab);
    expect(read("rules")).toBe(rules);
    expect(read("runtime-restored")).toContain("vm.swappiness = 10");
    expect(read(conf)).toBe("vm.swappiness = 10\n");
    expect(existsSync(join(cwd, journal))).toBe(false);

    write("invalid-sshd");
    write("events");
    expect(run(applyScript, [], false)).toContain("sshd -t failed");
    expect(read(ssh)).toBe("UseDNS yes\n");
    expect(read("events")).not.toContain("reload ssh");
    rmSync(join(cwd, "invalid-sshd"));
    run(rollbackScript);

    write("disk-full");
    expect(run(applyScript, [], false)).toContain("Cannot allocate swap space");
    expect(existsSync(join(cwd, "swapfile-vps-smooth"))).toBe(false);
    expect(read("etc/fstab")).toBe(fstab);
  } finally {
    if (dirname(cwd) === base) rmSync(cwd, { recursive: true, force: true });
  }
}, 60000);
