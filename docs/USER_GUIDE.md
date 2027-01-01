# VPS Smooth v1.0.1 保姆级使用指南

> 零运行时依赖 · Xshell 式直连实测 · VPS + OpenWrt/ImmortalWrt 旁软路由双向一键优调 · **内/外网双检通过才交付，异常自动回滚**

---

## 一、30 秒快速启动

### 方式 A：下载开箱即用运行包（推荐，支持真实本地测网与一键优调）

1. 前往 [GitHub Releases](https://github.com/kenxu888/vps-smooth/releases/latest) 下载对应系统的压缩包（可配合 `SHA256SUMS.txt` 校验）：
   - **Windows**：`vps-smooth-win-x64.zip` → 解压后双击 **`Start-Workbench.bat`**
   - **macOS (Apple Silicon / Intel)**：`vps-smooth-macos-arm64.tar.gz` 或 `vps-smooth-macos-x64.tar.gz` → 解压后双击 **`Start-Workbench.command`**
   - **Linux**：`vps-smooth-linux-x64.tar.gz` → 解压后运行 **`./start-workbench.sh`**
2. 启动后会自动打开本地浏览器液态玻璃工作台（如 `http://127.0.0.1:xxxx/`）：
   - **语言自动跟随系统**：中文操作系统默认自动进入简体中文界面，英文系统默认英文；右上角可随时点 `EN / 中` 切换。
   - **界面内置帮助**：随时点击右上角 **`?`** 图标即可在网页内查看速查说明。

> [!NOTE]
> **macOS 首次启动提示“无法验证开发者”怎么办？**
> 确认 `SHA256SUMS.txt` 校验一致后，在解压目录打开终端执行一次：
> ```bash
> xattr -dr com.apple.quarantine .
> ```
> 再双击 `Start-Workbench.command` 即可正常运行。

### 方式 B：纯网页离线体验（零安装）

打开 [GitHub Pages 在线工作台](https://kenxu888.github.io/vps-smooth/)（严格 CSP `connect-src 'none'`，零上传），点击「**演练一键优调对比**」即可无风险体验内/外网双检验收、优调前问题清单与完整前后对比弹窗。

---

## 二、三种登录验证方式怎么选？

在「本地连接」卡片里，输入 `IP 或主机名`、`端口`、`用户名` 后，只需根据你的设备登录方式三选一：

| 验证方式 | 英文界面名称 | 适用场景 | 需要填什么 |
|---|---|---|---|
| **本机免密** | `SSH Agent` | 你平时在终端里敲 `ssh ubuntu@IP` 就能直接免密连上（已把密钥放进 `~/.ssh/`、配了 `~/.ssh/config` 或托管在系统 `ssh-agent` / 钥匙串 / 1Password） | **什么都不用填**，直接复用本机已有免密身份 |
| **私钥文件** | `Key file` | 甲骨文 OCI 创建实例时下载的 `.key` / `.pem` 私钥文件，还没加入系统默认目录 | 点击输入框右侧 **「浏览…」** 弹出系统选文件窗口直接选中，或右键私钥文件「复制文件地址」直接粘贴（自动去掉 Windows 两端引号） |
| **密码** | `Password` | 用账号密码登录的 VPS，或者家里的 **OpenWrt / ImmortalWrt 旁路由 / 软路由**（通常为 `root` + 后台管理密码） | 直接输入密码，像 Xshell 一样一键直连 |

> [!TIP]
> **密码安全保障**：密码**只保存在当前网页的内存中**，仅在发起本地连接时发给本机 `127.0.0.1` CLI 并借助 OpenSSH `SSH_ASKPASS_REQUIRE=force` 临时验证；**绝不写入磁盘、不存入 `localStorage`、不输出到任何日志或报告**，切换目标或关闭网页即刻清除。

---

## 三、三种优调模式怎么选？

1. **仅调 VPS**：
   - 适合只优化远端服务器（如甲骨文 OCI AMD 1C1G Micro、ARM A1 2C12G / 4C24G 或通用 1G/4G/8G+ Linux VPS）。
   - 自动按 $BDP = \text{Bandwidth} \times \text{RTT}$ 计算安全缓冲上限（1 GB 小内存机型强制 `<= 8 MiB` 防止 OOM）、开启 BBR + `fq`、补齐受管 Swap 与 `journald` 128M 日志上限，且**严禁 `iptables -F`**。
2. **仅调旁·软路由**：
   - 适合只优化家庭/办公室的 **OpenWrt / ImmortalWrt**（ARM 旁路由如 N1/R2S/R4S/R5S，或 x86 软路由如 J4125/N100）及 **Linux 网关**。
   - 自动修复旁路由最常见的 **`rp_filter=1` 非对称回程丢包**、开启 `mtu_fix=1` MSS 钳制、扩容 `nf_conntrack` 连接表与已建立 TCP 超时、切换 `fq_codel` 公平队列；且**严禁触碰 LAN IP、网关、Dropbear 端口、管理员密码或清空防火墙**。
3. **VPS + 旁软路由双向优调（强烈推荐）**：
   - 同时接入远端 VPS 与本地旁软路由，**一次对齐双端关键参数**：
     - **MTU / MSS 双端对齐**：路由器开启 `mtu_fix` 钳制 + VPS 开启 `tcp_mtu_probing`，根治宽带 PPPoE / 隧道导致的“SSH 能连但敲命令卡死”；
     - **拥塞控制与队列协同**：VPS 启用 BBR + `fq`，路由器启用 `fq_codel` / `cake`（按内核可用自动探测）；
     - **三方保活防断连**：SSH `ServerAliveInterval` × VPS `tcp_keepalive_time` × 路由器 `nf_conntrack_tcp_timeout_established` 逐层对齐，长连接稳如磐石。

---

## 四、安全优调完整 5 步走

### 第 0 步：点击卡片右上角「连接登录」（验证凭据并查看设备全参数）
- 填完 IP、端口、用户名及认证方式后，点击对应卡片右上角的 **「连接登录」**（或在输入框里直接按 **回车键 `Enter`**）。
- 仅执行只读 SSH 握手检测，不修改任何设备配置；成功后立刻亮起绿灯 **「● 已连接」**，并在卡片下方自动展开 **6 格设备硬件与网络全参数面板**（发行版/内核/运行时长、CPU 型号/核数/负载、内存/Swap 进度条、硬盘与 OpenWrt `/overlay` 剩余空间、主网卡及协商速率/双工/驱动/MTU/IP/网关、拥塞控制/队列/防火墙/`conntrack`），同时自动为你匹配最贴合的机型预设。
- 如果账号、密码或私钥有误，对应那张卡片会立刻标红提示，双端模式一眼分清哪一端填错。

### 第 1 步：点击「一键实测」（只读，零改动）
- 先测量本机到目标 VPS 的多轮 TCP RTT（P50 / P95）、抖动、丢包率、IPv4 vs IPv6 双栈优劣、SSH Banner 耗时与路径 MTU，并只读巡检路由器现状。
- 实测完成后，界面会给出 **0–100 综合健康分**，并列出当前检出的所有问题。

### 第 2 步：（可选）点击「一键写入本机 `~/.ssh/config`」
- 自动按你的操作系统（Windows 自动避开不兼容的 `ControlMaster`，macOS/Linux 开启连接复用秒连）生成带 `# BEGIN VPS-SMOOTH MANAGED` 标记的受管配置块并先备份原文件。
- 不想要随时点旁边的「**撤销写入**」即可干净移除。

### 第 3 步：点击「预览并一键优调」（先 Dry-Run 审查）
- 系统先生成完整待执行脚本（`apply.sh` / `router-apply.sh`）并跑完程序化**防锁死安全校验**，再弹出 **优调预览（Dry-Run）** 对话框。
- 此时**尚未改动任何设备**；你可以展开审查全部参数与脚本内容，确认无误后再点击「**确认执行优调**」。

### 第 4 步：强制「内网 + 外网」双检验收（异常自动回滚守护）
优调脚本执行完毕后，**VPS Smooth 绝不会草率直接交付成功**，而是立刻自动执行全链路连通性验收：
- **内网验收（Intranet）**：
  - 路由器模式 / 双端模式：验证本机 → 路由器 SSH 管理通畅、路由器 LAN IP / 接口与本地路由完好；
  - VPS 模式 / 双端模式：验证本机 → VPS 重新建立 SSH 通畅、VPS `sshd` 监听与内部路由完好。
- **外网验收（Internet）**：
  - **本机外网出口**：探测本机到外网公共端点（国内 AliDNS / DNSPod + 海外 Cloudflare / Google DNS 多端点回退，只要外网通畅即通过）的真实 TCP 连通与延迟；
  - **路由器 WAN 外网出口**（路由/双端模式）：在路由器内部实测默认路由与外网出口可达；
  - **VPS 外网出口**（VPS/双端模式）：在 VPS 内部实测默认路由与外网出口可达。

> [!IMPORTANT]
> **零断网自动回滚保护**：只要**内网**或**外网**任意一项验收未通过，系统会**立刻拦截交付并按安全逆序自动执行回滚脚本**（双端模式先回滚 VPS、再回滚路由器，确保恢复过程中通道不断），并在弹出的报告中明确标注哪一项检查失败以及自动回滚结果。

### 第 5 步：审阅「优调前后对比报告」（可复制 / 导出 / 随时回滚）
全部验收通过后，自动弹出「**优调前后对比**」对话框（也可切到「调优对比」整页查看）：
1. **交付状态与内/外网双检验收卡**：逐项展示内网与外网每一条验收结果与实测延迟（`ms`）。
2. **总分与等级变化**：如 `20 → 90`（`+70 分`、`F → A`）。
3. **优调前发现的问题清单**：**把优调前检出的每一个问题一并列出**（标注来源 `VPS` / `旁软路由`、严重级别、规则 ID、问题描述），并在右侧标注优调后的真实状态（`✅ 已修复` 或 `⚠️ 仍需关注`）。
4. **优调前后指标对照表**：12 项核心网络与系统指标逐一对比（P50/P95 RTT、抖动、丢包、MTU、BBR、Swap、`mtu_fix`、`rp_filter`、`conntrack`、TCP 超时、`qdisc`）。
5. **一键导出与回滚**：
   - 点击「**复制完整报告**」或「**导出报告 .md**」即可保存包含内/外网验收明细、优调前问题清单与前后对比表的完整 Markdown 报告；
   - 若后续使用中不满意，随时点「**不满意？一键回滚**」即可一键还原至备份目录中的原始配置。

---

## 五、常见问题排查（FAQ）

### 1. OpenWrt / ImmortalWrt 路由器连不上 SSH 怎么办？
- 登录路由器 LuCI 后台 → **系统 → 管理权 → SSH 访问（Dropbear）**：
  - 确认接口设为 `lan`（或未指定）且端口为 `22`；
  - 若使用密码登录，确认已勾选「密码验证」与「允许 root 用户凭密码登录」。

### 2. 甲骨文 OCI 实测提示「路径 MTU：ICMP 被屏蔽」正常吗？
- **完全正常**。甲骨文 OCI 默认安全列表（Security List）常会拦截 ICMP Fragmentation Needed 包。工具识别后会优雅降级为 `icmp-blocked` 不误报，并在优化方案中自动开启 `net.ipv4.tcp_mtu_probing=1` 进行防御性兜底。

### 3. Windows 选择 `.key` 私钥文件后 SSH 报权限过宽（`UNPROTECTED PRIVATE KEY FILE`）怎么办？
- 在 PowerShell 中把私钥文件改为仅当前用户可读（把路径换成你的实际路径）：
  ```powershell
  icacls "C:\Users\你的名字\Downloads\oci.key" /inheritance:r
  icacls "C:\Users\你的名字\Downloads\oci.key" /grant:r "$($env:USERNAME):(R)"
  ```

### 4. 非 `root` 账户（如甲骨文 `ubuntu` / `opc`）一键优调提示权限不足？
- 甲骨文默认 `ubuntu` / `opc` 账户本身已配置免密 `sudo`，可直接一键执行。
- 如果你使用的是普通非免密 `sudo` 账号，建议改用 `root` 账户执行，或在目标 VPS 上为该用户开启 `NOPASSWD` sudo 后重试；也可以先在工作台复制 `apply.sh` 自行 `sudo bash apply.sh` 运行。

### 5. 备份文件保存在哪里？如何手动查看或恢复？
- **VPS 端备份目录**：`/var/backups/vps-smooth/<时间戳>/`（可用工作台「一键远程回滚」或执行生成的 `rollback.sh` 恢复）。
- **旁软路由备份目录**：`/etc/vps-smooth-backup/<时间戳>/`（包含 `/etc/config/firewall`、`/etc/config/network`、`/etc/sysctl.conf` 原始副本，可用工作台一键回滚或执行 `router-rollback.sh` 恢复）。
- **本机 SSH 配置备份**：写入 `~/.ssh/config` 前会自动生成同目录时间戳备份文件，点「撤销写入」即可无痕清理。

---

## 六、常用命令行（CLI）速查

```bash
# 启动本地工作台（自动跟随系统语言）
vps-smooth ui

# 仅实测单台 VPS（含路径 MTU）
vps-smooth probe 198.51.100.10 --port 22 --count 8 --pmtu --profile oci-amd-micro

# 多节点并发横评
vps-smooth compare seoul=198.51.100.10:22 tokyo=198.51.100.20:22 --count 6

# 双端一键优调（默认 Dry-Run 预览；加 --yes 执行并自动跑内/外网验收，失败自动回滚）
vps-smooth tune --mode dual-sync --vps ubuntu@198.51.100.10 --router root@192.168.1.1 --vps-profile oci-amd-micro --router-profile openwrt-arm-side --format markdown

# 一键远程回滚
vps-smooth tune --mode dual-sync --vps ubuntu@198.51.100.10 --router root@192.168.1.1 --rollback --yes
```
