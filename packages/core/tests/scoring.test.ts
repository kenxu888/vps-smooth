import { describe, expect, it } from "vitest";
import {
  choosePreferredFamily, computeBdpBytes, computeStackStats, getVpsProfile, inferProfileFromRemote,
  OCI_REGIONS, VPS_PROFILES, type TcpProbeSample
} from "../src/index.js";

function samples(...values: (number | null)[]): TcpProbeSample[] {
  return values.map((rttMs, seq) => rttMs === null ? { seq, ok: false, error: "timeout" } : { seq, ok: true, rttMs });
}

describe("stack statistics", () => {
  it("uses exact nearest ranks and computes jitter before sorting, across failures", () => {
    const input = samples(40, 10, null, 50, 20, 30);
    const stats = computeStackStats(4, input, "203.0.113.3");
    expect(stats).toMatchObject({
      family: 4, address: "203.0.113.3", sent: 6, received: 5, lossRate: 1 / 6,
      minMs: 10, maxMs: 50, meanMs: 30, p50Ms: 30, p95Ms: 50, jitterMs: 27.5
    });
    expect(stats.samples).toEqual(samples(40, 10, null, 50, 20, 30));
    expect(computeStackStats(6, samples(...Array.from({ length: 20 }, (_, i) => 20 - i))))
      .toMatchObject({ p50Ms: 10, p95Ms: 19, jitterMs: 1, meanMs: 10.5 });
  });

  it("keeps an empty sample set separate from total loss", () => {
    expect(computeStackStats(4, [])).toMatchObject({ sent: 0, received: 0, lossRate: 0 });
    const down = computeStackStats(6, samples(null, null));
    expect(down.lossRate).toBe(1);
    for (const key of ["minMs", "maxMs", "p50Ms", "p95Ms", "meanMs", "jitterMs"] as const) {
      expect(down[key]).toBeUndefined();
    }
    expect(choosePreferredFamily(undefined, down)).toBe("none");
    expect(choosePreferredFamily()).toBe("none");
  });

  it("handles one timing, a zero-duration connect and missing or invalid timings", () => {
    expect(computeStackStats(6, samples(0))).toMatchObject({ p50Ms: 0, p95Ms: 0, jitterMs: 0, lossRate: 0 });
    const stats = computeStackStats(4, [
      { seq: 0, ok: true }, ...samples(NaN, -3, Infinity, 0.125), { seq: 5, ok: false, rttMs: 1000 }
    ]);
    expect(stats).toMatchObject({ received: 5, lossRate: 1 / 6, meanMs: 0.125, jitterMs: 0, maxMs: 0.125 });
  });

  it("prioritizes reachability, then loss, P95, P50 and IPv4 on a tie", () => {
    const v4 = computeStackStats(4, samples(80, 80, 120));
    const v6 = computeStackStats(6, samples(60, 70, 120));
    expect(choosePreferredFamily(v4)).toBe(4);
    expect(choosePreferredFamily(computeStackStats(4, samples(null)), v6)).toBe(6);
    expect(choosePreferredFamily(v4, computeStackStats(6, samples(1, 1, null)))).toBe(4);
    expect(choosePreferredFamily(computeStackStats(4, samples(null, 1)), v6)).toBe(6);
    expect(choosePreferredFamily(v4, v6)).toBe(6);
    expect(choosePreferredFamily(v4, computeStackStats(6, samples(85, 90, 100)))).toBe(6);
    expect(choosePreferredFamily(v4, computeStackStats(6, samples(1, 1, 130)))).toBe(4);
    expect(choosePreferredFamily(v4, computeStackStats(6, v4.samples))).toBe(4);
  });

  it("uses decimal link rates and millisecond RTTs without premature rounding", () => {
    expect(computeBdpBytes(1000, 180)).toBe(22_500_000);
    expect(computeBdpBytes(2.5, 0.5)).toBe(156.25);
    for (const bad of [0, -1, NaN, Infinity]) {
      expect(computeBdpBytes(bad, 50)).toBe(0);
      expect(computeBdpBytes(50, bad)).toBe(0);
    }
  });
});

describe("profiles and regions", () => {
  it("provides all six profiles and eight distinct reserved region presets", () => {
    expect(new Set(VPS_PROFILES.map(p => p.id)).size).toBe(6);
    expect(getVpsProfile("oci-amd-micro")).toMatchObject({
      ramMb: 1024, diskGb: 47, vcpus: 1, arch: "amd64", defaultBandwidthMbps: 50, hasOciIptablesQuirk: true
    });
    expect(new Set(OCI_REGIONS.map(region => region.id)).size).toBe(8);
    for (const region of OCI_REGIONS) {
      expect(region.defaultHost).toMatch(/\.example\.invalid$/);
      expect(region.typicalRttFromCnMs).toBeGreaterThan(0);
      expect(region.labelZh).toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it.each([
    [{ isOci: true, arch: "x86_64", ramMb: 953 }, "oci-amd-micro"],
    [{ isOci: true, arch: "aarch64", ramMb: 11950 }, "oci-arm-a1-small"],
    [{ isOci: true, arch: "arm64", ramMb: 24576 }, "oci-arm-a1-max"],
    [{ arch: "aarch64", ramMb: 23200 }, "oci-arm-a1-max"],
    [{ arch: "arm64", isOci: false, ramMb: 12288 }, "generic-8g-plus"],
    [{ arch: "amd64", ramMb: 1024 }, "generic-1g"],
    [{ ramMb: 3800 }, "generic-4g"],
    [{ ramMb: 8000 }, "generic-8g-plus"]
  ] as const)("infers a profile for %o", (remote, id) => {
    expect(inferProfileFromRemote(remote).id).toBe(id);
  });
});
