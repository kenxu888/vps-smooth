import { isIP } from "node:net";

function integerInRange(name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function validatePort(port: number): number {
  return integerInRange("port", port, 1, 65535);
}

export function validateCount(count: number): number {
  return integerInRange("count", count, 1, 30);
}

export function validateTimeoutMs(timeoutMs: number): number {
  return integerInRange("timeoutMs", timeoutMs, 200, 30000);
}

export function validateIntervalMs(intervalMs: number): number {
  return integerInRange("intervalMs", intervalMs, 0, 30000);
}

export function validateHost(host: string): string {
  // Exclude zone identifiers, which isIP accepts but which can contain shell syntax.
  if (typeof host !== "string" || !host || host.length > 254 || /[^A-Za-z0-9.:[\]-]/.test(host)) {
    throw new TypeError("Invalid host");
  }
  if (host.startsWith("[") && host.endsWith("]")) {
    const address = host.slice(1, -1);
    if (isIP(address) !== 6) throw new TypeError("Invalid bracketed IPv6 host");
    return address.toLowerCase();
  }
  if (isIP(host)) return host.toLowerCase();

  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  const labels = name.split(".");
  // Avoid legacy address spellings such as dotted octal, hex or a single integer.
  if (name.length > 253 || labels.every(label => /^(?:\d+|0x[\da-f]+)$/i.test(label)) ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
    throw new TypeError("Invalid host");
  }
  return host.toLowerCase();
}

export function validateAddress(address: string, family: 4 | 6): string {
  const ip = validateHost(address);
  if ((family !== 4 && family !== 6) || isIP(ip) !== family) {
    throw new TypeError("Expected an IP address matching the requested family");
  }
  return ip;
}

export interface TargetSpec {
  host: string;
  port: number;
  label?: string;
}

export function parseTargetSpec(input: string): TargetSpec {
  if (typeof input !== "string") throw new TypeError("Invalid target");
  const equal = input.indexOf("=");
  const label = equal < 0 ? undefined : input.slice(0, equal);
  if (label !== undefined && !/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,63}$/u.test(label)) {
    throw new TypeError("Invalid target label");
  }
  const target = input.slice(equal + 1);
  // An unbracketed IPv6 literal always consumes the entire target.
  const colon = isIP(target) === 6 ? -1 : target.indexOf(":", target.indexOf("]") + 1);
  const host = validateHost(colon < 0 ? target : target.slice(0, colon));
  const portText = colon < 0 ? "22" : target.slice(colon + 1);
  if (!/^\d{1,5}$/.test(portText)) throw new TypeError("Invalid port");
  const port = validatePort(Number(portText));
  return label === undefined ? { host, port } : { host, port, label };
}
