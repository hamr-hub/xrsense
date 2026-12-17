# 系统架构与算法说明

## 1. 总览

```
                    ┌──────────────────────────── XR1710G (ImmortalWrt, aarch64) ───────────────────────────┐
                    │  phy0 MT7996AV: radio0 2.4G / radio1 5G(160MHz) / radio2 6G(禁用)                        │
                    │  AP 接口 ap-mld0 (MLO)  ── iw dev ap-mld0 station dump (只读) ──┐                         │
                    │  [T1 可选] mt7996e.ko + 频谱 IQ 补丁 → debugfs .../mt76/spectrum_data0 (relay)          │
                    └───────────────────────────────────────────────────────────────┼─────────────────────────┘
                                                                                    │ SSH (paramiko, 10 Hz)
   ┌────────────────────────────────────────────────────────────────────────────────▼─────────────────────────┐
   │ backend/xrs                                                                                               │
   │  collectors/  router_ssh.py (T0)   simulator.py (synthetic)   replay.py (JSONL 回放)                        │
   │      │ 每个 poll 输出 2 条样本 (每站 1 条): ts, signal, signal_avg, ack, ack_avg, rx/tx_kbps, inactive_ms …   │
   │      ▼                                                                                                    │
   │  pipeline.py  SensePipeline                                                                               │
   │    ring buffer (deque) ──► detectors.MotionEstimator ──► PresenceTracker ──► ZoneTracker ──► kNN(ZoneModel) │
   │         │                       │(高通波动指数)             │(迟滞状态机)          │(窗口特征)                 │
   │         │                       └──────────────► features.extract_window (每站 10 维, 2.5 s 窗) ────────────┤
   │         ├─► db.py (SQLite WAL: samples / states / events / calibrations / features / models / recordings)   │
   │         ├─► WS /ws/live 广播 tick / event                                                                  │
   │         └─► api.py (FastAPI REST + WebSocket + 静态 Web UI)                                                │
   │  iq.py  MT7996 频谱 IQ dump 解析(TLV) → FFT → 动态谱特征 (T1 分析工具, xrs.cli iq-analyze)                    │
   └───────────────────────────────────────────────────────────────────────────────────────────────────────────┘
   web/  原生 ES module + Canvas 前端 (无 CDN/无构建步骤): 总览 / 实时信号 / 房间与定位 / 事件记录 / 数据与回放 / 系统设置
```

设计原则：

- **分层诚实**：T0（链路统计）立即可用但只做粗粒度区域级感知；T1（MT7996 频谱 IQ）已在参考 XR1710G 上授权安装并实测通过（安装会重启路由器，回滚见 `rollback.sh`）；T2（CSI）MT7996 无公开实现，可用 ESP32-C6 辅助节点扩展。
- **只读优先**：T0 仅通过 SSH 执行 `printf '@T '; cut -d' ' -f1 /proc/uptime; iw dev ap-mld0 station dump; echo '@E'`，不改路由器任何配置。
- **合成数据显式标记**：`source="synthetic"` 贯穿样本、状态、事件、校准、模型与 UI 横幅，不冒充实测精度。
- **可解释、可复现**：所有阈值可在“系统设置”里调整并持久化；校准样本/模型/事件/原始样本都落 SQLite 或 JSONL；内置 selftest 与 27 个单元/接口测试。
- **零外部前端依赖**：前端无 CDN、无 npm 构建，离线可用。

## 2. 数据采集（T0）

`collectors/router_ssh.py`

- SSH 认证：用户 SSH key（BatchMode，免密）。连接失败时指数退避重连（1s→30s），状态暴露在 `/api/status.source_status`（connected / latency_ms / rate_hz / polls / fails / last_error / channel）。
- 单次轮询在同一条 shell 命令里先打印 `/proc/uptime` 作为路由器时间戳锚点，再输出 `iw dev <iface> station dump`，用 `@T`/`@E` 包裹以便稳定解析；避免多次 SSH 往返。
- 解析字段：`signal`, `signal avg`, `ack signal`, `avg ack signal`, `rx bitrate`, `tx bitrate`, `inactive time`, `tx retries`, `tx packets`, `rx packets`, `tx failed`, `connected time` 等（`parse_station_dump` 纯函数，可单测）。
- 每 20 次轮询再读一次 `iw dev <iface> info` 刷新 `freq_mhz / width_mhz`。
- 采样率默认 10 Hz。实测 SSH 轮询能力可达 ~180 Hz，10 Hz 是为了数据库体积与稳定性留足余量。
- 路由器为 busybox（无 python、sleep 不支持小数/无 usleep），所以全部解析在采集主机（本机）完成。

### 2.1 为什么只用 `ack_avg` 与 `signal_avg` 做运动主特征

- `signal`（单帧 RSSI）抖动可达数 dB，主要是测量噪声，已实测（活跃站 ack_avg std≈1.19 而 signal 抖动更大）。
- `ack_avg`（平均 ACK RSSI）与 `signal_avg` 由固件平滑，对多径/人体遮挡引起的信道变化更敏感，同时在空闲时更稳。
- `rx_kbps` 离散成 MCS 档位（6/43/86/144/216/288/432/576/720/960），只以 `log2` 差分小权重（0.25，贡献上限 0.8）纳入，避免速率档位跳变主导运动指数。
- `inactive_ms >= 5000 ms` 的站点判为休眠，不参与运动平均（真实路由器上休眠站 inactive 可达 81 s）；活跃站实测 inactive 中位数约 130 ms（<5000 ms 占 100%）。

## 3. 运动指数（MotionEstimator）

每站独立维护慢速 EWMA（τ_slow = 8 s），高通分量：

```
hp_ack = ack_avg − slow_ack
hp_sig = signal_avg − slow_sig
hp_rx  = log2(rx_kbps) − slow_logrx

z = 0.6·|hp_ack|/s_ack + 0.4·|hp_sig|/s_sig + 0.25·min(0.8, |hp_rx|)       (截断到 [0, 6])
motion = EWMA_fast( mean_{active stations} z ),  τ_fast = 0.9 s
```

- `s_ack, s_sig` 是每站噪声尺度，默认 1.0；有空白基线校准后由模型 `noise_scales` 提供。
- 启动前 5 s 为 warm-up：`fast_z` 直接跟随环境，期间不驱动存在/区域状态机，避免冷启动误报。
- 运动指数是**无量纲相对量**，UI 显示范围 0–3。

### 3.1 空白基线噪声尺度标定（重要）

直接用空白窗口内的 ack/signal 标准差（×2.2）在**量化数据**上会低估：ack_avg 是整数 dBm，单次 ±1 dB 跳变会让瞬时 z 达到 ~1.0。实测 40 s 真实静默数据（`tests/fixtures/live_quiet_40s.jsonl`，活跃站 ack_avg 在 −60…−55 间缓慢变化）：

| 状态 | 运动指数中位数 | p90 | max |
|---|---|---|---|
| 未标定（scale=1.0） | 0.74 | 2.23 | 2.52 |
| 空白基线标定后（活跃站 scale=2.93） | 0.38 | 0.86 | 0.96 |

因此训练模型时（`SensePipeline._baseline_motion_scales`）会把空白基线校准期间落库的**原始样本**按同样的 MotionEstimator 回放一遍，取每站 z 的中位数 m0，令 `scale = clamp(m0 / 0.30, 1, 20)`，把空房间的噪声底压到 0.30 附近（默认退出阈值 0.5、进入阈值 1.0）。没有空白基线样本时，退化到用 `empty` 类特征窗口的 ack_std/sig_std×2.2（下限 1.0）。

## 4. 存在检测（PresenceTracker，迟滞状态机）

- 进入：`motion > motion_enter (1.0)` 连续持续 `presence_enter_s (1.5 s)` → 产生 `presence_start` 事件。
- 保持/退出：存在期间 `motion > motion_exit (0.5)` 会刷新 `last_activity`；若超过 `presence_exit_s (30 s)` 没有活动 → 产生 `presence_end` 事件（DB 行 + WS 推送），`presence_start` 行同时写入 `ts_end` 与 `duration_s`。
- 默认 30 s 退出是保守值（真实空房间需要空白基线标定才能稳定退出；见 §3.1）；selftest 用 3.5 s 加速验证。
- 局限：单路由链路统计对“静止的人”信号很弱，静止时依赖残余运动（如呼吸引起的微小波动，在 T0 下通常低于阈值）；本系统在 T0 下把“静止存在”当作保持期，不做精细生命体征。

## 5. 区域定位（ZoneTracker + kNN）

- 窗口：`zone_window_s = 2.5 s`，跳步 `zone_hop_s = 1.25 s`，只使用最近 `window + hop` 的环形缓冲样本，延迟有限。
- 每站 10 维特征（`features.STATION_FEATURES` + present）：
  `ack_med, ack_std, sig_med, sig_std, logrx_med, logrx_std, rx_switch, retry_rate, inactive_med, present`
  （多站按 MAC 排序拼接；站点缺失时 present=0 并用 0 填充）。
- 模型：标准化后距离加权 kNN（k=5），输出 label / confidence / probs / margin。label 为 `empty` 或区域 id（如 `zoneA`）。
- 时序稳定：`zone_min_confidence = 0.55`，同一 label 连续 `zone_stable_n = 2` 次才切换 → `zone_change` 事件；超过 `stale_after_s = 8 s` 无有效预测则清空；presence=False 立即清空区域。
- 模型持久化在 SQLite `models` 表，重启后自动加载并应用 `noise_scales`。
- **留出评估**（训练时自动做）：总窗口 ≥12 且每类 ≥3 时，每类按时间排序每 3 个窗口留 1 个做 time-block holdout；否则 leave-one-out。指标含 accuracy、macro F1、混淆矩阵、每类 precision/recall/F1/support、评估方法名，全部写入模型并展示在“房间与定位”页混淆矩阵中。

## 6. 校准流程

1. 在“房间与定位”页为每个区域（和空白）逐一点“开始校准”，在房间里对应位置站立/走动 15–30 s 后“停止并保存”；每 1.25 s 落一个特征窗口（`features` 表，带 `calib_id/label/zone/source`）。
2. 点击“训练定位模型”：≥2 个类别才能训练；保存模型、应用噪声尺度、重置区域跟踪。
3. 合成数据源下，开始校准时模拟器会被**钉在**当前校准目标（空白或所选区域）以免场景轮播导致标签错位；横幅始终标注 SYNTHETIC。
4. 删除校准记录会级联删除其特征窗口。

## 7. 事件与统计

- 事件类型：`presence_start`、`presence_end`、`zone_change`、`model_trained`、`source_changed`、`zones_updated`（后两者按需写入）。
- 统计（`/api/events` 返回）：24h 各类型次数、有人总时长（按 presence_start 的 `[ts_start, ts_end)` 累加）。

## 8. 存储（SQLite WAL）

| 表 | 内容 | 保留策略 |
|---|---|---|
| samples | 每站每次轮询一行（宽表） | ticker 每 >300 s 清理超过 `history_keep_hours`（默认 72 h） |
| states | 状态快照（db_hz 5 Hz） | 同上 |
| events | 事件行 | 同上（随 prune） |
| calibrations | 校准会话（label/zone/source/notes/started/ended） | 手动删除 |
| features | 特征窗口（JSON 向量 + label） | 随校准删除级联 |
| models | kNN 模型 JSON（含 metrics/noise_scales） | 保留最新 |
| recordings | 录制 JSONL 文件元数据 | 手动删除文件 |

## 9. 频谱 IQ（T1）

- 来源：LKML RFC v2 补丁 “[PATCH RFC mt76-next v2 2/2] wifi: mt76: mt7996: spectrum IQ capture”（Benjamin Koerner / Harshal Gohel）。固件侧通过 SPECTRUM UNI 命令（0x30）抓取基带 IQ，经 relay 通道 `spectrum_data0` 以 TLV 输出。
- 固件补丁已**重基**到与路由器同期（固件提交 `699e36add6`，内核 6.18.60）的 mt76 提交 `0936617dc529ff9da0385221d3fa6de732231177`（`PKG_RELEASE:=13`），并改为自包含（本地定义 `spectrum_capture_tlv` 与 `MT7996_SPECTRUM_CAPTURE_TYPE = 5`，不依赖 OpenWrt 内核没有的 `include/net/spectrum.h`）。重基过程中 4 个上下文不匹配的 hunk（`mt76_connac_mcu.h` 事件枚举、`mt7996/init.c` 三处钩子、`mt7996/mcu.h` 结构体追加）已按源码手工并入。注意仓库 master HEAD 已升到内核 6.18.66 + mt76 `d51a5f8f`（`PKG_RELEASE:=28`），与路由器 vermagic 不兼容，构建脚本已固定到 `699e36add6` 并校验 `kernelversion == 6.18.60`。为兼容 6.18.60，补丁已移除新内核的稀疏注解宏（`__guarded_by`/`__pt_guarded_by`/`context_unsafe`/`__context_unsafe`）并在 `mt7996/mcu.c` 保留 `mt7996_mcu_rx_spectrum_event()` 前向声明；重基时还发现并修复了事件分发位置错误（`MCU_UNI_EVENT_SPECTRUM` 应挂在 `mt7996_mcu_uni_rx_unsolicited_event()`，误挂旧版 handler 会导致 `-EAGAIN`/无数据）。最终模块（sha256 `f9b4526eaec041c1e5b442348e49e2d029de36d882f7eb9e9ac55d9a5d89a4a9`，`vermagic=6.18.60 SMP mod_unload aarch64`）已安装到路由器并通过真实 IQ 抓取验证（5 GHz / 20 MHz / 256 采样 / 4 帧，8320 字节，见 `firmware/README.md` §5）。
- 用户态解析：`backend/xrs/iq.py` 按 packed 结构解析 TLV（32 字节头 + N×{le32 i, le32 q}），Hann 窗 FFT 得功率谱；动态分量 `dyn_std_db` 只在占用子带（高于均值谱峰值 30 dB 内）上统计，避免 ADC 量化噪声底在 dB 域虚高动态标准差。CLI：`xrs.cli iq-analyze <dump>`。

## 10. 实时性预算

- 采样 10 Hz；运动指数随每个 batch 更新；状态快照 WS 推送 ≤0.18 s 间隔（约 5.5 Hz）；Web 端 4 Hz 重绘 Canvas；DB 写 samples 10 Hz、states 5 Hz。
- 单次 poll 在路由器 ~10–25 ms（含 SSH exec），在本机 <1 ms 解析；内存环形缓冲按 `max(60 s, 12×window_s)×poll_hz` 限制。

## 11. 目录结构

```
backend/xrs/
  config.py      Settings / zones.json 读写
  db.py          SQLite 存储层
  collectors/    router_ssh.py · simulator.py · replay.py
  features.py    特征布局与窗口特征
  classifier.py  kNN 区域模型与留出评估
  detectors.py   MotionEstimator · PresenceTracker · ZoneTracker · spectrogram
  pipeline.py    SensePipeline（采集→检测→存储→事件→WS→校准/训练/录制）
  api.py         FastAPI 路由 + WebSocket + 静态站点
  iq.py          MT7996 IQ TLV 解析与谱分析
  selftest.py    合成端到端自检
  cli.py         serve / collect / selftest / iq-analyze
web/             index.html · css/styles.css · js/app.js · js/charts.js
firmware/        patches/ · docker/ · scripts/ · out/ · README.md
tests/           pytest 套件 + 真实 40 s 静默固件数据 fixture
scripts/         run_server.sh · selftest.sh · run_tests.sh
docs/            architecture.md · calibration_and_limits.md
```
