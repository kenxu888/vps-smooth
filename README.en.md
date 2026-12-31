<div align="center">

# VPS Smooth

**Zero-dependency pre-SSH network prober, Oracle Cloud (OCI) & Linux VPS adaptive BDP/BBR/MTU tuner, tailored `~/.ssh/config` & rollbackable script generator, and Liquid Glass workbench**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Runtime Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-0-10b981.svg)](#architecture--testing)
[![Audit Rules](https://img.shields.io/badge/Audit%20Rules-18%20%C2%B7%20OCI%20Safe-6366f1.svg)](#18-built-in-audit-rules)
[![Tests](https://img.shields.io/badge/Tests-440%20passed-2563eb.svg)](#architecture--testing)
[![Online Workbench](https://img.shields.io/badge/Live%20Workbench-GitHub%20Pages-4f46e5.svg)](https://kenxu888.github.io/vps-smooth/)

[简体中文](./README.md) · English · [Live Workbench](https://kenxu888.github.io/vps-smooth/) · [Win / Mac / Linux Releases](https://github.com/kenxu888/vps-smooth/releases/latest) · [Community · LINUX DO](https://linux.do/)

</div>

---

**VPS Smooth** reverses the blind "run a mystery tuning script after SSH login" workflow: **before opening an SSH session**, it measures your real local network path to the target Oracle Cloud (OCI) or Linux VPS (multi-sample TCP RTT, jitter, packet loss, IPv4 vs IPv6 dual-stack comparison, pre-auth SSH banner latency, and cross-platform Path MTU), calculates RAM-safe **BDP** (`Bandwidth × RTT`) kernel buffers, and generates a tailored **`~/.ssh/config`** block plus **idempotent, backup-first, lockout-safe `apply.sh` & `rollback.sh`** server scripts (never running `iptables -F`, always checking `sshd -t`, and bounding 1 GB OCI AMD Micro socket buffers at `<= 8 MiB` to prevent OOM).

---

## Visual Preview (iOS 27 Volumetric Liquid Glass · Light Pearlescent & Dark Sapphire)

### 1. Light Pearlescent · Link Audit (Live Probe + 3D Score Ring + RTT Sparkline & IPv4/IPv6 Dual-Stack Bars)
![VPS Smooth Link Audit](docs/assets/screenshot-probe-light.png)

### 2. Light Pearlescent · OCI Server Tuning (6-Profile `3×2` Bento Grid + Lockout-Safe Badge + `apply.sh` / `rollback.sh`)
![VPS Smooth Server Tuning](docs/assets/screenshot-server-light.png)

### 3. Light Pearlescent · Tailored SSH Client Config (Windows / macOS / Linux Adaptation & Rationale Cards)
![VPS Smooth SSH Client Config](docs/assets/screenshot-ssh-light.png)

### 4. Dark Sapphire · Multi-Node Concurrent Comparison (Multi-Region Latency Chart & Rank #1 Selection)
![VPS Smooth Multi-Node Compare](docs/assets/screenshot-compare-dark.png)

---

## Quick Start

### Option 1: Prebuilt Zero-Runtime Binaries (Recommended for Live Probing)
Download from [GitHub Releases](https://github.com/kenxu888/vps-smooth/releases/latest) (`win-x64.zip`, `macos-arm64.tar.gz`, `macos-x64.tar.gz`, `linux-x64.tar.gz`, or `portable.zip` + `SHA256SUMS.txt`) and launch `Start-Workbench` to open the local loopback live-probe workbench.

### Option 2: Static Web Calculator (Zero Install)
Open [GitHub Pages Workbench](https://kenxu888.github.io/vps-smooth/) (`connect-src 'none'`, 100% offline simulator + CLI `probe.json` import).

### Option 3: CLI from Source (Node.js >= 20)
```bash
git clone https://github.com/kenxu888/vps-smooth.git
cd vps-smooth
npm ci && npm run build

node packages/cli/dist/bin.js ui --lang en
node packages/cli/dist/bin.js probe 198.51.100.10 --port 22 --count 8 --pmtu --profile oci-amd-micro --lang en
node packages/cli/dist/bin.js compare seoul=198.51.100.10:22 tokyo=198.51.100.20:22 --count 6 --lang en
node packages/cli/dist/bin.js plan 198.51.100.10 --profile oci-amd-micro --os macos --out-dir ./vps-smooth-out
node packages/cli/dist/bin.js inspect ubuntu@198.51.100.10 --port 22 --lang en
```

---

## 18 Built-in Audit Rules

Covers link latency, jitter, packet loss, unreachable SSH ports, dual-stack asymmetry, PPPoE/tunnel PMTU bottlenecks, slow SSH banner handshakes, Windows `ControlMaster` compatibility, 1 GB OCI AMD Micro OOM buffer caps, missing swap, OCI Ubuntu `iptables` lockout traps (statically blocking `iptables -F`), BBR activation, 47 GB boot disk journal limits, and SSH password/root hardening.

---

## Architecture & Testing

```bash
npm run build         # Build all 6 workspaces, static workbench & action.cjs
npm run typecheck     # Strict TypeScript check across all workspaces
npm test              # 418 unit & integration tests (incl. Bash runtime & loopback probe tests)
npm run test:release  # 22 packaging/archive/SEA tests (440 / 440 total)
npm run check:bundle  # Verify byte-for-byte deterministic packages/action/dist/action.cjs
```

## License & Community

- Licensed under the [MIT License](./LICENSE) · [CONTRIBUTING.md](./CONTRIBUTING.md)
- Community Friend Link: **[LINUX DO](https://linux.do/)**
