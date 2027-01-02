import { isIP } from "node:net";
import {
  evaluateConnectivityVerification, type ConnectivityCheckItem, type ConnectivityVerificationReport, type TuningMode
} from "@vps-smooth/core";
import { measureConnection } from "./socket.js";
import { runSshCommand, type SshConnectionInput, type SshProcessRunner } from "./ssh-auth.js";
import { validateHost, validatePort, validateTimeoutMs } from "./validate.js";

export interface InternetEndpoint {
  host: string;
  port: number;
  label?: string;
}

export const DEFAULT_INTERNET_ENDPOINTS: readonly InternetEndpoint[] = [
  { host: "223.5.5.5", port: 53, label: "AliDNS 223.5.5.5:53" },
  { host: "119.29.29.29", port: 53, label: "DNSPod 119.29.29.29:53" },
  { host: "1.1.1.1", port: 53, label: "Cloudflare 1.1.1.1:53" },
  { host: "8.8.8.8", port: 53, label: "Google DNS 8.8.8.8:53" }
];

type TcpResult = { ok: boolean; latencyMs?: number; error?: string };
export type TcpReachabilityCheck = (host: string, port: number, timeoutMs: number) => Promise<TcpResult>;

export interface PostTuningVerifyOptions {
  mode: TuningMode;
  vpsConn?: SshConnectionInput;
  routerConn?: SshConnectionInput;
  /** Per SSH command (and capped at 5000 ms for local TCP checks), 200–30000 ms. Defaults to 15000. */
  timeoutMs?: number;
  localInternetEndpoints?: readonly InternetEndpoint[];
  tcpCheck?: TcpReachabilityCheck;
  runSsh?: typeof runSshCommand;
  sshRunner?: SshProcessRunner;
}

const routeCheck = String.raw`echo SSH_OK=1
default_route=0
if ip route show default 2>/dev/null | grep -Eq '^default([[:space:]]|$)' ||
   route -n 2>/dev/null | awk '$1 == "0.0.0.0" && $3 == "0.0.0.0" {found=1} END {exit !found}'; then
  default_route=1
fi
echo "DEFAULT_ROUTE_OK=$default_route"`;

/** POSIX sh, including OpenWrt's BusyBox ash. */
export const ROUTER_CONNECTIVITY_CHECK_SCRIPT = String.raw`${routeCheck}
lan_ip=$(uci -q get network.lan.ipaddr 2>/dev/null | awk 'NR == 1 {split($1,a,"/"); print a[1]}')
if [ -z "$lan_ip" ]; then
  lan_ip=$(ip -4 addr show 2>/dev/null | awk '$1 == "inet" && $NF ~ /^(br-lan|lan)$/ {split($2,a,"/"); print a[1]; exit}')
fi
lan_ok=1
if [ -n "$lan_ip" ]; then
  lan_detail='LAN address configured'
elif ip link show 2>/dev/null | grep -Eq '^[0-9]+: (br-lan|lan)[:@]'; then
  lan_detail='LAN interface present'
elif { ip route show 2>/dev/null; ip route show table local dev lo 2>/dev/null; route -n 2>/dev/null; } |
     grep -Eq '^(10\.|127\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)|[[:space:]](br-lan|lan|lo)([[:space:]]|$)'; then
  lan_detail='Local route present'
else
  lan_ok=0
  lan_detail='No LAN address, interface or local route'
fi
printf 'LAN_IP=%s\nLAN_OK=%s\nLAN_DETAIL=%s\n' "$lan_ip" "$lan_ok" "$lan_detail"
wan=
if ping -c 1 -W 3 223.5.5.5 >/dev/null 2>&1; then wan='ICMP 223.5.5.5'
elif nc -z -w 3 223.5.5.5 53 >/dev/null 2>&1; then wan='TCP 223.5.5.5:53'
elif ping -c 1 -W 3 119.29.29.29 >/dev/null 2>&1; then wan='ICMP 119.29.29.29'
elif ping -c 1 -W 3 1.1.1.1 >/dev/null 2>&1; then wan='ICMP 1.1.1.1'
elif nc -z -w 3 1.1.1.1 53 >/dev/null 2>&1; then wan='TCP 1.1.1.1:53'
elif ping -c 1 -W 3 8.8.8.8 >/dev/null 2>&1; then wan='ICMP 8.8.8.8'
fi
if [ -n "$wan" ]; then
  printf 'WAN_OK=1\nWAN_DETAIL=%s\n' "$wan"
else
  printf 'WAN_OK=0\nWAN_DETAIL=No public endpoint reached\n'
fi
`;

export const VPS_CONNECTIVITY_CHECK_SCRIPT = String.raw`${routeCheck}
internal=1
if { ss -lntp 2>/dev/null; netstat -lntp 2>/dev/null; } | grep -q sshd; then
  internal_detail='SSH listener present'
elif ip addr show dev lo 2>/dev/null | grep -Eq 'inet 127\.|inet6 ::1/'; then
  internal_detail='Loopback present'
elif [ "$default_route" = 1 ]; then
  internal_detail='Default route present'
else
  internal=0
  internal_detail='No SSH listener, loopback or default route'
fi
printf 'INTERNAL_OK=%s\nINTERNAL_DETAIL=%s\n' "$internal" "$internal_detail"
outbound=
if ping -c 1 -W 3 1.1.1.1 >/dev/null 2>&1; then outbound='ICMP 1.1.1.1'
elif nc -z -w 3 1.1.1.1 53 >/dev/null 2>&1; then outbound='TCP 1.1.1.1:53'
elif ping -c 1 -W 3 8.8.8.8 >/dev/null 2>&1; then outbound='ICMP 8.8.8.8'
elif nc -z -w 3 8.8.8.8 53 >/dev/null 2>&1; then outbound='TCP 8.8.8.8:53'
elif ping -c 1 -W 3 223.5.5.5 >/dev/null 2>&1; then outbound='ICMP 223.5.5.5'
elif curl -sS --connect-timeout 3 -o /dev/null https://1.1.1.1 >/dev/null 2>&1; then outbound='HTTPS 1.1.1.1'
fi
if [ -n "$outbound" ]; then
  printf 'OUTBOUND_OK=1\nOUTBOUND_DETAIL=%s\n' "$outbound"
else
  printf 'OUTBOUND_OK=0\nOUTBOUND_DETAIL=No public endpoint reached\n'
fi
`;

export function parseKeyValueOutput(stdout: string): Record<string, string> {
  const fields: Record<string, string> = Object.create(null);
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line.trim());
    if (match) fields[match[1]!] = match[2]!.trim();
  }
  return fields;
}

async function firstReachable<T extends TcpResult>(attempts: Promise<T>[]): Promise<T | undefined> {
  try {
    return await Promise.any(attempts.map(async attempt => {
      const result = await attempt;
      if (result.ok !== true) throw new Error("TCP connection failed");
      return result;
    }));
  } catch {
    // Includes an empty endpoint list. Never forward errors from injected checks.
    return undefined;
  }
}

export async function defaultTcpCheck(host: string, port: number, timeoutMs: number): Promise<TcpResult> {
  const address = validateHost(host);
  validatePort(port);
  validateTimeoutMs(timeoutMs);
  function connect(family: 4 | 6) {
    return measureConnection<TcpResult>(
      address, port, family, timeoutMs,
      ({ tcpConnectMs, finish }) => finish({ ok: true, latencyMs: tcpConnectMs }),
      error => ({ ok: false, error })
    );
  }
  const family = isIP(address);
  if (family === 4 || family === 6) return connect(family);
  // Socket.connect resolves names within measureConnection's deadline. A host
  // can resolve to both families with only one of them actually reachable.
  return await firstReachable([connect(4), connect(6)]) ?? { ok: false, error: "unreachable" };
}

function endpointName(endpoint: InternetEndpoint, options: PostTuningVerifyOptions): string | undefined {
  const { host, port, label } = endpoint;
  const address = isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`;
  // A custom display label must not reproduce SSH secrets or URL credentials.
  return [label?.trim(), address].find(name => name && /^[\p{L}\p{N} ._:#\[\]()+-]{1,260}$/u.test(name) &&
    ![options.routerConn, options.vpsConn].some(conn => conn?.password && name.includes(conn.password)));
}

async function checkLocalInternet(options: PostTuningVerifyOptions, timeoutMs: number): Promise<ConnectivityCheckItem> {
  const endpoints = options.localInternetEndpoints ?? DEFAULT_INTERNET_ENDPOINTS;
  const tcpCheck = options.tcpCheck ?? defaultTcpCheck;
  const winner = await firstReachable(endpoints.map(async endpoint => {
    const result = await tcpCheck(endpoint.host, endpoint.port, timeoutMs);
    return { ...result, endpoint };
  }));
  const check = {
    id: "local-internet-outbound", scope: "internet", target: "local",
    label: "Local PC Internet access", labelZh: "本机外网连接"
  } as const;
  if (!winner) {
    return {
      ...check, passed: false,
      detail: "No Internet endpoint accepted a TCP connection.", detailZh: "本机未能与任何外网端点建立 TCP 连接。"
    };
  }
  const name = endpointName(winner.endpoint, options);
  return {
    ...check, passed: true, latencyMs: winner.latencyMs,
    detail: name ? `Connected to ${name}.` : "Outbound TCP connection succeeded.",
    detailZh: name ? `本机已连接至 ${name}。` : "本机 TCP 出站连接成功。"
  };
}

const sshFailure = { detail: "SSH command failed.", detailZh: "SSH 命令执行失败。" };

function intranetDetail(fields: Record<string, string> | undefined, router: boolean, passed: boolean) {
  if (!fields) return sshFailure;
  if (fields.SSH_OK !== "1") return { detail: "SSH access was not confirmed.", detailZh: "未能确认 SSH 管理连接。" };
  if (router) {
    return {
      detail: passed ? "SSH and LAN connectivity confirmed." : "SSH succeeded but the LAN check failed.",
      detailZh: passed ? "SSH 和局域网连接正常。" : "SSH 连接成功，但局域网检查失败。"
    };
  }
  return {
    detail: passed ? "SSH and internal connectivity confirmed." : "SSH succeeded but internal connectivity failed.",
    detailZh: passed ? "SSH 和内部网络连接正常。" : "SSH 连接成功，但内部网络检查失败。"
  };
}

async function checkRemote(
  target: "router" | "vps", conn: SshConnectionInput, options: PostTuningVerifyOptions, timeoutMs: number
): Promise<ConnectivityCheckItem[]> {
  const router = target === "router";
  const { runSsh = runSshCommand, sshRunner } = options;
  const stdin = router ? ROUTER_CONNECTIVITY_CHECK_SCRIPT : VPS_CONNECTIVITY_CHECK_SCRIPT;
  const start = performance.now();
  let fields: Record<string, string> | undefined;
  let latencyMs: number;
  try {
    const result = await runSsh(conn, "sh -s", { stdin, timeoutMs, runner: sshRunner });
    latencyMs = result.durationMs;
    if (result.ok === true) fields = parseKeyValueOutput(result.stdout);
  } catch {
    // Process errors can contain the command, credentials and remote output.
    latencyMs = performance.now() - start;
  }

  const internal = fields?.SSH_OK === "1" && fields[router ? "LAN_OK" : "INTERNAL_OK"] === "1";
  const outbound = fields?.[router ? "WAN_OK" : "OUTBOUND_OK"] === "1";
  // Only copy known probe descriptions. Remote banners and diagnostics are untrusted.
  const description = fields?.[router ? "WAN_DETAIL" : "OUTBOUND_DETAIL"];
  const known = description === "HTTPS 1.1.1.1" || DEFAULT_INTERNET_ENDPOINTS.some(({ host, port }) =>
    description === `ICMP ${host}` || description === `TCP ${host}:${port}`);
  const via = known ? ` (${description})` : "";
  const outboundDetail = !fields ? sshFailure : {
    detail: outbound ? `Public endpoint reached${via}.` : "Outbound Internet access failed.",
    detailZh: outbound ? `已连通公网端点${via}。` : "外网出站连接失败。"
  };
  return [
    {
      id: router ? "router-lan-ssh" : "vps-ssh-internal", scope: "intranet", target, latencyMs,
      label: router ? "Router LAN and SSH" : "VPS SSH and internal network",
      labelZh: router ? "路由器局域网与 SSH" : "VPS SSH 与内部网络", passed: internal,
      ...intranetDetail(fields, router, internal)
    },
    {
      id: router ? "router-wan-outbound" : "vps-external-outbound", scope: "internet", target, latencyMs,
      label: router ? "Router WAN access" : "VPS outbound Internet access",
      labelZh: router ? "路由器外网连接" : "VPS 外网出站连接", passed: outbound, ...outboundDetail
    }
  ];
}

export async function verifyPostTuningConnectivity(
  options: PostTuningVerifyOptions
): Promise<ConnectivityVerificationReport> {
  const { mode, routerConn, vpsConn } = options;
  const timeoutMs = validateTimeoutMs(options.timeoutMs ?? 15000);
  const localTimeoutMs = Math.min(timeoutMs, 5000);
  const [local, router, vps] = await Promise.all([
    checkLocalInternet(options, localTimeoutMs),
    mode !== "vps-only" && routerConn ? checkRemote("router", routerConn, options, timeoutMs) : [],
    mode !== "router-only" && vpsConn ? checkRemote("vps", vpsConn, options, timeoutMs) : []
  ]);
  return evaluateConnectivityVerification([local, ...router, ...vps]);
}
