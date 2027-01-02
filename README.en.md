<div align="center">

# VPS Smooth v1.0.3

**Zero-dependency Xshell-style pre-SSH prober, Oracle Cloud (OCI) / Linux VPS + OpenWrt / ImmortalWrt Side & Soft-Router bidirectional one-click tuner, lockout-safe rollback suite, and before/after comparison workbench**

[![Version](https://img.shields.io/badge/Version-v1.0.3-2563eb.svg)](https://github.com/kenxu888/vps-smooth/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Runtime Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-0-10b981.svg)](#architecture--testing)
[![Audit Rules](https://img.shields.io/badge/Audit%20Rules-26%20%C2%B7%20VPS%20%2B%20Router-6366f1.svg)](#26-built-in-vps--router-audit-rules)
[![Tests](https://img.shields.io/badge/Tests-887%20passed-2563eb.svg)](#architecture--testing)
[![Online Workbench](https://img.shields.io/badge/Live%20Workbench-GitHub%20Pages-4f46e5.svg)](https://kenxu888.github.io/vps-smooth/)

[简体中文](./README.md) · English · [User Guide (ZH)](./docs/USER_GUIDE.md) · [Live Workbench](https://kenxu888.github.io/vps-smooth/) · [Win / Mac / Linux Releases](https://github.com/kenxu888/vps-smooth/releases/latest) · [Community · LINUX DO](https://linux.do/)

</div>

---

**VPS Smooth v1.0.3** unifies pre-SSH link diagnostics and safe dual-end optimization in a single zero-runtime-dependency toolkit:

- **Xshell-Style Direct Connection, One-Click Login & Full Hardware Telemetry**: Enter `IP / Port / Username` with **SSH Agent**, **Private Key file** (including native **Browse…** OS file picker, inline guidance, and automatic quote-stripping for copied paths), or **ephemeral in-memory Password** (`SSH_ASKPASS_REQUIRE=force`, never written to disk, `localStorage`, or logs). Click **Connect** (or press `Enter`) to verify login and expand a 6-tile Liquid Glass **Device Hardware & Network Bento Panel** (OS/kernel/uptime, CPU model/cores/load, RAM/Swap & Storage/`/overlay` meters, primary NIC & negotiated link speed/duplex/driver/MTU/IP/gateway, congestion/qdisc/firewall/conntrack).
- **Three One-Click Tuning Modes**:
  1. **VPS Only** — Oracle Cloud (OCI AMD 1C1G / ARM A1 2C12G & 4C24G) and Generic Linux VPS with RAM-safe BDP buffer caps (`<= 8 MiB` on 1 GB instances to prevent OOM), BBR + `fq`, managed swap, and `journald` caps.
  2. **Side / Soft-Router Only** — Native **OpenWrt / ImmortalWrt** (Dropbear SSH + BusyBox `ash` POSIX `sh` + UCI + `fw4`/`fw3`) and Linux Gateway tuning (`rp_filter=0` asymmetric routing fix, `mtu_fix=1` MSS clamping, `nf_conntrack` table & timeout expansion, `fq_codel` AQM).
  3. **VPS + Router Bidirectional Dual-Sync** — Aligns MTU/MSS clamping, BBR/`fq`/`fq_codel` congestion & queueing, and 3-way KeepAlive (`SSH ServerAliveInterval` × `VPS tcp_keepalive_time` × `Router conntrack timeout`).
- **Mandatory Post-Tuning Intranet + Internet Verification with Auto-Rollback**: Never delivers a tuning run as successful until BOTH Intranet (LAN interface/gateway + Router/VPS SSH management) AND Internet (local multi-endpoint outbound + Router WAN + VPS outbound) pass; any failed check automatically rolls back in safe reverse order (VPS before Router).
- **Complete Post-Tuning Before/After Comparison Modal & Markdown Report**: Displays delivery status, Intranet/Internet verification cards, Score/Grade delta, **every pre-tuning issue detected with its `Resolved` / `Remaining` status**, 12 before-vs-after metrics, backup paths, one-click `.md` export/copy, and instant **One-Click Remote Rollback**.
- **OS/Browser Language Auto-Sync & Built-in `?` Guide Modal**: Automatically launches in Simplified Chinese on Chinese OS/browser environments and English elsewhere, with an in-app `?` User Guide modal and bilingual release quickstart `README.txt`.

---

## Real-World Benchmark (Oracle Cloud SJC ARM A1 4C+24G · Off-Peak)

Measured after dual-sync tuning on **Oracle Cloud San Jose (SJC) ARM A1 4C+24G + local OpenWrt side router** during off-peak hours: **`1,713.87 Mbps`** download with `163 ms` idle ping and `188 ms / 169 ms` loaded latency (minimal bufferbloat).

<div align="center">
  <img src="docs/assets/benchmark-sjc-speedtest.png" alt="Oracle Cloud SJC 4C+24G Off-Peak Speedtest Benchmark" width="340" />
</div>

> [!NOTE]
> Off-peak reference measurement on a multi-gigabit local network + Wi-Fi 7 setup. Actual throughput and latency depend on your ISP, routing path, and peak-hour congestion.

---

## Visual Preview (Volumetric Liquid Glass · Light Pearlescent & Dark Sapphire)

### 1. Light Pearlescent · Link Audit & Direct Connection (Connect Login + Private Key Guide & Native Browse Picker + 3D Score Ring)
![VPS Smooth v1.0.3 Link Audit](docs/assets/screenshot-probe-light.png)

### 2. Light Pearlescent · VPS + Side/Soft-Router Dual Connected Telemetry Panels (Live Status + CPU / RAM / `/overlay` / Negotiated Link Speed)
![VPS Smooth v1.0.3 Dual-Sync Tuning](docs/assets/screenshot-dual-light.png)

### 3. Light Pearlescent · Wide Single-VPS Hardware & Network Telemetry Panel (`4 Gbps · Full Duplex` · BBR / `fq` / Firewall)
![VPS Smooth v1.0.3 VPS Hardware Telemetry](docs/assets/screenshot-vps-specs-light.png)

### 4. Light Pearlescent · Post-Tuning Verification & Before/After Comparison Modal (Intranet/Internet Checks + Pre-Tuning Issues + `.md` Export)
![VPS Smooth v1.0.3 Post-Tuning Comparison Modal](docs/assets/screenshot-modal-light.png)

### 5. Light Pearlescent · Built-in `?` User Guide Dialog
![VPS Smooth v1.0.3 Built-in Guide](docs/assets/screenshot-help-light.png)

### 6. Light Pearlescent · Dual-Sync Alignment & Lockout-Safe Rollbackable Script Bundle
![VPS Smooth v1.0.3 Dual-Sync Alignment](docs/assets/screenshot-server-light.png)

### 7. Dark Sapphire · Multi-Node Concurrent Comparison (P50 / P95 Latency & Rank #1 Selection)
![VPS Smooth v1.0.3 Multi-Node Compare](docs/assets/screenshot-compare-dark.png)

---

## Quick Start

### Option 1: Prebuilt Zero-Runtime Binaries (Recommended for Live Probing & One-Click Tuning)
Download from [GitHub Releases](https://github.com/kenxu888/vps-smooth/releases/latest) (`win-x64.zip`, `macos-arm64.tar.gz`, `macos-x64.tar.gz`, `linux-x64.tar.gz`, or `portable.zip` + `SHA256SUMS.txt`) and launch `Start-Workbench` to open the local `127.0.0.1` loopback workbench.

### Option 2: Static Web Calculator (Zero Install)
Open [GitHub Pages Workbench](https://kenxu888.github.io/vps-smooth/) (strict CSP `connect-src 'none'`, built-in offline comparison modal walkthrough + CLI `probe.json` import).

### Option 3: CLI from Source (Node.js >= 20)
```bash
git clone https://github.com/kenxu888/vps-smooth.git
cd vps-smooth
npm ci && npm run build

node packages/cli/dist/bin.js ui
node packages/cli/dist/bin.js probe 198.51.100.10 --port 22 --count 8 --pmtu --profile oci-amd-micro
node packages/cli/dist/bin.js compare seoul=198.51.100.10:22 tokyo=198.51.100.20:22 --count 6
node packages/cli/dist/bin.js apply-ssh 198.51.100.10 --alias oci-tokyo --user ubuntu --identity ~/.ssh/oci.key
node packages/cli/dist/bin.js inspect-router root@192.168.1.1 --port 22 --identity ~/.ssh/router.key
node packages/cli/dist/bin.js tune --mode dual-sync --vps ubuntu@198.51.100.10 --router root@192.168.1.1 --vps-profile oci-amd-micro --router-profile openwrt-arm-side
node packages/cli/dist/bin.js rules
```

---

## 26 Built-in VPS & Router Audit Rules

- **Link, PMTU, SSH, OCI & Security (`VS-NET-001..005`, `VS-MTU-001..002`, `VS-SSH-001..003`, `VS-OCI-001..005`, `VS-SEC-001..003`)**: Latency, jitter, packet loss, dual-stack asymmetry, PPPoE/tunnel PMTU blackholes, slow SSH banners, Windows `ControlMaster` compatibility, 1 GB OOM buffer caps, missing swap, OCI Ubuntu `iptables -F` lockout prevention, BBR, 47 GB boot volume journal caps, and SSH hardening.
- **Side / Soft-Router & Dual-Sync (`VS-RTR-001..008`)**: OpenWrt `mtu_fix` MSS clamping, side-router `rp_filter` asymmetric drop fix, `nf_conntrack` table utilization & established TCP timeout, `pfifo_fast` bufferbloat (`fq_codel`), dual-end MTU/MSS alignment, static router LAN/Dropbear lockout protection, and dual-end congestion/queue coordination.

---

## Architecture & Testing

```bash
npm run build         # Build all 6 workspaces, static workbench & action.cjs
npm run typecheck     # Strict TypeScript check across all workspaces
npm test              # 852 unit & integration tests (incl. SSH diagnostics, host-key reset, hardware telemetry, auto-rollback & real Bash/POSIX sh tests)
npm run test:release  # 26 packaging/archive/SEA/guide tests (887 / 887 total)
npm run check:bundle  # Verify byte-for-byte deterministic packages/action/dist/action.cjs
```

## License, Community & Support

- Licensed under the [MIT License](./LICENSE) · [CONTRIBUTING.md](./CONTRIBUTING.md)
- Community Friend Link: **[LINUX DO](https://linux.do/)**

<details>
<summary>☕ Support the Author (Optional · WeChat Pay)</summary>
<br/>
<p align="center">This project is 100% free and open source under the MIT License. If VPS Smooth helped speed up your VPS or router, a GitHub Star ⭐ is already awesome — and buying the author a coffee is always appreciated!</p>
<div align="center">
  <img src="docs/assets/sponsor-wechat.png" alt="WeChat Sponsor QR" width="240" />
</div>
</details>
