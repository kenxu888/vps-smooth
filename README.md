<div align="center">

# VPS Smooth

**零运行时依赖的甲骨文 OCI & Linux VPS 连前网络实测、自适应 BDP/BBR/MTU 调优、定制 SSH 配置与防锁死可回滚优化工作台**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Runtime Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-0-10b981.svg)](#架构设计与本地测试)
[![Audit Rules](https://img.shields.io/badge/Audit%20Rules-18%20%C2%B7%20OCI%20Safe-6366f1.svg)](#18-条内置预检与安全审计规则)
[![Tests](https://img.shields.io/badge/Tests-440%20passed-2563eb.svg)](#架构设计与本地测试)
[![Online Workbench](https://img.shields.io/badge/Live%20Workbench-GitHub%20Pages-4f46e5.svg)](https://kenxu888.github.io/vps-smooth/)

简体中文 · [English](./README.en.md) · [在线工作台](https://kenxu888.github.io/vps-smooth/) · [Win / Mac / Linux 下载包](https://github.com/kenxu888/vps-smooth/releases/latest) · [社区交流 · LINUX DO](https://linux.do/)

</div>

---

**为什么需要 VPS Smooth？**

网上绝大多数 VPS 优化脚本都是“先登录 SSH 再盲跑一份千篇一律的黑盒脚本”——容易把甲骨文 **AMD 1C1G Micro** 的套接字缓冲区拉爆导致 OOM、忽略国内宽带 PPPoE / 旁路由导致的 **PMTU 黑洞（SSH 连上了但敲命令卡死）**、甚至用粗暴的 `iptables -F` 把自己锁在门外。

**VPS Smooth** 把顺序倒过来：**在接入 SSH 之前，先从你自己的本地网络实测到目标 VPS 的真实链路质量**（多轮 TCP 握手 RTT / 抖动 / 丢包、IPv4 vs IPv6 双栈横评、SSH Banner 握手耗时、跨平台路径 MTU 探测），再结合目标机型内存与带宽用 $BDP = \text{Bandwidth} \times \text{RTT}$ 精确计算优化参数，输出**定制 `~/.ssh/config`** 以及**幂等、带备份、绝不 `iptables -F`、附一键回滚脚本（`rollback.sh`）**的服务端优化套件；并支持按需调用本机 `ssh` 做只读远端校准（绝不接触明文私钥）。

> [!TIP]
> **双模架构 · 隐私零上传**：
> - **本地 CLI / 下载包模式**：绑定 `127.0.0.1` 回环，带严格 `Origin` 校验，可在液态玻璃界面直接实测你的真实 VPS IP。
> - **GitHub Pages 纯静态模式**：严格 CSP `connect-src 'none'`，零外链零上传，内置 4 套甲骨文经典场景预设、交互式链路参数模拟器与导入 CLI `probe.json` 可视化。

---

## 界面预览（iOS 27 立体液态玻璃棱镜 · 浅色珠光 / 深色蓝宝石）

### 1. 浅色珠光 · 链路体检（本地实时探针 + 3D 评分环 + RTT 采样波形与 IPv4/IPv6 双栈对比）
![VPS Smooth 浅色珠光链路体检](docs/assets/screenshot-probe-light.png)

### 2. 浅色珠光 · 甲骨文服务端优化（6 机型 `3×2` Bento 栅格 + 防锁死绿标 + `apply.sh` / `rollback.sh` / `sysctl` / 审计清单）
![VPS Smooth 甲骨文服务端优化](docs/assets/screenshot-server-light.png)

### 3. 浅色珠光 · 客户端 SSH 丝滑配置（Windows / macOS / Linux 差异自动适配 + 参数依据卡片）
![VPS Smooth SSH 丝滑配置](docs/assets/screenshot-ssh-light.png)

### 4. 深色蓝宝石 · 多节点并发横评（首尔 / 东京 / 凤凰城延迟条形图 + Rank #1 一键选用优化）
![VPS Smooth 深色蓝宝石多节点横评](docs/assets/screenshot-compare-dark.png)

---

## 4 阶段完整闭环能力

1. **Pre-SSH 本地网络实测（无需登录 VPS）**
   - 纯 Node 多轮 TCP 握手采样（`Min / P50 / P95 / Max`、RFC 风格抖动 Jitter、丢包/超时率）。
   - **IPv4 vs IPv6 双栈对比**：自动选出延迟更低、更稳的协议栈。
   - **SSH Banner 预认证握手探测**：不发送凭据即测出 TCP 建连与 `SSH-2.0` 响应耗时差，揪出远端反向 DNS 拖慢登录的问题。
   - **跨平台 Path MTU 二分探测**：兼容 Windows / Linux / macOS 的不分片探测，遇到甲骨文安全列表屏蔽 ICMP 时优雅降级为 `icmp-blocked` 不误报。
2. **客户端 `~/.ssh/config` 零入侵丝滑优化**
   - 根据实测抖动动态调整 `ServerAliveInterval` / `ServerAliveCountMax` 防 NAT 断连；默认 `IPQoS cs0` 防运营商限速；按双栈结果写 `AddressFamily`；智能区分 **Windows OpenSSH（自动禁用不兼容的 `ControlMaster` 并提示）** 与 **macOS / Linux（开启 `ControlMaster auto` 复用秒连）**。
3. **甲骨文 OCI 深度专属服务端优化（可审计 · 可回滚 · 零锁死）**
   - **内存安全 BDP 封顶**：1 GB 机型（如 OCI AMD Micro）强制将 `rmem_max` / `wmem_max` 限制在 `<= 8 MiB` 防止 OOM；12~24 GB ARM A1 自动释放至 `32~64 MiB`。
   - **AMD 1C1G 救命优化**：自动配置 `zram` 建议、`2 GiB` 受管交换文件（带 `# vps-smooth-managed` 标记，回滚时只清理自建文件）与 `journald` `128M` 日志上限（防 47 GB 引导卷撑爆）。
   - **绝不锁死 SSH**：所有生成脚本经 `validateGeneratedBundle()` 程序化校验——**严禁任何 `iptables -F` / `--flush`**，修改 `sshd` 前必查 `authorized_keys` 且先跑 `sshd -t` 验证，全程备份到 `/var/backups/vps-smooth/` 并生成配套 `rollback.sh`。
4. **可选只读 SSH 远端校准（`inspect`）**
   - 仅调用本机系统 `ssh`（`BatchMode=yes`，复用你的 `~/.ssh` 或 `ssh-agent`，绝不读写私钥），执行只读探查获取真实 CPU 架构、内存、内核/BBR、Swap、磁盘与防火墙规则，二次校准出贴合该机的最终方案。

---

## 内置 6 大机型预设（含甲骨文 OCI 专属）

| Profile ID | 机型 | 架构 | 规格 | TCP 缓冲安全上限 | 专属优化重点 |
|---|---|---|---|---|---|
| `oci-amd-micro` | **OCI AMD 1C1G Micro** | `amd64` | 1 vCPU · 1 GB · 47 GB | **8 MiB** | 防 OOM 封顶 + zram/Swap + 128M 日志限额 + Ubuntu iptables 防锁死 |
| `oci-arm-a1-small` | **OCI ARM A1 2C12G** | `arm64` | 2 OCPU · 12 GB · 47 GB | **32 MiB** | BBR + fq + 32 MiB 高 BDP 窗口 + Ubuntu iptables 防锁死 |
| `oci-arm-a1-max` | **OCI ARM A1 4C24G** | `arm64` | 4 OCPU · 24 GB · 47 GB | **64 MiB** | 跨洋高带宽 BDP 窗口全释放 + 多核队列调优 + Ubuntu iptables 防锁死 |
| `generic-1g` | 通用 1G Linux VPS | `auto` | 1 vCPU · 1 GB | **8 MiB** | 防 OOM 封顶 + zram/Swap + 128M 日志限额 |
| `generic-4g` | 通用 4G Linux VPS | `auto` | 2 vCPU · 4 GB | **16 MiB** | BBR + fq + 平衡连接队列 |
| `generic-8g-plus` | 通用 8G+ Linux VPS | `auto` | 4+ vCPU · 8 GB+ | **32 MiB** | 高吞吐 BDP 窗口 + 高并发队列 |

---

## 下载开箱即用运行包（Win / macOS / Linux）

前往 [GitHub Releases](https://github.com/kenxu888/vps-smooth/releases/latest) 下载对应系统的压缩包（附 `SHA256SUMS.txt`），解压后双击启动脚本即可在浏览器打开**支持真实本地测网的液态玻璃工作台**：

| 系统 / 架构 | 下载包 | 是否需预装 Node.js | 启动工作台 |
|---|---|---|---|
| **Windows (x64)** | `vps-smooth-win-x64.zip` | ❌ 无需（内置 Node 26 SEA） | 双击 `Start-Workbench.bat` |
| **macOS Apple Silicon** | `vps-smooth-macos-arm64.tar.gz` | ❌ 无需（内置 Node 26 SEA） | 双击 `Start-Workbench.command` |
| **macOS Intel (x64)** | `vps-smooth-macos-x64.tar.gz` | ❌ 无需（内置 Node 26 SEA） | 双击 `Start-Workbench.command` |
| **Linux (x64)** | `vps-smooth-linux-x64.tar.gz` | ❌ 无需（内置 Node 26 SEA） | 运行 `./start-workbench.sh` |
| **全平台便携包** | `vps-smooth-portable.zip` | ✅ 需 Node.js ≥ 20 | 启动脚本或 `node vps-smooth.cjs` |

> [!NOTE]
> macOS 首次从浏览器下载解压后若遇 Gatekeeper 提示，请先校验 `SHA256SUMS.txt`，然后在解压目录执行 `xattr -dr com.apple.quarantine .`。

---

## 命令行快速开始（CLI）

```bash
git clone https://github.com/kenxu888/vps-smooth.git
cd vps-smooth
npm ci && npm run build

# 1. 启动本地回环液态玻璃工作台（支持在网页里直接实时测网）
node packages/cli/dist/bin.js ui --lang zh

# 2. 连前实测单台甲骨文 VPS（延迟/抖动/丢包/双栈/SSH Banner/PMTU）
node packages/cli/dist/bin.js probe 198.51.100.10 --port 22 --count 8 --pmtu --profile oci-amd-micro --lang zh

# 3. 多台龟壳一键并发横评
node packages/cli/dist/bin.js compare seoul=198.51.100.10:22 tokyo=198.51.100.20:22 --count 6 --lang zh

# 4. 一次导出全套 5 份优化产物（ssh_config / 99-vps-smooth.conf / apply.sh / rollback.sh / audit-plan.md）
node packages/cli/dist/bin.js plan 198.51.100.10 --profile oci-amd-micro --os windows --out-dir ./vps-smooth-out

# 5. 可选：调用本机 ssh 只读校准远端系统状态（不触碰私钥明文）
node packages/cli/dist/bin.js inspect ubuntu@198.51.100.10 --port 22 --lang zh

# 6. 静态审计已有的 sysctl / ssh_config / probe.json 并列出 18 条内置规则
node packages/cli/dist/bin.js audit ./vps-smooth-out/99-vps-smooth.conf ./vps-smooth-out/ssh_config --profile oci-amd-micro
node packages/cli/dist/bin.js rules --lang zh
```

---

## 18 条内置预检与安全审计规则

- **网络与链路 (`VS-NET-001` ~ `005`)**：高延迟预警、高抖动检测、丢包/超时、SSH 端口不可达、IPv4/IPv6 双栈不对称推荐。
- **路径 MTU (`VS-MTU-001` ~ `002`)**：PPPoE/隧道/严重黑洞 MTU 风险、ICMP 屏蔽时防御性 `tcp_mtu_probing` 提示。
- **SSH 体验 (`VS-SSH-001` ~ `003`)**：SSH Banner 慢握手（提示 `UseDNS no`）、Windows `ControlMaster` 兼容提醒、不稳定 NAT 缺少 `ServerAliveInterval`。
- **甲骨文 OCI 与系统 (`VS-OCI-001` ~ `005`)**：1 GB 小内存 OOM 缓冲风险、缺少 Swap、OCI Ubuntu `iptables` 锁机风险（含静态拦截 `iptables -F`）、BBR 未启用、47 GB 引导盘日志/空间预警。
- **安全与加固 (`VS-SEC-001` ~ `003`)**：SSH 密码认证开启、Root 密码登录允许、受限 MTU 下未开 `tcp_mtu_probing`。

---

## GitHub Action 集成

```yaml
- uses: kenxu888/vps-smooth@v0.1.0
  with:
    profile: oci-amd-micro
    client-os: linux
    locale: zh
    fail-on: error
```

---

## 架构设计与本地测试

```text
vps-smooth/
├── packages/core/       # 零依赖纯 TS：链路评分、BDP/sysctl 算法、6 机型预设、18 审计规则与格式化（0 node:*）
├── packages/probe/      # 零依赖 Node 探针：TCP 采样、IPv4/v6 双栈、SSH Banner、跨平台 PMTU 与只读 SSH 采集
├── packages/generator/  # 零依赖生成器：~/.ssh/config、99-vps-smooth.conf、apply.sh、rollback.sh 与安全校验（0 node:*）
├── packages/cli/        # 零依赖 8 命令 CLI + 127.0.0.1 回环实时探针工作台服务
├── packages/action/     # GitHub Action 与确定性单文件 action.cjs
├── apps/web/            # iOS 27 立体液态玻璃双模工作台（5 视图、浅/深双主题、SVG 实时图表）
└── scripts/             # 纯 Node ZIP/tar.gz、单文件打包器与 Node 26 四端 SEA 发行流水线
```

```bash
npm run build         # 编译 6 个 workspace、静态工作台与 action.cjs
npm run typecheck     # 全量严格 TypeScript 检查
npm test              # 418 项单元测试（含真实 Bash 应用/回滚测试与本地回环探针测试）
npm run test:release  # 22 项打包/SEA/归档测试（总计 440 / 440 通过）
npm run check:bundle  # 校验 packages/action/dist/action.cjs 确定性一致
```

---

## 参与贡献、协议与友情链接

- 参与贡献：欢迎阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 提交 Issue 或 PR
- 开源协议：[MIT License](./LICENSE)
- 友情链接：**[LINUX DO — 新的理想型社区](https://linux.do/)**
