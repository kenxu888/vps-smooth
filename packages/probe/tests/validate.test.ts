import { describe, expect, it } from "vitest";
import {
  parseTargetSpec, validateCount, validateHost, validateIntervalMs, validatePort, validateTimeoutMs
} from "../src/index.js";

describe("host and target validation", () => {
  it.each([
    ["localhost", "localhost"], ["Node-1.Example.ORG", "node-1.example.org"],
    ["A.Example.", "a.example."], ["198.51.100.10", "198.51.100.10"],
    ["[2001:DB8::1]", "2001:db8::1"], ["::1", "::1"], ["::ffff:127.0.0.1", "::ffff:127.0.0.1"]
  ])("normalizes %s", (input, expected) => expect(validateHost(input)).toBe(expected));

  it("rejects option injection, shell syntax, whitespace and malformed addresses", () => {
    for (const host of [
      "", "-oProxyCommand=echo", "-n", "host; rm -rf", "a|b", "a&b", "a\0b", "a\nb", "a\r",
      "host\n", " host", "host ", "h\tost", "x$(id)", "a@b", "x/y", "a_b", "host:22",
      "bad.-name", "a-.b", ".a", "a..b", "a".repeat(64), "abc.".repeat(64),
      "[host]", "[127.0.0.1]", "[::1", "::1]", "fe80::1%eth0", "foo::bar",
      "256.0.0.1", "127.0.0.01", "127.1", "0x7f000001", "2130706433", "127.0.0.1."
    ]) expect(() => validateHost(host)).toThrow();
  });

  it("distinguishes IPv6 literals from explicit ports and keeps the label", () => {
    expect(parseTargetSpec("Node.example")).toEqual({ host: "node.example", port: 22 });
    expect(parseTargetSpec("localhost:2222")).toEqual({ host: "localhost", port: 2222 });
    expect(parseTargetSpec("seoul=198.51.100.10:22")).toEqual({ label: "seoul", host: "198.51.100.10", port: 22 });
    expect(parseTargetSpec("2001:db8::22")).toEqual({ host: "2001:db8::22", port: 22 });
    expect(parseTargetSpec("[::1]")).toEqual({ host: "::1", port: 22 });
    expect(parseTargetSpec("首尔=[::1]:5522")).toEqual({ label: "首尔", host: "::1", port: 5522 });
  });

  it("rejects ambiguous or unsafe target specs", () => {
    for (const spec of [
      "host:", "host:+22", "host:2.2", "host:0", "host:65536", "host:1e3", "host: 22",
      "host:22:23", "[::1]:", "[::1]oops", "x==host", "=host", "x=", "a b=host",
      "-oProxyCommand=echo", "host;true:22", "bad=host:22\n", "host:-1"
    ]) expect(() => parseTargetSpec(spec)).toThrow();
  });
});

describe("bounded integers", () => {
  it.each([
    [validatePort, 1, 65535], [validateCount, 1, 30],
    [validateTimeoutMs, 200, 30000], [validateIntervalMs, 0, 30000]
  ] as const)("enforces the bounds of %s", (validate, min, max) => {
    expect(validate(min)).toBe(min);
    expect(validate(max)).toBe(max);
    for (const invalid of [min - 1, max + 1, min + 0.5, NaN, Infinity, String(min) as unknown as number]) {
      expect(() => validate(invalid)).toThrow(RangeError);
    }
  });
});
