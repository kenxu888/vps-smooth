<div align="center">

# VPS Smooth v1.0.0

**零运行时依赖的 Xshell 式直连实测、甲骨文 OCI / Linux VPS + OpenWrt / ImmortalWrt 旁软路由双向一键优调、防锁死可回滚与优调前后对比工作台**

[![Version](https://img.shields.io/badge/Version-v1.0.0-2563eb.svg)](https://github.com/kenxu888/vps-smooth/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Runtime Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-0-10b981.svg)](#架构设计与本地测试)
[![Audit Rules](https://img.shields.io/badge/Audit%20Rules-26%20%C2%B7%20VPS%20%2B%20Router-6366f1.svg)](#26-条内置预检与双端审计规则)
[![Tests](https://img.shields.io/badge/Tests-800%20passed-2563eb.svg)](#架构设计与本地测试)
[![Online Workbench](https://img.shields.io/badge/Live%20Workbench-GitHub%20Pages-4f46e5.svg)](https://kenxu888.github.io/vps-smooth/)

简体中文 · [English](./README.en.md) · **[保姆级使用指南](./docs/USER_GUIDE.md)** · [在线工作台](https://kenxu888.github.io/vps-smooth/) · [Win / Mac / Linux 下载包](https://github.com/kenxu888/vps-smooth/releases/latest) · [社区交流 · LINUX DO](https://linux.do/)

</div>

---

**为什么需要 VPS Smooth v1.0.0？**

传统 VPS 优化脚本往往需要“先盲连 SSH 再跑黑盒命令”，既容易把甲骨文 **AMD 1C1G Micro** 的套接字缓冲区拉爆导致 OOM、忽略国内宽带 PPPoE / 旁路由导致的 **PMTU 黑洞与 `rp_filter` 非对称丢包**、甚至用 `iptables -F` 把自己锁在门外；而且只调 VPS 单边，家庭旁路由 / OpenWrt 软路由没同步，SSH 和长连接依然卡顿断流。

**VPS Smooth v1.0.0** 把全链路打通为一个**安全、直观、可回滚的闭环**：
- **Xshell 式零依赖直连 + 一键「连接登录」与设备全参数体检**：直接填 `IP / 端口 / 用户名` + `本机免密 / 私钥文件 / 密码`（私钥支持点 **「浏览…」** 弹出系统选文件窗口或粘贴自动去引号；密码仅驻留内存，借助 OpenSSH `SSH_ASKPASS_REQUIRE=force` 临时传递，绝不写磁盘、不进 `localStorage`、不落日志）。点击 **「连接登录」**（或按回车）即亮绿灯并展开 **6 格设备硬件与网络全参数 Bento 面板**（发行版/内核/运行时长、CPU 型号/核数/负载、内存/Swap 进度条、硬盘与 OpenWrt `/overlay` 空间、主网卡及物理协商速率/双工/驱动/MTU/IP/网关、拥塞控制/队列/防火墙/`conntrack`）。
- **三模式一键实测与一键优调**：支持 **仅调 VPS**、**仅调旁路由 / 软路由（OpenWrt / ImmortalWrt / Linux 网关）**、以及 **VPS + 旁软路由双向联动优调**（自动对齐双端 MTU/MSS、BBR/fq/fq_codel 与三方 KeepAlive/conntrack 超时）。
- **强制「内网 + 外网」双检验收，异常自动回滚**：优调写入完成后，系统**绝不草率报成功**，而是立刻实测内网（LAN 接口/网关 + 路由器/VPS SSH 管理）与外网（本机外网多端点 + 路由器 WAN + VPS 外网出口）；**两项全部通过才正式交付，任一异常自动按安全逆序回滚保护**。
- **优调前后完整对比报告（含优调前全部问题清单）**：验收后自动弹出对比对话框，直观展示内/外网双检验收结果、总分/等级跃升、**优调前检出的所有问题清单（附「已修复 / 仍需关注」状态）**、12 项双端核心指标前后对比及备份路径，支持一键**复制完整报告 / 导出 `.md` 报告 / 一键远程回滚**。
- **默认语言自动跟随系统 + 内置 `?` 使用说明**：启动自动识别操作系统 / 浏览器语言（中文系统默认简体中文），右上角内置 `?` 新手指南弹窗，并附 [保姆级中文使用指南](./docs/USER_GUIDE.md) 与双语发行包 `README.txt`。

> [!TIP]
> **双模架构 · 隐私零上传**：
> - **本地 CLI / 下载包模式**：仅绑定 `127.0.0.1` 回环并带 `Host` / `Origin` 校验，可在液态玻璃工作台直接实测真实 VPS 与旁软路由，执行**预览并一键优调**、**一键写入/撤销本机 `~/.ssh/config`** 及**一键远程回滚**。
> - **GitHub Pages 纯静态模式**：严格 CSP `connect-src 'none'`，零外链零上传，内置 **演练一键优调对比** 弹窗体验、4 套甲骨文经典场景预设与 CLI `probe.json` 导入分析。

---

## 实测参考（Oracle Cloud SJC 4C+24G · 非晚高峰）

在 **甲骨文圣何塞（SJC）ARM A1 4C+24G + 本地 OpenWrt 旁路由** 双端联动优调后的非晚高峰实测参考：下载达到 **`1,713.87 Mbps`**，空闲延迟 `163 ms`，下载/上传满载延迟仅 `188 ms / 169 ms`（几乎无缓冲膨胀）。

<div align="center">
  <img src="docs/assets/benchmark-sjc-speedtest.png" alt="Oracle Cloud SJC 4C+24G 非晚高峰双端优调实测测速" width="340" />
</div>

> [!NOTE]
> 以上为作者本地千兆以上宽带 + Wi-Fi 7 环境在非晚高峰时段的实测参考；实际表现会受本地宽带速率、运营商线路质量与晚高峰拥塞程度影响。

---

## 界面预览（iOS 27 立体液态玻璃棱镜 · 浅色珠光 / 深色蓝宝石）

### 1. 浅色珠光 · 链路体检与 Xshell 直连面板（`连接登录` + 私钥指引 / 自动去引号 / 原生「浏览…」选文件 + 3D 评分环）
![VPS Smooth v1.0.0 链路体检](docs/assets/screenshot-probe-light.png)

### 2. 浅色珠光 · VPS + 旁软路由双端登录与全参数硬件 Bento 体检面板（绿灯已连接 + CPU / 内存 / 闪存 `/overlay` / 网卡协商速率）
![VPS Smooth v1.0.0 双端已连接硬件面板](docs/assets/screenshot-dual-light.png)

### 3. 浅色珠光 · 单端宽屏设备硬件与网络全参数面板（3 列 Bento 栅格 · `4 Gbps · 全双工` · BBR/`fq`/防火墙一目了然）
![VPS Smooth v1.0.0 设备硬件与网络全参数](docs/assets/screenshot-vps-specs-light.png)

### 4. 浅色珠光 · 优调前后完整对比弹窗（内/外网双检验收 + 总分跃升 + 优调前全部问题清单 + 导出 `.md` / 一键回滚）
![VPS Smooth v1.0.0 优调前后对比对话框](docs/assets/screenshot-modal-light.png)

### 5. 浅色珠光 · 网页内置 `?` 使用说明弹窗（认证方式 / 三模式 / 五步双检验收与回滚速查）
![VPS Smooth v1.0.0 内置使用说明](docs/assets/screenshot-help-light.png)

### 6. 浅色珠光 · 双端协同对齐与防锁死产物包（MTU/MSS · BBR/AQM · 三方保活 + 6 份可审计可回滚脚本）
![VPS Smooth v1.0.0 双端协同对齐与脚本](docs/assets/screenshot-server-light.png)

### 7. 深色蓝宝石 · 多节点并发横评（首尔 / 东京 / 凤凰城 P50 & P95 延迟对比 + Rank #1 一键选用）
![VPS Smooth v1.0.0 深色蓝宝石多节点横评](docs/assets/screenshot-compare-dark.png)

---

## 核心能力与防锁死保障

1. **Pre-SSH 本地网络实测（无需先登录）**
   - 纯 Node 多轮 TCP 握手采样（`Min / P50 / P95 / Max`、RFC 风格抖动 Jitter、丢包/超时率）。
   - **IPv4 vs IPv6 双栈对比**：自动识别低延迟协议栈并写入建议 `AddressFamily`。
   - **SSH Banner 预认证握手探测**：不发凭据即测出建连与 `SSH-2.0` 响应耗时差，揪出远端反向 DNS 拖慢登录。
   - **跨平台 Path MTU 二分探测**：兼容 Windows / Linux / macOS 不分片探测，遇甲骨文屏蔽 ICMP 优雅降级不误报。
2. **Xshell 式三模式一键优调（先 Dry-Run 预览，确认再执行）**
   - **仅调 VPS**：支持甲骨文 OCI AMD 1C1G / ARM A1 2C12G / 4C24G 与通用 1G/4G/8G+ 机型，按 $BDP = \text{Bandwidth} \times \text{RTT}$ 精确封顶 TCP 缓冲（1 GB 机型强制 `<= 8 MiB` 防 OOM），自动补齐受管 Swap 与 `journald` 128M 上限。
   - **仅调旁路由 / 软路由**：原生适配 **OpenWrt / ImmortalWrt**（Dropbear SSH + BusyBox `ash` 纯 POSIX `sh` + `uci` 配置 + `fw4/nftables` / `fw3` 自动兼容）与通用 **Linux 网关**，一键修复旁路由 `rp_filter` 非对称丢包、开启 `mtu_fix` MSS 钳制、扩容 `nf_conntrack_max` / `tcp_timeout_established` 与 `fq_codel` AQM。
   - **VPS + 旁软路由双向联动优调**：自动完成 **MTU/MSS 双端对齐**、**BBR + `fq` / `fq_codel` 拥塞与队列协同**、以及 **SSH `ServerAliveInterval` × VPS `tcp_keepalive_time` × 路由 `conntrack` 三方保活对齐**。
3. **本机 `~/.ssh/config` 受管一键写入与撤销**
   - 带 `# BEGIN VPS-SMOOTH MANAGED` 标记块与时间戳备份，智能区分 Windows OpenSSH（禁用不兼容的 `ControlMaster`）与 macOS/Linux（开启连接复用秒连），随时可一键**撤销写入**还原。
4. **程序化防锁死校验 + 自动前后对比弹窗 + 一键远程回滚**
   - VPS 脚本严禁 `iptables -F` / `--flush`，修改 `sshd` 前必检 `authorized_keys` 并执行 `sshd -t`，完整备份至 `/var/backups/vps-smooth/<ts>/` 并配 `rollback.sh`。
   - 路由脚本严禁触碰 `network.lan.ipaddr` / `dropbear` 端口 / `passwd` / 防火墙清空，自动备份 `/etc/config/firewall`、`/etc/config/network`、`/etc/sysctl.conf` 至 `/etc/vps-smooth-backup/<ts>/` 并配 `router-rollback.sh`。
   - 优调完成后自动复测实测/远端指标并弹出**优调前后对比对话框**，支持一键复制摘要或一键远程回滚。

---

## 内置机型预设（6 大 VPS + 3 大旁软路由）

### VPS 规格预设
| Profile ID | 机型 | 架构 | 规格 | TCP 缓冲安全上限 | 专属优化重点 |
|---|---|---|---|---|---|
| `oci-amd-micro` | **OCI AMD 1C1G Micro** | `amd64` | 1 vCPU · 1 GB · 47 GB | **8 MiB** | 防 OOM 封顶 + zram/Swap + 128M 日志限额 + Ubuntu iptables 防锁死 |
| `oci-arm-a1-small` | **OCI ARM A1 2C12G** | `arm64` | 2 OCPU · 12 GB · 47 GB | **32 MiB** | BBR + fq + 32 MiB 高 BDP 窗口 + Ubuntu iptables 防锁死 |
| `oci-arm-a1-max` | **OCI ARM A1 4C24G** | `arm64` | 4 OCPU · 24 GB · 47 GB | **64 MiB** | 跨洋高带宽 BDP 窗口全释放 + 多核队列调优 + Ubuntu iptables 防锁死 |
| `generic-1g` | 通用 1G Linux VPS | `auto` | 1 vCPU · 1 GB | **8 MiB** | 防 OOM 封顶 + zram/Swap + 128M 日志限额 |
| `generic-4g` | 通用 4G Linux VPS | `auto` | 2 vCPU · 4 GB | **16 MiB** | BBR + fq + 平衡连接队列 |
| `generic-8g-plus` | 通用 8G+ Linux VPS | `auto` | 4+ vCPU · 8 GB+ | **32 MiB** | 高吞吐 BDP 窗口 + 高并发队列 |

### 旁路由 / 软路由预设
| Router Profile | 适用设备 | 默认角色 | Conntrack 建议上限 | 专属优化重点 |
|---|---|---|---|---|
| `openwrt-arm-side` | **OpenWrt / ImmortalWrt ARM 旁路由**（N1 / R2S / R4S / R5S 等） | 旁路由 | `65536` | `rp_filter=0` 防非对称丢包 + `mtu_fix=1` + `fq_codel` + `conntrack` 扩容 |
| `openwrt-x86-main` | **OpenWrt / ImmortalWrt x86 软路由**（J4125 / N100 等） | 主路由 | `131072` | PPPoE MSS 钳制 + BBR/fq_codel（按内核可用自动探测）+ 大连接表 |
| `linux-gateway` | **Linux 网关 / 旁路由**（Debian / Ubuntu / Armbian） | 旁路由 / 网关 | `65536` | sysctl 转发优化 + `nf_conntrack` 长连接超时对齐 + `fq_codel` |

---

## 下载开箱即用运行包（Win / macOS / Linux）

前往 [GitHub Releases](https://github.com/kenxu888/vps-smooth/releases/latest) 下载对应系统的压缩包（附 `SHA256SUMS.txt`），解压后双击启动脚本即可在浏览器打开**自动匹配系统语言、支持本地实测与一键优调的液态玻璃工作台**：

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

# 1. 启动本地回环液态玻璃工作台（自动跟随系统语言，支持 Xshell 式直连与一键优调）
node packages/cli/dist/bin.js ui

# 2. 连前实测单台甲骨文 VPS（延迟/抖动/丢包/双栈/SSH Banner/PMTU）
node packages/cli/dist/bin.js probe 198.51.100.10 --port 22 --count 8 --pmtu --profile oci-amd-micro

# 3. 多台节点一键并发横评
node packages/cli/dist/bin.js compare seoul=198.51.100.10:22 tokyo=198.51.100.20:22 --count 6

# 4. 一键受管写入本机 ~/.ssh/config（支持 --undo 随时还原）
node packages/cli/dist/bin.js apply-ssh 198.51.100.10 --alias oci-tokyo --user ubuntu --identity ~/.ssh/oci.key
node packages/cli/dist/bin.js apply-ssh --undo

# 5. 只读巡检 OpenWrt / ImmortalWrt 旁软路由（Dropbear/UCI 兼容）
node packages/cli/dist/bin.js inspect-router root@192.168.1.1 --port 22 --identity ~/.ssh/router.key

# 6. 三模式一键优调（默认 Dry-Run 预览，加 --yes 执行并打印前后对比；加 --rollback 一键回滚）
node packages/cli/dist/bin.js tune --mode dual-sync --vps ubuntu@198.51.100.10 --router root@192.168.1.1 --vps-profile oci-amd-micro --router-profile openwrt-arm-side

# 7. 查看 26 条内置预检与双端审计规则
node packages/cli/dist/bin.js rules
```

---

## 26 条内置预检与双端审计规则

- **网络与链路 (`VS-NET-001` ~ `005`)**：高延迟预警、高抖动检测、丢包/超时、SSH 端口不可达、IPv4/IPv6 双栈不对称推荐。
- **路径 MTU (`VS-MTU-001` ~ `002`)**：PPPoE/隧道/严重黑洞 MTU 风险、ICMP 屏蔽时防御性 `tcp_mtu_probing` 提示。
- **SSH 体验 (`VS-SSH-001` ~ `003`)**：SSH Banner 慢握手（提示 `UseDNS no`）、Windows `ControlMaster` 兼容提醒、不稳定 NAT 缺少 `ServerAliveInterval`。
- **甲骨文 OCI 与系统 (`VS-OCI-001` ~ `005`)**：1 GB 小内存 OOM 缓冲风险、缺少 Swap、OCI Ubuntu `iptables` 锁机风险（静态拦截 `iptables -F`）、BBR 未启用、47 GB 引导盘日志/空间预警。
- **安全与加固 (`VS-SEC-001` ~ `003`)**：SSH 密码认证开启、Root 密码登录允许、受限 MTU 下未开 `tcp_mtu_probing`。
- **旁路由 / 软路由与双端协同 (`VS-RTR-001` ~ `008`)**：OpenWrt `mtu_fix` 未开启、旁路由 `rp_filter` 非对称路由丢包、`nf_conntrack` 使用率过高、NAT 已建立 TCP 超时过短、默认队列 `pfifo_fast` 缓冲膨胀、VPS 与路由器双端 MTU/MSS 未对齐、OpenWrt 路由防火墙/LAN 锁死静态拦截、双端拥塞控制与队列协同建议。

---

## GitHub Action 集成

```yaml
- uses: kenxu888/vps-smooth@v1.0.0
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
├── packages/core/       # 零依赖纯 TS：链路/路由/双端评分、BDP/sysctl 算法、6 VPS + 3 路由预设、26 规则与前后对比模型（0 node:*）
├── packages/probe/      # 零依赖 Node 探针：TCP/双栈/Banner/PMTU、Xshell 式 Key/密码临时 ASKPASS SSH、OpenWrt 巡检与受管 ~/.ssh/config 写入
├── packages/generator/  # 零依赖生成器：ssh_config、99-vps-smooth.conf、apply/rollback.sh、POSIX sh 路由 apply/rollback 脚本与防锁死校验（0 node:*）
├── packages/cli/        # 零依赖 11 命令 CLI（含 apply-ssh / inspect-router / tune）+ 127.0.0.1 回环工作台服务 + 系统语言自动同步
├── packages/action/     # GitHub Action（含路由脚本防锁死静态审计）与确定性单文件 action.cjs
├── apps/web/            # iOS 27 立体液态玻璃双模工作台（自动跟随系统语言、三模式直连、Dry-Run 确认与优调前后对比弹窗）
└── scripts/             # 纯 Node ZIP/tar.gz、单文件打包器与 Node 26 四端 SEA 发行流水线
```

```bash
npm run build         # 编译 6 个 workspace、静态工作台与 action.cjs
npm run typecheck     # 全量严格 TypeScript 检查
npm test              # 774 项单元与集成测试（含设备全参数采集、原生选私钥、内/外网验收自动回滚与真实 Bash/POSIX sh 测试）
npm run test:release  # 26 项打包/SEA/双语说明/归档测试（总计 800 / 800 通过）
npm run check:bundle  # 校验 packages/action/dist/action.cjs 确定性一致
```

---

## 参与贡献、协议与友情链接

- 参与贡献：欢迎阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 提交 Issue 或 PR
- 开源协议：[MIT License](./LICENSE)
- 友情链接：**[LINUX DO — 新的理想型社区](https://linux.do/)**

---

## 请作者喝杯咖啡（可选）

本项目永久免费开源（MIT License），零付费墙、零遥测。如果 **VPS Smooth** 帮你把甲骨文 VPS 或家里旁软路由调丝滑了，欢迎右上角点个 **Star ⭐** 支持；如果愿意请作者喝杯咖啡，非常感谢！

<details>
<summary>☕ 展开微信赞赏码（WeChat Pay）</summary>
<br/>
<div align="center">
  <img src="docs/assets/sponsor-wechat.png" alt="微信赞赏码" width="240" />
</div>
</details>
