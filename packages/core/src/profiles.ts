import type { OciRegionPreset, RemoteSystemSnapshot, VpsProfile, VpsProfileId } from "./types.js";

export const VPS_PROFILES: readonly VpsProfile[] = [
  {
    id: "oci-amd-micro", vendor: "oci", arch: "amd64",
    label: "OCI AMD Micro 1C1G", labelZh: "OCI AMD 微型 1 核 1 GB",
    vcpus: 1, ramMb: 1024, diskGb: 47, defaultBandwidthMbps: 50, hasOciIptablesQuirk: true,
    description: "Small boot volume and limited memory. Bound TCP buffers and log growth.",
    descriptionZh: "启动卷和内存有限，需限制 TCP 缓冲区和日志占用。"
  },
  {
    id: "oci-arm-a1-small", vendor: "oci", arch: "arm64",
    label: "OCI ARM A1 2C12G", labelZh: "OCI ARM A1 2 核 12 GB",
    vcpus: 2, ramMb: 12288, diskGb: 47, defaultBandwidthMbps: 2000, hasOciIptablesQuirk: true,
    description: "Two-core Ampere A1 for high-throughput links.",
    descriptionZh: "双核 Ampere A1，适用于高吞吐量链路。"
  },
  {
    id: "oci-arm-a1-max", vendor: "oci", arch: "arm64",
    label: "OCI ARM A1 4C24G", labelZh: "OCI ARM A1 4 核 24 GB",
    vcpus: 4, ramMb: 24576, diskGb: 47, defaultBandwidthMbps: 4000, hasOciIptablesQuirk: true,
    description: "Four-core Ampere A1 with room for large windows on long routes.",
    descriptionZh: "四核 Ampere A1，内存充足，可为长距离链路配置大窗口。"
  },
  {
    id: "generic-1g", vendor: "generic", arch: "auto",
    label: "Generic 1 GB VPS", labelZh: "通用 1 GB VPS",
    vcpus: 1, ramMb: 1024, diskGb: 25, defaultBandwidthMbps: 100, hasOciIptablesQuirk: false,
    description: "Conservative limits for memory-constrained Linux hosts.",
    descriptionZh: "适用于内存紧张的 Linux 主机，采用保守上限。"
  },
  {
    id: "generic-4g", vendor: "generic", arch: "auto",
    label: "Generic 4 GB VPS", labelZh: "通用 4 GB VPS",
    vcpus: 2, ramMb: 4096, diskGb: 60, defaultBandwidthMbps: 500, hasOciIptablesQuirk: false,
    description: "Balanced Linux host for mixed workloads.",
    descriptionZh: "资源均衡的 Linux 主机，适合混合负载。"
  },
  {
    id: "generic-8g-plus", vendor: "generic", arch: "auto",
    label: "Generic 8+ GB VPS", labelZh: "通用 8 GB 及以上 VPS",
    vcpus: 4, ramMb: 8192, diskGb: 100, defaultBandwidthMbps: 1000, hasOciIptablesQuirk: false,
    description: "Larger Linux host for busy services and fast uplinks.",
    descriptionZh: "适合繁忙服务和高速上行链路的大内存 Linux 主机。"
  }
];

// Round-trip times are illustrative. The reserved hosts are for offline examples.
function region(id: string, label: string, labelZh: string, typicalRttFromCnMs: number): OciRegionPreset {
  return { id, label, labelZh, typicalRttFromCnMs, defaultHost: id + ".example.invalid" };
}

export const OCI_REGIONS: readonly OciRegionPreset[] = [
  region("ap-seoul-1", "Seoul", "首尔", 45),
  region("ap-chuncheon-1", "Chuncheon", "春川", 55),
  region("ap-tokyo-1", "Tokyo", "东京", 65),
  region("ap-osaka-1", "Osaka", "大阪", 70),
  region("ap-singapore-1", "Singapore", "新加坡", 95),
  region("us-sanjose-1", "San Jose", "圣何塞", 165),
  region("us-phoenix-1", "Phoenix", "菲尼克斯", 185),
  region("eu-frankfurt-1", "Frankfurt", "法兰克福", 230)
];

export function getVpsProfile(id: VpsProfileId): VpsProfile {
  const profile = VPS_PROFILES.find(item => item.id === id);
  if (!profile) throw new RangeError("Unknown VPS profile");
  return profile;
}

export function inferProfileFromRemote(remote: RemoteSystemSnapshot = {}): VpsProfile {
  const arm = /^(arm64|aarch64)$/i.test(remote.arch ?? "");
  const ram = remote.ramMb;
  // Without provider metadata, recognize the two characteristic A1 sizes
  // (Linux may report slightly less usable memory than the nominal size).
  const likelyA1 = arm && ram !== undefined && ((ram >= 11000 && ram <= 12288) || (ram >= 22000 && ram <= 24576));
  if (remote.isOci ?? likelyA1) {
    if (arm || (!remote.arch && (ram ?? 0) >= 8192)) {
      return getVpsProfile((ram ?? 0) >= 18432 ? "oci-arm-a1-max" : "oci-arm-a1-small");
    }
    if (!ram || ram <= 2048) return getVpsProfile("oci-amd-micro");
  }
  if (!ram || ram <= 2560) return getVpsProfile("generic-1g");
  return getVpsProfile(ram >= 6144 ? "generic-8g-plus" : "generic-4g");
}
