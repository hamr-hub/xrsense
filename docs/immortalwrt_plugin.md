# XRSense ImmortalWrt 插件（XR1710G）

面向 **Gemtek XR1710G（MediaTek MT7996AV）** 的 ImmortalWrt LuCI 插件：下载 `.apk`
安装后即可在路由器 LuCI 中查看实时链路感知、抓取 MT7996 频谱 IQ，并按需启用内置的
频谱抓取内核模块（带备份与回滚）。

- 发布包：GitHub Releases 中的 `luci-app-xrsense-<version>.apk`（apk-tools v3 格式）与 `SHA256SUMS`
- 包名：`luci-app-xrsense`
- 当前版本：`1.1.0-r1`
- 实机验证环境：
  - 系统：`ImmortalWrt naoki66 XR1710G 20261203-68b411b4`（target `airoha/an7581`）
  - 内核：`6.18.60`，`aarch64_cortex-a53`
  - 包管理：`apk-tools 3.0.5`
  - 依赖：`luci-base`、`iw`、`jq`、`ucode`、`rpcd-mod-file`（参考固件均已内置；
    `ucode` 为 `1.1.0` 起新增依赖，用于运行路由器端感知守护进程）

> 仅支持上述架构/内核的 XR1710G。其他内核版本会被插件检测为“不兼容”并禁用模块写入；
> 插件仍可显示只读监测页面（前提是系统有 `iw`、`jq` 与 LuCI）。不要在其他型号路由器上强行写入模块。

## 1. 安装

从 [Releases](https://github.com/hamr-hub/xrsense/releases) 下载 `luci-app-xrsense-1.1.0-r1.apk`，可选同时下载
`SHA256SUMS` 校验：

```bash
# 在电脑上（把 <router-ip> 换成路由器地址，默认 SSH 端口 22）
scp luci-app-xrsense-1.1.0-r1.apk root@<router-ip>:/tmp/
ssh root@<router-ip> 'sha256sum /tmp/luci-app-xrsense-1.1.0-r1.apk'

# 在路由器 SSH 中安装（包未签名，需要 --allow-untrusted）
apk add --allow-untrusted /tmp/luci-app-xrsense-1.1.0-r1.apk
```

安装完成即可 **直接使用 T0 实时监测**（无需重启）：

1. 安装/升级脚本会清理 LuCI 菜单缓存、重载 `rpcd`，并启用且启动 `xrsense` 感知服务；
2. 浏览器打开路由器 LuCI（`http://<router-ip>/`）并登录；
3. 进入 **服务 → XRSense**（`admin/services/xrsense`）；
4. 页面每小时级刷新显示系统兼容性、人员状态/运动指数曲线、已关联终端、事件记录、
   原始遥测、频谱抓取与模块管理。

安装包不会直接修改内核模块；只有点击页面上的“启用频谱模块”才会写入模块。

## 2. 功能说明

### 2.1 实时感知（T0）

- **路由器端 10 Hz 感知守护进程**（`1.1.0` 起）：`/etc/init.d/xrsense`（procd，开机自启
  `S80xrsense` / `K10xrsense`，退出自动重启）运行
  `/usr/bin/ucode /usr/libexec/xrsense-sense`。守护进程直接通过 nl80211 通用 netlink
  （`NL80211_CMD_GET_STATION` dump）读取 AP 接口（自动探测，优先 `ap-mld0`）的站点链路统计，
  不 fork 子进程、不解析 `iw` 文本；每 10 s 重探一次接口，站点消失后清理该 MAC 的检测状态。
- **与桌面端同一套算法**（`backend/xrs/detectors.py`）：
  - 运动指数 = `ack_avg` / `signal_avg` / Rx 速率的 EWMA 高通波动
    （权重 0.6 / 0.4 / 0.25，Rx 上限 0.8）；`ack_avg` 缺失时回退 `ack` → `signal_avg` → `signal`；
  - 慢基线 τ=8 s，快基线 τ=0.9 s；预热 5 s；进入阈值 1.0 需持续 1.5 s，
    退出阈值 0.5 需静默 30 s；`ACK`/`signal` 单位归一化为 dB / mBm 兼容读取。
- **明确区分“无终端”与“无人”**：没有已关联 WiFi 终端时，状态机输出
  `status=no_clients`、`reason=no_clients`，页面主状态显示琥珀色 **“无法判定”** 并提示
  “当前没有已关联的 WiFi 终端…这不是‘无人’”；预热期显示“预热中”；守护进程停止/数据过期时
  显示“感知服务离线”并提示 `/etc/init.d/xrsense restart`。只有在 `reason=ok`（有终端且完成预热）
  时才按 `presence` 显示“有人/无人”。
- **运行期数据**：守护进程原子写入 `/tmp/xrsense/live.json`（tmp+rename，约 1 Hz 或状态/站点数
  变化时立即写）。内容有界：1 Hz 运动历史最多 310 点、每站 2 s 遥测最多 155 点、事件最多 30 条
  （`presence_start` / `presence_end`）。因各项均有固定上限，文件体积有界（无站点时实测
  1.4–3.2 KB 随历史点数增长，历史满 310 点约 6 KB）；不写 flash、不写系统日志，重启清空。
- **状态接口**：`/usr/libexec/xrsense-ctl status`（通过 `rpcd` 的 `fs.exec` 调用）读取
  `live.json`；若文件新鲜（mtime ≤ 6 s）直接复用其结果（`interface.source="sense"`，
  不再执行 `iw`），否则回退到 `iw` 解析（`interface.source="iw"`）并把
  `sense.available=false`、`status="offline"`、`reason="daemon_offline"` 返回给页面。
  输出同时包含 `system`（型号、内核、CPU/CPU Die 温度）、`module`、`sense`、`interface` 等。
- **LuCI 页面（5 视图，深色风格与桌面 Web 分析台统一）**：
  - **总览**：人员状态/运动指数（带进入/退出阈值与迷你趋势）/关联终端/感知服务 4 个 KPI，
    60/120/300 s 运动曲线与阈值线、各站 ACK·RSSI 曲线、感知诊断、最近事件、站点卡片、系统与温度；
  - **实时信号**：站点与指标（ACK / Signal / Rx / z-score）300 s 曲线与原始遥测表；
  - **事件记录**：存在事件统计与最近 30 条 `presence_start`/`presence_end` 表；
  - **频谱抓取**：T1 IQ 抓取、浏览器内 FFT 预览与 `.dump` 下载（见 2.3）；
  - **系统与模块**：系统/守护进程/模块状态、启用与回滚（需确认并重启）、阈值说明。
  - 页面可见时每 2 秒轮询一次 `xrsense-ctl status`，标签页隐藏时暂停；完整区域校准、
    留出评估与数据回放请使用桌面端 XRSense。
- 长期运行资源控制（`1.0.1` → `1.0.2` → `1.1.0`）：
  - `status` 为纯只读调用，不挂载 debugfs、不写 flash、不写系统日志；
  - 模块文件 sha256 以 `mtime:size` 为键缓存在 `/tmp/xrsense/sha-*`，文件变化时自动重算；
  - `stations` 解析合并进最终单个 `jq` 进程；`live.json` 新鲜时 `status` 不再调用 `iw`；
  - 模块 sha、接口名缓存于 `/tmp/xrsense/`；运行期只写 `live.json`（覆盖写）。
- 实机 CPU / 内存 / 温度（Gemtek XR1710G，4× Cortex-A53，ImmortalWrt 20261203 / 6.18.60）：
  - 温区：`cpu-thermal` trip `hot=95°C` / `critical=120°C`，`cpu-die-thermal` 无 trip；
  - 空闲/轻载：`cpu-thermal` 约 58–67°C，`cpu-die-thermal` 约 65–74°C；远低于 95°C 告警，
    无降频/过热事件；
  - 另有一路 `nct7802` `temp2` 读数为 127.875°C，但该通道 `temp2_fault=1`（未接传感器），
    为无效读数；同芯片 `temp1`/`temp4` 约 47°C；
  - `1.1.0-r1` 10 Hz 守护进程实测（无关联终端）：30 s 内单核 CPU 时间 0.29 s（约 1% 单核、
    整机约 0.25%），单次采样约 0.26–0.36 ms，`VmRSS` 约 1.5 MB；同期 `cpu-thermal 66.7°C /
    cpu-die 73.9°C`，与升级前基线（66.3°C）一致；
  - T1 IQ 抓取（2048×4，约 3 秒）本身仅耗约 0.05 s CPU，温度基本无变化。

### 2.2 频谱模块（T1）

内置 `mt7996e.ko`（频谱 IQ 补丁版，sha256
`f9b4526eaec041c1e5b442348e49e2d029de36d882f7eb9e9ac55d9a5d89a4a9`，
`vermagic=6.18.60 SMP mod_unload aarch64`）。页面提供：

- **启用频谱模块**：校验内核/架构与内置模块 sha256；首次写入前把原版模块备份到
  `/root/xrs-backup/mt7996e.ko.orig`；写入内置模块并 `sync` 后提示重启；
- **恢复原模块**：把备份的原版模块写回 `/lib/modules/<kernel>/mt7996e.ko` 并提示重启；
- **状态显示**：当前模块与内置模块 sha256、是否已加载、`spectrum_*` debugfs 节点是否就绪。

注意：

- 写入/恢复后必须**重启路由器**生效（WiFi 中断约 30–60 秒）；在线卸载/重载模块不可靠。
- OpenWrt 的 `/sbin/rmmod`、`/sbin/insmod` 是 `kmodloader` 符号链接，不支持 `modprobe -r`。
- 若路由器已完成过 XRSense 固件安装，状态会直接显示“已启用”；备份文件与模块 sha256 会校验一致性。

### 2.3 频谱 IQ 抓取（T1）

页面“频谱抓取”视图支持：

- 频段：5 GHz（默认）/ 2.4 GHz / 6 GHz
- 带宽：20 MHz（默认）/ 40 / 80 / 160 MHz
- 采样点：256（默认）/ 512 / 1024 / 2048
- 帧数：4（默认）/ 1 / 2 / 3
- 点击抓取后约 3 秒在路由器 `/tmp/xrsense/spectrum.dump` 生成 dump；
  页面读取 dump 后展示：帧数、seq 范围、丢帧数、中心频率/带宽/采样率、增益/ADC、
  峰值/噪底/动态标准差/能量分布，并绘制平均频谱图；
- 可点击“下载 .dump”保存到电脑，再用桌面端 `xrs.cli iq-analyze` 分析：

```bash
PYTHONPATH=backend python -m xrs.cli iq-analyze xrsense-iq-YYYYmmdd-HHMMSS.dump
```

- 浏览器内分析算法与 `backend/xrs/iq.py` 一致（TLV 解析、Hann 窗 FFT、fftshift、
  动态标准差、10% 分位噪底、左右/中心能量）；已在真实 2048 采样 dump 上与 Python
  `iq-analyze` 对比，特征值一致到小数第 4 位以内（四舍五入差异）。
- 模块未就绪时页面禁用抓取按钮并提示原因；失败时显示错误（参数越界等）。
- 抓取加锁：同一时间只允许一个抓取；重复点击返回 `capture already in progress`，
  残留锁在进程退出后自动清理。
- `dump` 用流式输出 base64（不经 `jq --arg`），大 dump 不受命令行参数长度限制。

## 3. 卸载与回滚

```bash
# 若曾启用频谱模块：先在 LuCI 页面点击“恢复原模块”并重启；或手动恢复备份：
#   cp /root/xrs-backup/mt7996e.ko.orig /lib/modules/$(uname -r)/mt7996e.ko && sync && reboot

# 卸载插件本身（不会自动还原内核模块）
apk del luci-app-xrsense
```

卸载包的 `post-deinstall` 脚本会停止并禁用 `xrsense` 服务、删除 `/tmp/xrsense/live.json`、
清理 LuCI 菜单缓存并重载 `rpcd`。`/root/xrs-backup/mt7996e.ko.orig` 会保留，便于随时手动回滚。

插件只写入以下路径：
`/usr/libexec/xrsense-ctl`、`/usr/libexec/xrsense-sense`、`/etc/init.d/xrsense`、
`/usr/share/xrsense/*`、`/usr/share/luci/menu.d/luci-app-xrsense.json`、
`/usr/share/rpcd/acl.d/luci-app-xrsense.json`、`/www/luci-static/resources/view/xrsense.js`。
运行期仅写 `/tmp/xrsense/`（`live.json`、模块/接口 sha 缓存、可选 `spectrum.dump`）。

## 4. 安全、隐私与许可

- 仅通过本地 nl80211 只读查询、`iw` 回退查询与本地 debugfs 抓取工作；不上传数据，
  只有手动点击“下载 .dump”才会离开路由器。
- 页面显示的 MAC 地址属于个人信息：请仅用于自有或已授权场所，不要把含真实 MAC 的截图/日志公开。
- 不提供身份识别、面部特征、生命体征、连续坐标跟踪；这些能力超出本插件与 WiFi 的物理边界
  （见 [`wifi_sensing_capabilities.md`](wifi_sensing_capabilities.md)）。
- 包内代码 MIT 许可；内置 `mt7996e.ko` 基于 OpenWrt/ImmortalWrt mt76（BSD-3-Clause-Clear）
  加频谱 IQ 补丁（上游 RFC v2：Benjamin Koerner、Harshal Gohel），内核模块分发遵守 GPL-2.0；
  详见包内 `/usr/share/xrsense/NOTICE` 与仓库根目录 `NOTICE`。
- APK 未使用固件构建密钥签名，因此安装时需 `--allow-untrusted`；请核对发布页 `SHA256SUMS`。

## 5. 从源码构建

前置：已运行 `firmware/scripts/build_in_docker.sh` 生成 `firmware/out/mt7996e.ko`
（sha256 需与上文一致），并存在 Docker 卷 `xrs-fw-cache`（含 OpenWrt 构建树的宿主 `apk` 工具）。

```bash
bash firmware/scripts/build_plugin.sh
# 输出：firmware/out/luci-app-xrsense-1.1.0-r1.apk
# 可选版本号：XRS_PLUGIN_VERSION=1.1.0-r2 bash firmware/scripts/build_plugin.sh
```

插件源码位于 `firmware/openwrt/luci-app-xrsense/`：

```
Makefile                                     OpenWrt 包定义（备用构建入口）
files/usr/libexec/xrsense-sense              路由器端 10 Hz 感知守护进程（ucode + nl80211）
files/etc/init.d/xrsense                     procd 服务（开机自启、异常重启）
files/usr/libexec/xrsense-ctl                路由器端控制脚本（status/capture/dump/module）
files/www/luci-static/resources/view/xrsense.js  LuCI 页面（原生 JS，无外部依赖，5 视图深色仪表盘）
files/usr/share/luci/menu.d/luci-app-xrsense.json    菜单注册
files/usr/share/rpcd/acl.d/luci-app-xrsense.json     rpcd ACL（仅授权 xrsense-ctl）
files/usr/share/xrsense/NOTICE               许可与归属说明
```

`build_plugin.sh` 用宿主 `apk mkpkg` 直接打包（以 root 身份生成 root:root 属主文件），
不触发依赖重编；输出为 apk-tools v3（ADB）格式，适用于 ImmortalWrt 2025.x/26.x。
包内嵌 `post-install` / `post-upgrade` / `post-deinstall` 脚本：安装/升级时清理
`/tmp/luci-indexcache*`、重载 `rpcd`、启用并重启 `xrsense`；卸载时停止并禁用服务、
清理运行期文件。

## 6. 验证记录（参考 XR1710G 实测）

- 安装（`1.1.0-r1`）：`apk add --allow-untrusted --no-network /tmp/luci-app-xrsense-1.1.0-r1.apk`
  成功（`1.0.2-r1 -> 1.1.0-r1`），文件属主 `root:root`，`xrsense-sense` 与 `xrsense-ctl`
  可执行；`/etc/init.d/xrsense status` 为 `running`，`/etc/rc.d/S80xrsense`、
  `/etc/rc.d/K10xrsense` 已建立；LuCI 静态视图 HTTP 200（未登录访问插件页为 403，符合预期）；
- 守护进程：`/tmp/xrsense/live.json` 自动生成并约 10 Hz 刷新（`rate_hz≈10.2`，
  `sample_ms≈0.26–0.36`，`errors=0`）；无关联终端时
  `status=no_clients / reason=no_clients / station_count=0`；
  `/usr/libexec/xrsense-ctl status` 返回 `sense.available=true`、
  `interface.source="sense"`、`system.cpu_temp_c` 正常；
- 守护进程资源（30 s 采样）：单核 CPU 0.29 s（约 1%），`VmRSS≈1.5 MB`，
  温度 `cpu-thermal 66.7°C / cpu-die 73.9°C`（升级前 66.3°C，无温升）；
- 算法进退验证（路由器上以合成站点数据驱动同一份 `xrsense-sense` 代码，51 s、505 ticks、
  0 错误）：5–11 s 注入 ±3 dB 波动 → `presence_start`（约 6.8 s 处触发），
  之后静默约 30 s → `presence_end`（持续 35.7 s），终态 `quiet`、`motion≈0`；
- 空批次修复（Python 后端）：新增测试断言最后一批遥测后 35 s 空批次能使 `presence`
  回落、`motion<0.5`、站点状态清空，并使快照 `sensing_available=false`、
  `sensing_reason=no_clients`；`scripts/run_tests.sh` 共 30 项 pytest 通过；
- LuCI 页面渲染（本地无头 Chromium + 桩 `fs.exec`/`poll` 载入真实 `xrsense.js`）：
  无终端与有模拟站点两种状态 × 5 个视图共 7 组渲染均 `data-errors=0`；无终端时总览/横幅
  显示“无法判定”并提示连接 WiFi，有站点时显示“有人”/运动与 RSSI 曲线/站点卡片/事件表；
- 离线回退：停止 `xrsense` 服务并等待 live.json 超过 6 s 后，`xrsense-ctl status` 返回
  `sense.available=false / sense.status=offline / sense.reason=daemon_offline /
  interface.source=iw`；重新启动后恢复 `sense.available=true / source=sense`；
- 状态/模块：`compatible=true`、`model=Gemtek XR1710G`、`kernel=6.18.60`、`arch=aarch64`、
  `spectrum_ready=true`、`bundle_installed=true`、`backup_exists=true`；
- IQ 抓取：5 GHz / 20 MHz / 256×4 → 8,320 字节、2048×4 → 65,664 字节，`dropped=0`；
  `dump` 动作返回合法 JSON 与 base64（65,664 B → 87,552 字符）；
- 非法参数（samples=99999、未知 action）返回 `{"ok":false,"error":...}`；
- 浏览器端分析与 Python `iq-analyze` 对同一 2048 采样 dump 的结果一致（`n_captures=4`、
  `dropped=0`、`mean_power_db≈30.08`、`noise_floor_db≈-14.57`、`dyn_std_db≈4.727`）；
- 模块幂等安装：当前已是内置模块时返回 `already=true`，`status` 中 `spectrum_ready=true`、
  `reboot_required=false`；
- 长期运行（`1.0.1-r1`）：`status` 缓存命中约 0.08 s；并发第二次抓取返回 `capture already in progress`；
  2048×4 抓取 65,664 字节、`dump` base64 87,552 字符合法 JSON；200 次 `status` + 4 次抓取 + 4 次 dump
  压测后 overlay 用量不变（无 flash 写入）、`/tmp` 仅增加单个 dump 与小型缓存、日志/内存稳定；
  Node 模拟 200 次随机 MAC 轮换后浏览器状态仅保留当前站点。
- 资源与温度（`1.0.2-r1`）：`status` 合并为单 jq 后 20 次串行约 1.3 s（约 0.07 s CPU/次），
  输出新增 `system.cpu_temp_c` / `system.cpu_die_temp_c`；2 秒轮询 15 次（31 秒）共耗 1.06 s CPU，
  约合单核 3.4%（整机约 0.85%），期间温度基本不变；温度读数与上文阈值一致，无过热。
- 未在本轮自动验证：回滚动作（会恢复原模块并需要重启，避免中断路由器）、LuCI 登录后的
  页面交互（需要路由器管理员密码）、有真实 WiFi 终端关联时的 nl80211 站点字段实测
  （当前参考路由器没有已关联 WiFi 客户端；代码已对字段缺失/单位差异做防御性读取，
  并在无终端时明确显示“无法判定”）。
