/** Use positive token grammars. SSH also interprets patterns, escapes and percent expansions. */
function token(value: string, pattern: RegExp, field: string): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new TypeError("Invalid SSH " + field);
  }
  return value;
}

const name = /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;
const ipv6 = /^[a-fA-F0-9.]*:[a-fA-F0-9.]*:[a-fA-F0-9.:]*$/;

export function sanitizeAlias(value: string): string {
  // Core can turn a leading non-ASCII label or a leading IPv6 colon into a dash.
  return token(value.startsWith("-") ? "vps" + value : value, name, "host alias");
}

export function sanitizeHost(value: string): string {
  if (value.startsWith("[") && value.endsWith("]")) {
    return token(value.slice(1, -1), ipv6, "IPv6 address");
  }
  return token(value, value.includes(":") ? ipv6 : name, "host name");
}

export function sanitizeUser(value: string): string {
  return token(value, name, "user");
}

export function positiveInteger(value: number, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new RangeError("Expected an integer between 1 and " + max);
  }
  return value;
}

export function sanitizePort(value: number): number {
  return positiveInteger(value, 65535);
}

/** Accept comma-separated [user@]host[:port] hops, including bracketed IPv6. */
export function sanitizeProxyJump(value: string): string {
  for (const hop of value.split(",")) {
    const parts = /^(?:([^@]+)@)?(\[[^\]]+\]|[^:]+)(?::([0-9]{1,5}))?$/.exec(hop);
    if (!parts) throw new TypeError("Invalid SSH ProxyJump");
    if (parts[1]) sanitizeUser(parts[1]);
    sanitizeHost(parts[2]!);
    if (parts[3]) sanitizePort(Number(parts[3]));
  }
  return value;
}

/** Quote one literal shell argument. Never interpolate arbitrary text as shell syntax. */
export function shQuote(value: string): string {
  if (/[\u0000\r\n]/.test(value)) throw new TypeError("Expected a single-line shell argument");
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
