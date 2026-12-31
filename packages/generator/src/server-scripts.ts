import { getVpsProfile, type Locale, type OptimizationPlan } from "@vps-smooth/core";
import { destructiveFirewallCommand, firewallChanges } from "./firewall.js";
import { GENERATOR_VERSION, ramLimit, singleLine, translate } from "./format.js";
import { positiveInteger, sanitizePort, sanitizeUser, shQuote } from "./sanitize.js";
import { generateSysctlConf } from "./sysctl.js";

export { generateAuditPlanMarkdown } from "./audit-plan.js";

export interface ApplyOptions {
  locale?: Locale;
  hardenSsh?: boolean;
  applyFirewall?: boolean;
}

function preamble(locale?: Locale): string {
  const t = translate(locale);
  return `#!/usr/bin/env bash
set -euo pipefail
umask 077

die() { echo "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die ${shQuote(t("Run as root.", "请以 root 身份运行。"))}

BACKUP_ROOT=/var/backups/vps-smooth
SYSCTL=/etc/sysctl.d/99-vps-smooth.conf
JOURNAL=/etc/systemd/journald.conf.d/99-vps-smooth.conf
SSHD=/etc/ssh/sshd_config.d/99-vps-smooth.conf
mkdir -p "$BACKUP_ROOT"
if command -v flock >/dev/null; then
  exec 9>"$BACKUP_ROOT/.lock"
  flock -n 9 || die "VPS Smooth is already running."
fi

save_file() {
  if [[ -f "$1" && ! -L "$1" ]]; then
    cp -p -- "$1" "$2"
  elif [[ ! -e "$1" && ! -L "$1" ]]; then
    : > "$2.absent"
  else
    die "Unexpected file type at $1"
  fi
}

restore_file() {
  if [[ -f "$2" ]]; then
    cp -p --remove-destination -- "$2" "$1"
  elif [[ -f "$2.absent" ]]; then
    rm -f -- "$1"
  else
    die "Missing backup for $1"
  fi
}

systemd_active() {
  [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null
}

restart_journal() {
  if systemd_active; then
    systemctl restart systemd-journald
  fi
}`;
}

// Both directions keep the previously active drop-in until the new one validates.
function validateAndReload(previous: string): string {
  return `if ! sshd -t; then
  restore_file "$SSHD" "${previous}"
  die "sshd -t failed. Restored the previous drop-in without reloading."
fi
if systemd_active; then
  systemctl reload ssh || systemctl reload sshd
else
  service ssh reload || service sshd reload
fi`;
}

function backup(plan: OptimizationPlan, options: ApplyOptions): string {
  const t = translate(options.locale);
  const profile = getVpsProfile(plan.profile.id);
  return `TS=$(date -u +%Y%m%dT%H%M%SZ)-$$
BACKUP_DIR="$BACKUP_ROOT/$TS"
SSH_PORT=${sanitizePort(plan.firewall.sshPort)}
mkdir "$BACKUP_DIR"
cat > "$BACKUP_DIR/metadata" <<'VPS_METADATA'
VPS Smooth v${GENERATOR_VERSION}
${t("Profile", "配置")} ${singleLine(t(profile.label, profile.labelZh))} (${profile.id})
RAM ${ramLimit(plan)} MiB
VPS_METADATA
echo "${t("Active SSH port", "当前 SSH 端口")} $SSH_PORT" >> "$BACKUP_DIR/metadata"
echo "${t("Backup directory", "备份目录")} $BACKUP_DIR" >> "$BACKUP_DIR/metadata"
cat "$BACKUP_DIR/metadata"
echo ${shQuote(t("Keep this SSH session open.", "请保持当前 SSH 会话。"))}

save_file "$SYSCTL" "$BACKUP_DIR/sysctl.conf"
save_file "$JOURNAL" "$BACKUP_DIR/journald.conf"
save_file "$SSHD" "$BACKUP_DIR/sshd.conf"
if command -v iptables-save >/dev/null; then
  iptables-save > "$BACKUP_DIR/iptables.rules"
fi

# Save live values too. Removing a drop-in alone leaves unconfigured keys unchanged.
cat > "$BACKUP_DIR/sysctl.new" <<'VPS_SYSCTL'
${generateSysctlConf(plan, options)}VPS_SYSCTL
while read -r key op rest; do
  if [[ "$key" != "#" && "$op" == "=" ]] && value=$(sysctl -n "$key" 2>/dev/null); then
    printf '%s = %s\\n' "$key" "$value"
  fi
done < "$BACKUP_DIR/sysctl.new" > "$BACKUP_DIR/sysctl.runtime"
: > "$BACKUP_DIR/ready"
ln -sfn "$BACKUP_DIR" "$BACKUP_ROOT/latest"`;
}

function firewallRules(plan: OptimizationPlan, options: ApplyOptions): string {
  const { enabled, extra } = firewallChanges(plan.firewall, options.applyFirewall);
  if (!enabled) return "";

  return `# An existing ACCEPT below a terminal rule is ineffective. Normalize iptables -S output.
ensure_accept() {
  if ! iptables -C INPUT "$@" -j ACCEPT 2>/dev/null ||
     ! iptables -S INPUT | sed -E '/ -j (REJECT|DROP)( |$)/,$d; s/ -m tcp / /; s/RELATED,ESTABLISHED/ESTABLISHED,RELATED/' |
       grep -Fx -- "-A INPUT $* -j ACCEPT" >/dev/null; then
    iptables -I INPUT 1 "$@" -j ACCEPT
  fi
}
if command -v iptables >/dev/null; then
  ensure_accept -p tcp --dport "$SSH_PORT"
  ensure_accept -m conntrack --ctstate ESTABLISHED,RELATED
${extra.map(port => `  ensure_accept -p tcp --dport ${port}\n`).join("")}  if command -v netfilter-persistent >/dev/null; then
    netfilter-persistent save
  fi
else
  echo "iptables unavailable. Check TCP port $SSH_PORT and OCI ingress manually." >&2
fi`;
}

function tuneKernel(plan: OptimizationPlan): string {
  return `modprobe tcp_bbr 2>/dev/null || true
if ! grep -qw bbr /proc/sys/net/ipv4/tcp_available_congestion_control 2>/dev/null; then
  echo "BBR unavailable. Keeping the current congestion control." >&2
  sed -i '/^net\\.ipv4\\.tcp_congestion_control = bbr$/d' "$BACKUP_DIR/sysctl.new"
fi
install -D -m 0644 "$BACKUP_DIR/sysctl.new" "$SYSCTL"
sysctl --system

cat > "$BACKUP_DIR/journald.new" <<'VPS_JOURNAL'
[Journal]
SystemMaxUse=${positiveInteger(plan.memory.journalMaxUseMb)}M
VPS_JOURNAL
install -D -m 0644 "$BACKUP_DIR/journald.new" "$JOURNAL"
restart_journal`;
}

const swapPath = "/swapfile-vps-smooth";
const fstabLine = swapPath + " none swap sw 0 0 # vps-smooth-managed";

function createSwap(plan: OptimizationPlan): string {
  if (!plan.memory.enableSwapfile) return "";
  const mb = positiveInteger(plan.memory.swapfileMb);
  return `SWAP=${swapPath}
if ! active=$(swapon --show=NAME --noheadings --raw); then
  echo "Cannot inspect swap. Skipping swap creation." >&2
elif [[ -z "$active" && ! -e "$SWAP" && ! -L "$SWAP" && -f /etc/fstab && ! -L /etc/fstab ]] &&
     ! grep -Eq '^[[:space:]]*${swapPath}[[:space:]]' /etc/fstab; then
  (set -C; : > "$SWAP")
  stat -c '%d:%i' "$SWAP" > "$BACKUP_DIR/swapfile.created"
  chmod 600 "$SWAP"
  if ! fallocate -l ${mb}M "$SWAP" 2>/dev/null &&
     ! dd if=/dev/zero of="$SWAP" bs=1M count=${mb} status=none; then
    rm -f -- "$SWAP" "$BACKUP_DIR/swapfile.created"
    die "Cannot allocate swap space."
  fi
  if ! mkswap "$SWAP" || ! swapon "$SWAP"; then
    rm -f -- "$SWAP" "$BACKUP_DIR/swapfile.created"
    die "Cannot activate the new swap file."
  fi
  if [[ -s /etc/fstab && -n "$(tail -c 1 /etc/fstab)" ]]; then
    printf '\\n' >> /etc/fstab
  fi
  : > "$BACKUP_DIR/fstab.added"
  printf '%s\\n' '${fstabLine}' >> /etc/fstab
fi`;
}

function checkZram(plan: OptimizationPlan): string {
  if (!plan.memory.enableZram) return "";
  return `if [[ -b /dev/zram0 ]]; then
  echo "Existing zram detected. Leaving it unchanged."
elif command -v zram-generator >/dev/null || [[ -x /usr/lib/systemd/system-generators/zram-generator ]]; then
  echo "Optional zram-generator setting for [zram0] is zram-size = ${positiveInteger(plan.memory.zramMb)}."
else
  echo "Optional zram-generator unavailable. Skipping zram."
fi`;
}

function configureSsh(plan: OptimizationPlan, options: ApplyOptions): string {
  const { sshClient: ssh } = plan;
  const user = sanitizeUser(ssh.user);
  const hardening = options.hardenSsh ? `
# An unrelated account's key must never trigger password hardening.
login_home=$(getent passwd ${shQuote(user)} | cut -d: -f6) || login_home=
keys="$login_home/.ssh/authorized_keys"
if [[ -n "$login_home" && -s "$keys" ]] &&
   ssh-keygen -l -f "$keys" >/dev/null 2>&1 &&
   policy=$(sshd -T -C ${shQuote("user=" + user)}) &&
   grep -Fxq 'pubkeyauthentication yes' <<< "$policy" &&
   grep -Eq '^authorizedkeysfile (.* )?(%h/)?[.]ssh/authorized_keys( |$)' <<< "$policy" &&
   grep -Eq '^authenticationmethods (.* )?(any|publickey)( |$)' <<< "$policy"; then
  # Restrict the policy to the checked account. Other users may rely on passwords.
  echo 'Match User ${user}' >> "$BACKUP_DIR/sshd.new"
  echo '    PasswordAuthentication no' >> "$BACKUP_DIR/sshd.new"
else
  echo "Cannot confirm key-only access from authorized_keys and SSH policy. Skipping password hardening." >&2
fi` : "";

  return `cat > "$BACKUP_DIR/sshd.new" <<'VPS_SSHD'
UseDNS no
GSSAPIAuthentication no
ClientAliveInterval ${positiveInteger(ssh.serverAliveInterval, 60)}
ClientAliveCountMax ${positiveInteger(ssh.serverAliveCountMax)}
VPS_SSHD${hardening}
install -D -m 0644 "$BACKUP_DIR/sshd.new" "$SSHD"
${validateAndReload("$BACKUP_DIR/sshd.conf")}`;
}

export function generateApplyScript(plan: OptimizationPlan, options: ApplyOptions = {}): string {
  const t = translate(options.locale);
  const script = [
    preamble(options.locale), backup(plan, options), firewallRules(plan, options),
    tuneKernel(plan), createSwap(plan), checkZram(plan), configureSsh(plan, options),
    `echo 'sysctl net.ipv4.tcp_congestion_control net.core.default_qdisc'
echo ${shQuote(t(
      "Keep this SSH session open and test a second SSH terminal before disconnecting.",
      "保持当前 SSH 会话，在第二个终端测试 SSH，确认成功后再断开。"
    ))}
echo "sudo ./rollback.sh $BACKUP_DIR"`
  ].filter(Boolean).join("\n\n") + "\n";
  if (destructiveFirewallCommand(script)) throw new Error("Unsafe firewall command in generated script");
  return script;
}

function removeManagedSwap(): string {
  return `SWAP=${swapPath}
if [[ -f "$BACKUP_DIR/swapfile.created" ]]; then
  if [[ -e "$SWAP" || -L "$SWAP" ]]; then
    [[ -f "$SWAP" && ! -L "$SWAP" && "$(stat -c '%d:%i' "$SWAP")" == "$(cat "$BACKUP_DIR/swapfile.created")" ]] ||
      die "Swap file changed since apply. Review manually."
    active=$(swapon --show=NAME --noheadings --raw)
    if grep -Fxq "$SWAP" <<< "$active"; then
      swapoff "$SWAP"
    fi
    rm -f -- "$SWAP"
  fi
  if [[ -f "$BACKUP_DIR/fstab.added" ]]; then
    sed -i '\\|^${fstabLine}$|d' /etc/fstab
    rm -f -- "$BACKUP_DIR/fstab.added"
  fi
  rm -f -- "$BACKUP_DIR/swapfile.created"
fi`;
}

export function generateRollbackScript(_plan: OptimizationPlan, options: { locale?: Locale } = {}): string {
  const t = translate(options.locale);
  return `${preamble(options.locale)}

BACKUP_DIR=$(realpath -e -- "\${1:-$BACKUP_ROOT/latest}")
[[ -d "$BACKUP_DIR" && -f "$BACKUP_DIR/ready" && -f "$BACKUP_DIR/metadata" ]] ||
  die "Missing or incomplete VPS Smooth backup."
cat "$BACKUP_DIR/metadata"

# Restore SSH first so an unrelated service failure cannot block access recovery.
current=$(mktemp -d "$BACKUP_DIR/rollback.XXXXXXXX")
save_file "$SSHD" "$current/sshd.conf"
restore_file "$SSHD" "$BACKUP_DIR/sshd.conf"
${validateAndReload("$current/sshd.conf")}
rm -f -- "$current/sshd.conf" "$current/sshd.conf.absent"
rmdir "$current"

restore_file "$SYSCTL" "$BACKUP_DIR/sysctl.conf"
sysctl --system
if [[ -s "$BACKUP_DIR/sysctl.runtime" ]]; then
  sysctl -p "$BACKUP_DIR/sysctl.runtime"
fi

restore_file "$JOURNAL" "$BACKUP_DIR/journald.conf"
restart_journal

${removeManagedSwap()}

echo ${shQuote(t(
    "Keep this session open and test a second SSH connection. Review the iptables snapshot manually if present.",
    "保持当前会话并测试第二个 SSH 连接。如有 iptables 快照，请手动检查。"
  ))}
echo "$BACKUP_DIR/iptables.rules"
`;
}
