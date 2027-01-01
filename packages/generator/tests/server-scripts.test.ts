import { describe, expect, it } from "vitest";
import { analyzeLinkAndPlan, auditSysctlText, createSimulatedProbe } from "@vps-smooth/core";
import {
  generateApplyScript, generateAuditPlanMarkdown, generateRollbackScript, generateSysctlConf
} from "../src/index.js";

function micro() {
  return analyzeLinkAndPlan(createSimulatedProbe({
    port: 2222, rttMs: 215, remote: { ramMb: 1024, sshPort: 2200, hasIptablesReject: true }
  }), { profileId: "oci-amd-micro", bandwidthMbps: 2000, openPorts: [443, 80, 2200, 443] });
}

describe("server optimization", () => {
  it("keeps the 1C1G kernel window under 8 MiB and limits journal and swap growth", () => {
    const plan = micro();
    const conf = generateSysctlConf(plan);
    expect(conf).toMatch(/VPS Smooth v1\.0\.1 .* \d{4}-\d\d-\d\d UTC/);
    expect(conf).toContain("OCI AMD Micro 1C1G (oci-amd-micro) · RAM cap 1024 MiB");
    expect(conf).toContain("RTT 215 ms · BDP 51.26 MiB");
    expect(conf).toContain("net.core.rmem_max = 8388608");
    expect(conf).toContain("net.ipv4.tcp_wmem = 4096 16384 8388608");
    expect(auditSysctlText(conf, plan.profile.id)).toEqual([]);
    const apply = generateApplyScript(plan);
    expect(apply).toContain(conf);
    expect(apply).toContain("modprobe tcp_bbr 2>/dev/null || true");
    expect(apply.indexOf("/proc/sys/net/ipv4/tcp_available_congestion_control")).toBeLessThan(
      apply.indexOf('install -D -m 0644 "$BACKUP_DIR/sysctl.new"')
    );
    expect(apply).toContain("sysctl --system");
    expect(apply).toContain("SystemMaxUse=128M");
    expect(apply).toContain("systemctl restart systemd-journald");
    expect(apply).toContain("zram-generator");
    expect(apply).toContain("swapon --show");
    expect(apply).toContain("fallocate -l 2048M");
    expect(apply).toContain("dd if=/dev/zero");
    expect(apply).toContain('chmod 600 "$SWAP"');
    expect(apply).toContain('mkswap "$SWAP" || ! swapon "$SWAP"');
    expect(apply).toContain("/swapfile-vps-smooth none swap sw 0 0 # vps-smooth-managed");
    expect(apply).toContain("swapfile.created");
  });

  it("uses the A1 4C24G window without new swap or unnecessary firewall rules", () => {
    const plan = analyzeLinkAndPlan(createSimulatedProbe({
      rttMs: 220, remote: { ramMb: 24576, hasIptablesReject: false }
    }), { profileId: "oci-arm-a1-max" });
    const apply = generateApplyScript(plan);
    expect(apply).toContain("net.core.wmem_max = 67108864");
    expect(apply).toContain("SystemMaxUse=256M");
    expect(apply).not.toMatch(/swapfile-vps-smooth|mkswap|zram-generator|iptables -I/);
    expect(auditSysctlText(generateSysctlConf(plan), plan.profile.id)).toEqual([]);
  });

  it("opens active SSH and established traffic before extra ports, even when the client uses a different port", () => {
    const plan = micro();
    const apply = generateApplyScript(plan);
    expect(apply).toContain("SSH_PORT=2200\n");
    expect(apply).toContain("iptables -C INPUT");
    expect(apply).toContain("iptables -I INPUT 1");
    expect(apply).toContain("REJECT|DROP");
    expect(apply.match(/^\s+ensure_accept .+$/gm)?.map(line => line.trim())).toEqual([
      'ensure_accept -p tcp --dport "$SSH_PORT"', "ensure_accept -m conntrack --ctstate ESTABLISHED,RELATED",
      "ensure_accept -p tcp --dport 443", "ensure_accept -p tcp --dport 80"
    ]);
    expect(apply).toContain("netfilter-persistent save");
    expect(generateApplyScript(plan, { applyFirewall: false })).not.toContain("iptables -I");
    plan.firewall.isOciUbuntuQuirk = false;
    expect(generateApplyScript(plan)).toContain("iptables -I");
    plan.firewall.openPorts.push(1.5);
    expect(() => generateApplyScript(plan)).toThrow();
  });

  it("only requests password hardening after checking the target account's keys", () => {
    const plan = micro();
    expect(generateApplyScript(plan)).not.toContain("PasswordAuthentication no");
    const apply = generateApplyScript(plan, { hardenSsh: true });
    expect(apply).toContain("UseDNS no\nGSSAPIAuthentication no\nClientAliveInterval 30\nClientAliveCountMax 3");
    expect(apply).toContain("getent passwd 'ubuntu'");
    expect(apply).toMatch(/authorized_keys[\s\S]+-s "\$keys"[\s\S]+ssh-keygen -l[\s\S]+PasswordAuthentication no/);
    expect(apply).toContain('if ! sshd -t; then\n  restore_file "$SSHD" "$BACKUP_DIR/sshd.conf"');
    expect(apply).toContain("second SSH terminal");
  });

  it("backs up each drop-in and restores the selected snapshot without replacing firewall rules", () => {
    const plan = micro();
    const apply = generateApplyScript(plan);
    const rollback = generateRollbackScript(plan);
    for (const script of [apply, rollback]) {
      expect(script.startsWith("#!/usr/bin/env bash\nset -euo pipefail\n")).toBe(true);
      expect(script).toContain('[ "$(id -u)" -eq 0 ]');
      expect(script).toContain("/var/backups/vps-smooth");
      expect(script).toContain("sshd -t");
      expect(script.indexOf("sshd -t")).toBeLessThan(script.indexOf("systemctl reload ssh"));
      expect(script).not.toMatch(/\r|ip6?tables\s+(-F|--flush)|ufw .*reset|iptables-restore/);
    }
    for (const name of ["SYSCTL", "JOURNAL", "SSHD"]) {
      expect(apply).toContain('save_file "$' + name + '"');
      expect(rollback).toContain('restore_file "$' + name + '"');
    }
    expect(apply).toContain('ln -sfn "$BACKUP_DIR" "$BACKUP_ROOT/latest"');
    expect(apply).toContain('iptables-save > "$BACKUP_DIR/iptables.rules"');
    expect(rollback).toContain('${1:-$BACKUP_ROOT/latest}');
    expect(rollback).toContain("iptables.rules");
    expect(rollback).toContain('sysctl -p "$BACKUP_DIR/sysctl.runtime"');
    expect(rollback).toMatch(/swapfile\.created[\s\S]+swapoff "\$SWAP"[\s\S]+rm -f -- "\$SWAP"/);
    expect(rollback).toContain("# vps-smooth-managed");
    expect(rollback).toContain("/etc/fstab");
  });

  it("localizes the parameter rationale and verification instructions", () => {
    const plan = micro();
    const report = generateAuditPlanMarkdown(plan, { locale: "zh" });
    expect(report).toContain("链路质量");
    expect(report).toContain("PMTU 1500");
    expect(report).toContain("BDP 51.26 MiB");
    for (const p of plan.sysctl) {
      expect(report).toContain(p.key + " = " + p.value);
      expect(report).toContain(p.reasonZh);
    }
    expect(report).toContain("sudo ./apply.sh");
    expect(report).toContain("sudo sshd -t");
    expect(report).toContain("sudo ./rollback.sh");
  });

  it("rejects a malformed sysctl value before it can terminate the script's literal here-document", () => {
    const plan = micro();
    plan.sysctl[0]!.value = "fq\nVPS_SYSCTL\nexit";
    expect(() => generateApplyScript(plan)).toThrow();
  });
});
