<div align="center">

![CI](https://github.com/hamr-hub/xrsense/actions/workflows/ci.yml/badge.svg)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-3776AB.svg?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/API-FastAPI-009688.svg?logo=fastapi&logoColor=white)
![Web UI](https://img.shields.io/badge/Web%20UI-zero--dependency%20ES%20modules-22d3ee.svg)

# XRSense · XR1710G WiFi 感知分析台

**用一台 XR1710G（MediaTek MT7996AV）路由器做 WiFi 感知：人员存在、运动强度、房间区域级定位——带校准、留出评估、事件记录、数据回放、Web 分析台，以及可选的 MT7996 频谱 IQ 采集内核补丁。**

[快速开始](#快速开始) · [能力与边界](#能力与边界诚实声明) · [系统架构](docs/architecture.md) · [校准与限制](docs/calibration_and_limits.md) · [固件 T1](firmware/README.md) · [隐私与安全](#隐私安全与伦理)

<img src="docs/assets/readme-hero.jpg" alt="XRSense Web 分析台：房间分布与区域级定位" width="520" />

</div>

---

## 这是什么

XRSense 从零实现了一条可运行、可复现、可审计的 WiFi 感知流水线：

- **T0 · 链路遥测**（只读 SSH）：通过 `iw station dump` 采集已关联终端的 RSSI/ACK/速率/inactive 等链路统计，10 Hz 实时分析，**不抓包、不解密、不改动路由器配置**。
- **DSP 与检测**：滑动窗口特征、空白基线噪声标定、运动估计、存在迟滞状态机、kNN 区域分类与时间块留出评估。
- **T1 · 频谱 IQ**（可选内核模块）：MT7996 SPECTRUM UNI 命令抓取基带 IQ（debugfs → relay TLV → 用户态 FFT/动态谱），配套可复现的 Docker 交叉编译、vermagic 强校验、重启安装与回滚脚本。
- **Web 分析台**：6 个视图（总览 / 实时信号 / 房间与定位 / 事件记录 / 数据与回放 / 系统设置），零 CDN、零构建依赖，离线可用。
- **完整自检**：30 项 pytest + 合成端到端 `SELFTEST PASS`（校准 → 训练 → 存在/区域跟踪），真实采集 40 s 静默 fixture（MAC 已匿名化）回归。

> 本项目是**工程与研究导向的开源参考实现**，不是医疗、安防或人身识别产品。请先读[能力与边界](#能力与边界诚实声明)。

## 项目亮点

| 维度 | 做法 |
|---|---|
| 真实硬件闭环 | XR1710G（ImmortalWrt，内核 6.18.60，aarch64）实测：只读 SSH 10 Hz 实时采集；自编 `mt7996e.ko` 频谱模块已上机验证，`spectrum_*` debugfs 节点齐全，真实 IQ 抓取 4 帧无丢帧（见 [`examples/iq/`](examples/iq/README.md)） |
| 可复现固件 | 固定固件提交 `699e36add6e7e0356436373e7377760dc6cc5987` + mt76 `0936617d`，Docker 交叉编译只产出 `mt7996e.ko`；vermagic 校验不匹配即中止；安装/回滚默认干跑 |
| 诚实的数据标注 | 合成数据端到端标记 `source="synthetic"`，Web 顶部常驻 **SYNTHETIC** 横幅；合成精度不代表实测精度 |
| 可解释的评估 | 区域模型使用 **time-block holdout**（每 3 个窗口留 1），输出混淆矩阵/每类 P/R/F1/噪声尺度，而不是随机切分造成的虚高 |
| 零依赖前端 | 原生 ES modules + Canvas，无 npm、无 CDN、无外部字体，内网/离线环境可直接运行 |
| 隐私优先 | 只读查询、不抓包；数据保留默认 72 h；示例与 fixture 已脱敏；不提供呼吸/心率/跌倒/连续坐标/动物识别 |

## 能力与边界（诚实声明）

**能做（当前实测/验证范围）**

- ✅ 已关联终端的**运动强度**与**存在/离开**检测（带进入/退出阈值与迟滞防抖）
- ✅ 单个路由器覆盖范围内的**区域级粗定位**（如沙发区 / 书桌区 / 门口区，不输出连续坐标）
- ✅ 空白基线噪声标定（真实 40 s 静默数据：运动指数中位 0.74 → 0.38，p90 2.23 → 0.86）
- ✅ 事件记录、JSONL 录制/回放、CSV 导出、模型留出评估
- ✅ MT7996 频谱 IQ 抓取与分析（T1，5 GHz / 20 MHz / 256 与 2048 采样均验证）

**不能做 / 不承诺**

- ❌ 呼吸、心率、跌倒检测、个体身份识别、动物种类识别、连续坐标追踪
- ❌ 无已关联终端的房间：T0 依赖 `iw station dump`，没有关联终端时没有输入（这是 T0 与 CSI 的本质区别）
- ❌ 跨房间穿墙高精度定位；单路由器只有区域级粒度
- ❌ 合成数据的精度指标不可外推到真实环境；T1 频谱 IQ 尚未做人物感知的精度标定

详细限制、校准流程与参数说明见 [`docs/calibration_and_limits.md`](docs/calibration_and_limits.md)；算法与数据流见 [`docs/architecture.md`](docs/architecture.md)；能力分级、物理上限与 CSI/UWB/mmWave/视觉路线对比见 [`docs/wifi_sensing_capabilities.md`](docs/wifi_sensing_capabilities.md)。

## 快速开始

需要 Python 3.12+；可选：Docker（仅固件交叉编译需要）、一台可 SSH 的 XR1710G。

```bash
git clone https://github.com/hamr-hub/xrsense.git
cd xrsense

python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# 1) 只读实时采集（默认连接 192.168.1.1:22 / 接口 ap-mld0；可在设置页或环境变量修改）
scripts/run_server.sh
# 打开 http://127.0.0.1:8765

# 2) 合成演示（不连路由器；界面显示 SYNTHETIC 横幅）
XRS_SOURCE=synthetic scripts/run_server.sh

# 3) 局域网访问（可选）
scripts/run_server.sh --host 0.0.0.0 --port 8765   # 然后访问 http://<本机局域网IP>:8765/
```

常用环境变量：`XRS_SOURCE=live|synthetic|idle|replay`、`XRS_ROUTER_HOST`、`XRS_ROUTER_PORT`、`XRS_DATA_DIR`（默认 `./data`）。
真实环境首次使用：**先做空白基线校准，再逐区域采集并训练模型**（步骤见 [`docs/calibration_and_limits.md`](docs/calibration_and_limits.md) §2）。

### 自检与测试

```bash
scripts/run_tests.sh        # pytest（30 项，约 10 s，不触碰路由器）
scripts/selftest.sh         # 合成端到端（校准→训练→存在/区域跟踪），约 95 s
```

### CLI

```bash
PYTHONPATH=backend python -m xrs.cli serve --host 127.0.0.1 --port 8765
PYTHONPATH=backend python -m xrs.cli collect --mode live --duration 30
PYTHONPATH=backend python -m xrs.cli collect --mode synthetic --duration 30
PYTHONPATH=backend python -m xrs.cli selftest
PYTHONPATH=backend python -m xrs.cli iq-analyze examples/iq/iq-live-5g-20m.dump
```

## Web 分析台

| 视图 | 内容 |
|---|---|
| **总览** | 人员状态（有人/无人/已持续）、当前位置与置信度、运动指数仪表（含进入/退出阈值刻度）、数据源卡片；运动指数曲线、各站 ACK RSSI 曲线、房间分区图、最近事件、已连接站点列表 |
| **实时信号** | 站点选择；ACK avg / signal avg、RX/TX 速率、inactive 曲线；去 6 s 慢变化的 STFT 动态分量时频谱（瀑布图）；当前站点原始遥测表 |
| **房间与定位** | 可拖拽编辑房间地图；校准向导（空白基线 + 逐区域采集）；训练模型；留出指标（准确率、Macro F1、混淆矩阵、每类指标、噪声尺度）；校准记录管理 |
| **事件记录** | 24h 统计（进入/离开/区域切换/有人总时长）；可按类型筛选的事件时间线 |
| **数据与回放** | 切换数据源（live/synthetic/idle）；JSONL 录制/停止/列表/回放/下载/删除；样本 CSV 导出；数据库计数 |
| **系统设置** | 实时状态与原始 JSON；采集与检测参数表单（改路由器/接口/poll_hz/数据源会重连采集）；T0/T1/T2 管线说明与限制声明 |

所有视图在合成源或未训练模型时都明确标注。API 速查（默认 `127.0.0.1:8765`）：

`GET /api/health` · `/api/status` · `/api/snapshot` · `/api/history` · `/api/settings`（GET/PUT）·
`POST /api/source` · `/api/zones`（GET/PUT）· `/api/calibrations` · `POST /api/calibration/start|stop` ·
`POST /api/model/train` · `GET /api/model` · `/api/recordings*` · `/api/events` · `/api/spectrogram` ·
`/api/stations` · `/api/export/samples.csv` · `WS /ws/live`

## 固件 T1：MT7996 频谱 IQ（可选，高风险，默认干跑）

> 只有需要基带 IQ 时才安装内核模块；T0 只读采集不需要任何固件改动。已在参考 XR1710G 上授权安装并实测通过；**在线卸载/重载不可靠，安装与回滚统一采用「覆盖模块 + 重启」**。

```bash
# 1) Docker 交叉编译（固定固件提交，内核 6.18.60；只编译 package/kernel/mt76）
XRS_BUILD_JOBS=4 firmware/scripts/build_in_docker.sh
# 产物：firmware/out/mt7996e.ko（vermagic=6.18.60 SMP mod_unload aarch64）

# 2) 只读检查 + 打印计划（不会改路由器）
firmware/scripts/install_module.sh firmware/out/mt7996e.ko
# 真正安装（请先确认！会重启路由器，WiFi 中断约 30–60 s）
firmware/scripts/install_module.sh --apply firmware/out/mt7996e.ko

# 3) 回滚
firmware/scripts/rollback.sh             # 干跑
firmware/scripts/rollback.sh --apply     # 覆盖备份模块并重启

# 4) 抓取 IQ（路由器上）并分析
scp -P 22 firmware/scripts/setup_iq_capture.sh root@<router-ip>:/tmp/
ssh -p 22 root@<router-ip> 'sh /tmp/setup_iq_capture.sh 5 20 256 4'
scp -P 22 root@<router-ip>:/tmp/spectrum.dump examples/iq/my-dump.dump
PYTHONPATH=backend python -m xrs.cli iq-analyze examples/iq/my-dump.dump
```

- 补丁来源与重基：上游 RFC v2（Benjamin Koerner / Harshal Gohel）→ 重基到路由器同期 mt76 `0936617d`，6.18.60 兼容修正与事件分发修复均已记录在 [`firmware/README.md`](firmware/README.md)。
- 固件源码、构建日志与 `mt7996e.ko` 产物不入库（`firmware/out/` 已 gitignore）；请按文档自行构建并核对 vermagic/sha256。
- 实机验证结果：`spectrum_trigger / band / bandwidth / samples / gain / repeat / available_gains / data0` 节点齐全；5 GHz / 20 MHz / 256 采样 × 4 帧（8,320 字节，`dropped=0`）与 2048 采样 × 4 帧（65,664 字节，`dropped=0`），样本见 [`examples/iq/`](examples/iq/README.md)。

## ImmortalWrt 插件（XR1710G，Release 安装包）

针对 XR1710G（ImmortalWrt 20261203 / 内核 6.18.60 / aarch64）提供一个可直接安装的 LuCI 插件
`luci-app-xrsense`（apk-tools v3 `.apk`）：内置 10 Hz 感知守护进程（ucode + nl80211，无终端时
明确显示“无法判定”而不是误报“无人”），LuCI 页面为与桌面 Web 分析台统一的 5 视图深色仪表盘
（总览 / 实时信号 / 事件记录 / 频谱抓取 / 系统与模块），支持一键抓取 T1 频谱 IQ 并在浏览器内
查看 FFT 预览与下载 dump；内置频谱补丁模块，按需启用（先备份原模块，可一键回滚；写入后需重启生效）。

```bash
# 从 GitHub Releases 下载 luci-app-xrsense-1.1.0-r1.apk 后：
scp luci-app-xrsense-1.1.0-r1.apk root@<router-ip>:/tmp/
ssh root@<router-ip> 'apk add --allow-untrusted /tmp/luci-app-xrsense-1.1.0-r1.apk'
# 打开 LuCI → 服务 → XRSense
```

安装、使用、回滚与构建说明见 [`docs/immortalwrt_plugin.md`](docs/immortalwrt_plugin.md)；
发布包与 `SHA256SUMS` 见 [GitHub Releases](https://github.com/hamr-hub/xrsense/releases)。

## 仓库结构

```
backend/xrs/       采集器（router_ssh/simulator/replay）、特征、kNN、检测器、管线、API、IQ 分析、自检、CLI
web/               index.html · css/styles.css · js/app.js · js/charts.js（零依赖）
firmware/          patches/ · docker/ · scripts/ · openwrt/luci-app-xrsense/（LuCI 插件源码）· README.md
docs/              architecture.md · calibration_and_limits.md · wifi_sensing_capabilities.md · immortalwrt_plugin.md · assets/readme-hero.jpg
examples/iq/       真实抓取的 IQ dump + 说明
tests/             30 个 pytest 用例 + 40 s 静默真实采集 fixture（MAC 已匿名化）
scripts/           run_server.sh · run_tests.sh · selftest.sh
data/              运行时数据（SQLite、zones.json、recordings/）—— 已 gitignore，默认 72 h 清理原始样本
```

## 隐私、安全与伦理

- **只读优先**：T0 只通过 SSH 执行 `iw` 查询，不抓包、不解密、不修改路由器配置；不采集应用层内容。
- **数据最小化**：只保存链路统计与必要的区域/模型数据；原始样本默认保留 72 h（`history_keep_hours`）。
- **MAC 与网络信息**：数据库与界面会包含已关联终端的 MAC 地址（个人信息）。公开演示或提交 issue 前请脱敏；仓库内的 fixture 已把真实 MAC 替换为本地管理地址 `02:00:00:00:00:0x`，文档与脚本不含任何真实局域网地址/SSID/口令。
- **凭据**：SSH 密钥、路由器口令、GitHub Token 一律不写入仓库或 `data/config.json`；推荐使用 SSH key 与最小权限账号。
- **固件风险**：自编内核模块会重启路由器并短暂中断 WiFi；安装脚本默认干跑、校验 vermagic、备份原模块，回滚走「覆盖备份 + 重启」。请在有线网络、可物理接触设备的条件下操作。
- **伦理边界**：WiFi 感知涉及房间内人员活动信息，请在**知情同意**的前提下部署于自有/授权场所；不用于未告知的监控、身份识别、医疗诊断或人身安全关键系统。

漏洞与安全问题请按 [`SECURITY.md`](SECURITY.md) 私下报告。

## 参与贡献

欢迎 issue / PR！请先阅读 [`CONTRIBUTING.md`](CONTRIBUTING.md) 与 [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)。提交前请确认：

- `scripts/run_tests.sh` 与 `scripts/selftest.sh` 通过；
- 新增 fixture/截图已脱敏（无真实 MAC/SSID/IP/密钥/个人信息）；
- 固件相关改动说明内核版本、mt76 提交、vermagic 与回滚路径。

## English Overview

XRSense turns a single XR1710G (MediaTek MT7996AV) router into a reproducible WiFi sensing station. It collects read-only link telemetry over SSH (`iw station dump`), performs calibrated motion/presence detection and zone-level localization (kNN with time-block holdout), and ships a zero-dependency Web console (FastAPI + SQLite + NumPy backend). An optional kernel patch adds MT7996 spectrum IQ capture via debugfs/relay TLV with reproducible Docker cross-compilation and reboot-based install/rollback. The project is an engineering/research reference, **not** a medical or security product: it does not do breathing/heart-rate/fall detection, identity recognition, continuous tracking, or animal classification, and synthetic accuracy is explicitly labeled and never presented as real-world accuracy. For the physics limits and a comparison of WiFi CSI, UWB, mmWave and vision approaches (including why facial features are out of scope), see [`docs/wifi_sensing_capabilities.md`](docs/wifi_sensing_capabilities.md).

## 许可证与致谢

- 本项目原创代码、前端、脚本与文档采用 **MIT License**，见 [`LICENSE`](LICENSE)。
- `firmware/patches/` 中的 MT7996 频谱补丁来自上游 Linux/mt76 RFC v2（Benjamin Koerner、Harshal Gohel 等），新增文件带 `BSD-3-Clause-Clear` SPDX 标识，mt76 为 Dual BSD/GPL；重基补丁保留上游归属与许可，详见 [`NOTICE`](NOTICE)。ImmortalWrt / OpenWrt / mt76 为各自独立项目，本仓库不内嵌其源码。
- 感谢所有让 WiFi 感知研究保持透明、可复现与尊重隐私的开源工作。
