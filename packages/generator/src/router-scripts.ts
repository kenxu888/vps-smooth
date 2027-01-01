import { getRouterProfile, type Locale, type RouterPlan, type RouterUciChange, type SysctlParam } from "@vps-smooth/core";
import { GENERATOR_VERSION, singleLine, translate } from "./format.js";
import { shQuote } from "./sanitize.js";

export interface RouterOptions {
  locale?: Locale;
}

// A serialized plan is input to a root script. Accept only the router planner's
// settings, including the nested IPv4 and netfilter keys absent from VPS plans.
const routerSettings = new Map<string, RegExp>([
  ["net.ipv4.conf.all.rp_filter", /^0$/],
  ["net.ipv4.conf.default.rp_filter", /^0$/],
  ["net.ipv4.conf.all.accept_redirects", /^0$/],
  ["net.ipv4.conf.default.accept_redirects", /^0$/],
  ["net.netfilter.nf_conntrack_max", /^(65536|131072)$/],
  ["net.netfilter.nf_conntrack_tcp_timeout_established", /^[1-9]\d{0,8}$/],
  ["net.core.default_qdisc", /^(fq_codel|cake|fq)$/],
  ["net.ipv4.tcp_congestion_control", /^bbr$/],
  ["net.ipv4.tcp_mtu_probing", /^1$/]
]);

function routerEntry({ key, value }: SysctlParam): string {
  if (typeof value !== "string" || !routerSettings.get(key)?.test(value)) {
    throw new TypeError("Invalid router sysctl entry");
  }
  return key + " = " + value;
}

export function generateRouterSysctlConf(plan: RouterPlan, options: RouterOptions = {}): string {
  const t = translate(options.locale);
  const profile = getRouterProfile(plan.profile.id);
  const ram = plan.snapshot.ramMb;
  const mb = ram && Number.isFinite(ram) && ram > 0 ? ram : profile.defaultRamMb;
  const boundaries = options.locale === "zh" ? plan.safeBoundariesZh : plan.safeBoundaries;
  return [
    `# VPS Smooth v${GENERATOR_VERSION} · /etc/sysctl.d/99-vps-smooth-router.conf`,
    `# ${t(profile.label, profile.labelZh)} (${profile.id}) · ${t("Role", "角色")} ${profile.role} · RAM ${mb} MiB`,
    ...boundaries.map(line => "# " + singleLine(line)),
    "",
    ...plan.sysctl.map(routerEntry)
  ].join("\n") + "\n";
}

function preamble(locale?: Locale): string {
  const t = translate(locale);
  return `#!/bin/sh
set -eu
umask 077

die() { echo "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die ${shQuote(t("Run as root.", "请以 root 身份运行。"))}
BACKUP_ROOT=/etc/vps-smooth-backup
SYSCTL=/etc/sysctl.d/99-vps-smooth-router.conf
FIREWALL=/etc/config/firewall
NETWORK=/etc/config/network
[ ! -L "$BACKUP_ROOT" ] || die "Unexpected backup directory link."
mkdir -p "$BACKUP_ROOT"
chmod 700 "$BACKUP_ROOT"
if command -v flock >/dev/null 2>&1; then
  exec 9>"$BACKUP_ROOT/.lock"
  flock -n 9 || die "VPS Smooth is already running."
fi

check_file() {
  [ ! -L "$1" ] && { [ ! -e "$1" ] || [ -f "$1" ]; } || die "Unexpected file type at $1"
}

reload_sysctl() {
  sysctl -p "$SYSCTL" || {
    sysctl --help 2>&1 | grep -q -e '--system' || die "Cannot load router sysctl settings."
    sysctl --system
  }
}`;
}

const reloadFirewall = "[ -x /etc/init.d/firewall ] && /etc/init.d/firewall reload || true";
const reloadNetwork = `if [ -x /etc/init.d/packet_steering ]; then
    /etc/init.d/packet_steering reload || true
  else
    [ -x /etc/init.d/network ] && /etc/init.d/network reload || true
  fi`;

// Never substitute an arbitrary section, option or value into shell syntax.
function uciPackage({ section, option, value }: RouterUciChange): "firewall" | "network" {
  if (value === "1") {
    if (section === "firewall.@defaults[0]" && option === "mtu_fix") return "firewall";
    if (section === "network.globals" && option === "packet_steering") return "network";
  }
  throw new TypeError("Unsupported router UCI change");
}

function applyUci(plan: RouterPlan): string {
  const packages = new Set(plan.uciChanges.map(uciPackage));
  const commands: string[] = [];
  if (packages.has("firewall")) commands.push(`if [ -f "$BACKUP_DIR/firewall" ] && uci -q get 'firewall.@defaults[0]' >/dev/null; then
  uci set firewall.@defaults[0].mtu_fix='1'
  uci commit firewall
  ${reloadFirewall}
fi`);
  if (packages.has("network")) commands.push(`if [ -f "$BACKUP_DIR/network" ] && uci -q get network.globals >/dev/null; then
  uci set network.globals.packet_steering='1'
  uci commit network
  ${reloadNetwork}
fi`);
  return commands.length ? "\n# Disable glob expansion for anonymous UCI section indices.\nset -f\n" + commands.join("\n") + "\n" : "";
}

export function generateRouterApplyScript(plan: RouterPlan, options: RouterOptions = {}): string {
  const t = translate(options.locale);
  // Some dash builds corrupt multibyte characters in literal here-documents.
  const conf = generateRouterSysctlConf(plan, options).replaceAll("'", "'\\''");
  return `${preamble(options.locale)}

TS=$(date -u +%Y%m%dT%H%M%SZ)-$$
BACKUP_DIR="$BACKUP_ROOT/$TS"
[ ! -d "$BACKUP_ROOT/latest" ] || [ -L "$BACKUP_ROOT/latest" ] || die "Unexpected latest backup directory."
mkdir "$BACKUP_DIR"
check_file "$SYSCTL"
if [ -f "$SYSCTL" ]; then
  cp -p "$SYSCTL" "$BACKUP_DIR/sysctl.conf"
else
  : > "$BACKUP_DIR/sysctl.conf.absent"
fi

save_uci() {
  check_file "$2"
  if [ -f "$2" ]; then
    pending=$(uci changes "$1") || die "Cannot check UCI changes."
    [ -z "$pending" ] || die "Review pending UCI changes before applying."
    cp -p "$2" "$BACKUP_DIR/$1"
  fi
}
if command -v uci >/dev/null 2>&1; then
  save_uci firewall "$FIREWALL"
  save_uci network "$NETWORK"
fi

# Keep unsupported settings out of the persistent file as well as the live kernel.
: > "$BACKUP_DIR/sysctl.runtime"
printf '%s' '${conf}' |
while IFS= read -r line; do
  key=\${line%% *}
  case "$key" in
    ''|'#') printf '%s\\n' "$line"; continue ;;
    net.ipv4.tcp_congestion_control)
      modprobe tcp_bbr 2>/dev/null || true
      if ! grep -qw bbr /proc/sys/net/ipv4/tcp_available_congestion_control 2>/dev/null; then
        echo "BBR unavailable." >&2
        continue
      fi ;;
    net.netfilter.nf_conntrack_*)
      [ -f /proc/sys/net/netfilter/nf_conntrack_max ] || continue ;;
  esac
  if ! previous=$(sysctl -n "$key" 2>/dev/null); then
    echo "Skipping unavailable sysctl $key" >&2
    continue
  fi
  if [ "$key" = net.netfilter.nf_conntrack_max ] && [ "$previous" -gt "\${line##* }" ]; then
    continue
  fi
  printf '%s = %s\\n' "$key" "$previous" >> "$BACKUP_DIR/sysctl.runtime"
  printf '%s\\n' "$line"
done > "$BACKUP_DIR/sysctl.new"

mkdir -p /etc/sysctl.d
: > "$BACKUP_DIR/ready"
ln -sfn "$BACKUP_DIR" "$BACKUP_ROOT/latest"
echo "VPS_SMOOTH_BACKUP_DIR=$BACKUP_DIR"
mv -f "$BACKUP_DIR/sysctl.new" "$SYSCTL"
reload_sysctl
${applyUci(plan)}
echo ${shQuote(t(
    "Router settings applied. Keep this session open and verify a second SSH connection.",
    "已应用路由器设置。请保持当前会话，在第二个终端验证 SSH 连接。"
  ))}
echo "sh router-rollback.sh $BACKUP_DIR"
`;
}

export function generateRouterRollbackScript(_plan: RouterPlan, options: RouterOptions = {}): string {
  const t = translate(options.locale);
  return `${preamble(options.locale)}

BACKUP_DIR=$(CDPATH= cd -P "\${1:-$BACKUP_ROOT/latest}" && pwd -P) || die "Missing router backup."
[ "\${BACKUP_DIR%/*}" = "$BACKUP_ROOT" ] && [ -f "$BACKUP_DIR/ready" ] &&
  [ -f "$BACKUP_DIR/sysctl.runtime" ] || die "Invalid or incomplete router backup."

restore_file() {
  cp -p "$1" "$BACKUP_DIR/restore.tmp"
  mv -f "$BACKUP_DIR/restore.tmp" "$2"
}
check_file "$SYSCTL"
check_file "$BACKUP_DIR/restore.tmp"
check_file "$BACKUP_DIR/sysctl.conf"
check_file "$BACKUP_DIR/sysctl.runtime"
check_file "$BACKUP_DIR/firewall"
check_file "$BACKUP_DIR/network"
if [ -f "$BACKUP_DIR/firewall" ]; then check_file "$FIREWALL"; fi
if [ -f "$BACKUP_DIR/network" ]; then check_file "$NETWORK"; fi

if [ -f "$BACKUP_DIR/sysctl.conf" ]; then
  restore_file "$BACKUP_DIR/sysctl.conf" "$SYSCTL"
elif [ -f "$BACKUP_DIR/sysctl.conf.absent" ]; then
  rm -f "$SYSCTL"
else
  die "Missing router sysctl backup."
fi
if [ -f "$BACKUP_DIR/firewall" ]; then
  restore_file "$BACKUP_DIR/firewall" "$FIREWALL"
  ${reloadFirewall}
fi
if [ -f "$BACKUP_DIR/network" ]; then
  restore_file "$BACKUP_DIR/network" "$NETWORK"
  ${reloadNetwork}
fi

if [ -f "$SYSCTL" ]; then reload_sysctl; fi
if [ -s "$BACKUP_DIR/sysctl.runtime" ]; then
  sysctl -p "$BACKUP_DIR/sysctl.runtime"
fi
echo ${shQuote(t(
    "Router backup restored. Verify SSH and forwarding before disconnecting.",
    "已恢复路由器备份。断开连接前请验证 SSH 和转发功能。"
  ))}
`;
}
