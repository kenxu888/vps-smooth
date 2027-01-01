// These static POSIX fragments also run under BusyBox ash. Keep explicit command
// separators so the VPS probe can still travel as a single line of SSH argv.
export const systemStats = String.raw`
export LC_ALL=C;
cpu_from_proc() {
  tr -d '\000' 2>/dev/null < /proc/cpuinfo | awk '/^(model name|Hardware|Model|system type)[ \t]*:/ {
    sub(/^[^:]*:[ \t]*/,""); gsub(/\t/," "); if (NF) {print; exit}
  }';
};
board_model() {
  tr -d '\000' 2>/dev/null < "$1" | awk 'NF {print; exit}';
};
cores=$(nproc 2>/dev/null || awk '/^processor[ \t]*:/ {n++} END {if (n) print n}' /proc/cpuinfo 2>/dev/null);
printf 'CPU_CORES=%s\n' "$cores";
awk 'NF>=3 {printf "LOAD_AVG=%s, %s, %s\n",$1,$2,$3; exit}' /proc/loadavg 2>/dev/null;
awk 'NF {split($1,a,"[.]"); print "UPTIME_SEC=" a[1]; exit}' /proc/uptime 2>/dev/null;
awk '
  /^MemTotal:/ {total=$2; haveTotal=1; printf "RAM_MB=%.0f\n",$2/1024};
  /^MemAvailable:/ {avail=$2; haveAvail=1};
  /^MemFree:/ {free=$2; haveFree=1};
  /^Buffers:/ {buffers=$2};
  /^Cached:/ {cache=$2};
  /^SwapTotal:/ {swap=$2; haveSwap=1};
  /^SwapFree:/ {swapFree=$2; haveSwapFree=1};
  END {
    if (haveTotal && (haveAvail || haveFree)) {
      used=total-(haveAvail ? avail : free+buffers+cache);
      printf "RAM_USED_MB=%.0f\n",(used>0 ? used : 0)/1024
    };
    if (haveSwap && haveSwapFree) {
      used=swap-swapFree;
      printf "SWAP_USED_MB=%.0f\n",(used>0 ? used : 0)/1024
    };
  }' /proc/meminfo 2>/dev/null;
if pidof dropbear >/dev/null 2>&1; then daemon=dropbear;
elif pidof sshd >/dev/null 2>&1; then daemon=openssh;
elif command -v dropbear >/dev/null 2>&1; then daemon=dropbear;
elif command -v sshd >/dev/null 2>&1; then daemon=openssh;
else daemon=unknown;
fi;
echo "SSH_DAEMON=$daemon"`;

// Prefer the kernel's rendered IPv4 route. Decode the little-endian gateway
// from procfs on small systems without ip. Keep the gateway and device paired.
export const defaultRoute = String.raw`
valid_iface() {
  case "$1" in ''|[!a-zA-Z0-9_]*|*[!a-zA-Z0-9_.:-]*) return 1 ;; *) return 0 ;; esac;
};
ipv4() {
  ip -4 addr show dev "$1" scope global 2>/dev/null |
    awk '$1=="inet" {split($2,a,"/"); print a[1]; exit}';
};
route_pair=$(ip route show default 2>/dev/null | awk '
  $1=="default" {
    dev=via=""; metric=0;
    for (i=2;i<NF;i++) {
      if ($i=="dev") dev=$(i+1);
      if ($i=="via") via=$(i+1);
      if ($i=="metric") metric=$(i+1)+0
    };
    if (dev && (!iface || metric<best)) {iface=dev; gateway=via; best=metric}
  }
  END {if (iface) print iface,gateway}');
if [ -z "$route_pair" ]; then
  route_pair=$(awk '
    function byte(h) {
      return 16*(index(hex,substr(h,1,1))-1)+index(hex,substr(h,2,1))-1
    }
    $2=="00000000" && (NF<8 || $8=="00000000") && (!iface || $7+0<best) {
      iface=$1; gw=toupper($3); best=$7+0
    }
    END {
      hex="0123456789ABCDEF";
      if (length(gw)==8 && gw!="00000000" && gw !~ /[^0-9A-F]/)
        gateway=byte(substr(gw,7,2)) "." byte(substr(gw,5,2)) "." byte(substr(gw,3,2)) "." byte(gw);
      if (iface) print iface,gateway
    }' /proc/net/route 2>/dev/null);
fi;
iface=${"$"}{route_pair%% *};
gateway_ip=${"$"}{route_pair#* }`;

// The logical interface owns the addresses. A bridge's physical member
// supplies the link settings when available.
export const linkStats = String.raw`
printf 'NET_IFACE=%s\n' "$iface";
awk '/^[0-9]+$/ && (($1>=1 && $1<65535) || $1==100000 || $1==200000 || $1==400000) {
  print "LINK_SPEED_MBPS=" $1; exit
}' "/sys/class/net/$link/speed" 2>/dev/null;
awk 'tolower($1) ~ /^(full|half)$/ {print "LINK_DUPLEX=" tolower($1); exit}' "/sys/class/net/$link/duplex" 2>/dev/null;
awk '$1=="up" || $1=="down" {print "LINK_STATE=" $1; exit}' "/sys/class/net/$link/operstate" 2>/dev/null;
driver=$(readlink "/sys/class/net/$link/device/driver" 2>/dev/null);
if [ -n "$driver" ]; then printf 'NIC_DRIVER=%s\n' "${"$"}{driver##*/}"; fi`;

export const firewallFallback = String.raw`
elif command -v nft >/dev/null 2>&1; then firewall=nftables;
elif command -v iptables >/dev/null 2>&1; then firewall=iptables;
else firewall=none;
fi;
echo "FIREWALL_BACKEND=$firewall"`;
