# T1：MT7996 频谱 IQ 采集（固件补丁 + 构建/安装/回滚）

目标：让 XR1710G（MT7996AV）暴露 `/sys/kernel/debug/ieee80211/phy0/mt76/spectrum_*`，
可抓取基带 IQ 采样（relay → TLV → 用户态 FFT / 动态谱），由 `xrs.cli iq-analyze` 分析。

> **现状（2026-12-17 已安装并实测）**：模块已按用户授权安装到 XR1710G，当前运行版本 sha256 `f9b4526eaec041c1e5b442348e49e2d029de36d882f7eb9e9ac55d9a5d89a4a9`（473,360 字节，`vermagic=6.18.60 SMP mod_unload aarch64`），`/sys/kernel/debug/ieee80211/phy0/mt76/spectrum_*` 节点齐全，WiFi AP `ap-mld0` 正常；真实频谱 IQ 抓取成功（5 GHz / 20 MHz / 256 采样 / 4 帧，8320 字节，无丢帧，见 §5）。原始模块备份保留在 `/root/xrs-backup/mt7996e.ko.orig`（sha256 `57f54051b85dd9aa40687ea1cf2d6d4637d1982868829f2b371788dca995b001`），可随时用 `rollback.sh --apply` 回滚。

> **想直接安装？** 可用 LuCI 插件包 `luci-app-xrsense`（内置本模块 + T0 监测 + IQ 抓取页面），
> 见 [`../docs/immortalwrt_plugin.md`](../docs/immortalwrt_plugin.md)。

## 1. 补丁来源与重基

- 上游 RFC v2（2026-12，LKML / lists.infradead）：Benjamin Koerner、Harshal Gohel
  “wifi: mt76: mt7996: spectrum IQ capture”，通过固件 SPECTRUM UNI 命令（0x30）抓取基带 IQ。
- 原始邮件补丁保留在：
  - `patches/0000-wifi-make-ath-spectrum-capture-format-reusable.patch`（内核通用化，ath 驱动 + `include/net/spectrum.h`）
  - `patches/0001-mt76-mt7996-spectrum-iq-capture-v2.patch`（mt76 驱动，原始版本，路径前缀 `drivers/net/wireless/mediatek/mt76/`）
- **OpenWrt 可直接使用的重基版本**：`patches/openwrt-mt76/999zzz-wifi-mt76-mt7996-spectrum-iq-capture.patch`
  - 基于**路由器固件同期**的 mt76 提交 `0936617dc529ff9da0385221d3fa6de732231177`（`699e36add6` 固件树 `package/kernel/mt76/Makefile`：`PKG_SOURCE_VERSION:=0936617d…`，`PKG_RELEASE:=13`，内核 `6.18.60`）重基；
  - 注意：仓库 master HEAD（`995de50`，12-15）已升到内核 `6.18.66` + mt76 `d51a5f8f`（`PKG_RELEASE:=28`），**不能**用来构建本路由器可加载的模块（vermagic 会不匹配）。路由器构建号 `68b411b46d` 在公开仓库历史中已不存在，因此固定到同日期的 `699e36add6e7e0356436373e7377760dc6cc5987`（12-03 17:25，内核 6.18.60，与路由器模块时间戳 12-03 19:53 吻合）；
  - 4 个上下文漂移的 hunk（`mt76_connac_mcu.h` 事件枚举、`mt7996/init.c` 三处注册/卸载钩子、`mt7996/mcu.h` 结构体追加）已手工并入 `0936617d`；
  - **自包含**：OpenWrt 6.18 内核树没有 `include/net/spectrum.h`，也不构建 ath 驱动，因此把 `spectrum_capture_tlv` 与 `MT7996_SPECTRUM_CAPTURE_TYPE = 5` 定义移入 `mt7996/spectrum.h` 本地（与 `backend/xrs/iq.py` 解析器一致）；不需要改内核树，只构建 `package/kernel/mt76`；
  - 已在本机对干净的 `openwrt/mt76@0936617d` 验证：`git apply --check -p1` 通过；
  - **6.18.60 兼容修正**（首次完整编译时发现并修复）：补丁原带较新内核的稀疏注解 `__guarded_by`/`__pt_guarded_by`/`context_unsafe`/`__context_unsafe`，6.18.60 无这些宏，已移除（纯编译期注解，不影响逻辑）；`mt7996/mcu.c` 保留 `mt7996_mcu_rx_spectrum_event()` 前向声明；
  - **事件分发修复（首次上机实测发现并修复）**：重基时误把 `case MCU_UNI_EVENT_SPECTRUM:` 加进了旧版 `mt7996_mcu_rx_unsolicited_event()`；原始 RFC v2 补丁是加在 `mt7996_mcu_uni_rx_unsolicited_event()`（`case MCU_UNI_EVENT_PS_SYNC` 之后）。错误位置导致固件发来的频谱数据事件被丢弃，`spectrum_trigger=manual` 时驱动日志报 `spectrum: capture failed (-11)`（`-EAGAIN`，GET_DATA 100 ms 等待超时）、`spectrum_data0` 为空。已按原始补丁改回 UNI 事件处理函数后重新编译并上机验证通过；
  - **交叉编译产物（2026-12-17，事件分发修复后的最终版）**：`firmware/out/mt7996e.ko`（strip --strip-debug 后 473,360 字节，sha256 `f9b4526eaec041c1e5b442348e49e2d029de36d882f7eb9e9ac55d9a5d89a4a9`），未裁剪调试版 `mt7996e.debug.ko`（9,462,472 字节，sha256 `e8500acf7744dec2b71e8ab69c7991df7f81fbf80eb2677b810a6e13fbe0bb10`），`vermagic=6.18.60 SMP mod_unload aarch64`，`depends=mt76,mac80211,cfg80211,mt76-connac-lib,hwmon`，含 debugfs 节点字符串 `spectrum_trigger/spectrum_data/spectrum_band/spectrum_bandwidth/spectrum_samples/spectrum_gain/spectrum_available_gains/spectrum_repeat`；同时产出 `kmod-mt7996e-6.18.60.2026.10.28~0936617d-r13.apk`（sha256 `45d1b0edce561e67f9417d1b8546d156cacbd7982fa074a5f95de9458c0d7f34`）；补丁 sha256 `140d2649994561659af551ed0ecee8a5d444676f561742b80ba00e8dc1caa967`。

## 2. 路由器的前提（只读采集得到）

| 项 | 值 |
|---|---|
| 主机/端口 | `root@<router-ip>:22`（示例，通过 `XRS_ROUTER_HOST` / `XRS_ROUTER_PORT` 配置；SSH key 免密） |
| 系统 | ImmortalWrt naoki66 XR1710G `20261203-68b411b4`（DISTRIB_REVISION `2026-12-3-6003f6b8c3-68b411b46d`），target `airoha/an7581` |
| 内核 | `6.18.60 aarch64` |
| 原始模块（备份） | `/root/xrs-backup/mt7996e.ko.orig`，sha256 `57f54051b85dd9aa40687ea1cf2d6d4637d1982868829f2b371788dca995b001`（未改动，用于回滚） |
| 当前运行模块 | `/lib/modules/6.18.60/mt7996e.ko`，sha256 `f9b4526eaec041c1e5b442348e49e2d029de36d882f7eb9e9ac55d9a5d89a4a9`，已加载（`lsmod` 200,704 bytes in-memory），重启后仍生效 |
| 无线 | phy0 MT7996AV，radio0 2.4G / radio1 5G ch36 EHT160 / radio2 6G disabled；AP 口 `ap-mld0`（MLO） |
| 固件仓库 | `https://github.com/naoki66/ImmortalWrt-for-Gemtek-brightspeed`（原 `…-XR1710G` 重命名，HEAD `995de50`） |

**vermagic 必须完全一致**（`6.18.60 SMP mod_unload aarch64`），所以必须用与路由器相同内核版本（`6.18.60`）的固件提交与 `config.seed` 构建。构建脚本在 `make defconfig` 后会用 `make -s kernelversion` 检查内核版本，不等于 `XRS_EXPECT_KVER`（默认 `6.18.60`）时**在编译前直接失败**（`XRS_ALLOW_KVER_MISMATCH=1` 可强制）；安装脚本在上传前还会再次比较模块 vermagic，不一致直接中止。

## 3. 构建（Docker 交叉编译）

```bash
# 在项目根目录（macOS/Linux，Docker 运行中；建议 6+ 核 / 8 GB+ 内存 / 30 GB 磁盘余量）
XRS_BUILD_JOBS=4 firmware/scripts/build_in_docker.sh

# 冒烟（只做 clone + feeds + defconfig + 打印 kernelversion，不编译）:
XRS_BUILD_DRY_PREPARE=1 firmware/scripts/build_in_docker.sh
```

流程：

1. `firmware/docker/Dockerfile`：Ubuntu 24.04 + OpenWrt 构建依赖，以 uid 1000 的 `builder` 运行（OpenWrt 不建议 root 构建）。APT 默认走清华镜像（`http://mirrors.tuna.tsinghua.edu.cn/ubuntu`，可用 `--build-arg APT_MIRROR=…` 或环境变量 `XRS_APT_MIRROR` 覆盖；传空值使用 Ubuntu 官方源）。
2. `build_module.sh`（容器内）：
   - 按完整 SHA 浅拉取固件提交 `XRS_FW_REV`（默认 `699e36add6e7e0356436373e7377760dc6cc5987`，内核 6.18.60 / mt76 0936617d），带重试与 HTTP/1.1；找不到时回退到 master HEAD 并警告；
   - `./scripts/feeds update -a && ./scripts/feeds install -a`（带重试）；`cp config.seed .config`；`make defconfig`；
   - 校验 `make -s kernelversion == XRS_EXPECT_KVER`（默认 `6.18.60`），不匹配则编译前中止；
   - 把重基补丁拷入 `package/kernel/mt76/patches/`；对 mt76-only 构建默认排除 `tools/llvm-bpf`（完整 LLVM 约 4000 个编译单元，仅 BPF 包需要；`XRS_SKIP_LLVM_BPF=0` 可关闭此优化）；
   - 依次执行 `make tools/compile` → `make toolchain/compile` → `make package/kernel/mt76/compile V=s`（单独 package 目标不会自动先建 host 工具；每个阶段日志分别在 `firmware/out/tools.log`、`toolchain.log`、`build.log`）；
   - 收集 `build_dir/**/mt7996e.ko` 与 `bin/**/kmod-mt7996e.{apk,ipk}` 到 `firmware/out/`，写 `build-info.txt`（固件提交、内核版本、补丁 sha256、vermagic）。
3. 缓存卷 `xrs-fw-cache` 挂到 `/build`，第二次构建无需重新拉源/编译工具链。

产物在 `firmware/out/`：`mt7996e.ko`、`kmod-mt7996e*.apk`、`build.log`、`build-info.txt`、`vermagic.txt`。

> 若 `apk`/`ipk` 文件名/格式随固件变化，安装脚本只依赖裸 `mt7996e.ko` + `vermagic` 校验。
> 若编译报错：把 `firmware/out/build.log` 最后 80 行贴出来即可定位（常见原因是上游 mt76 在 12-09 之后新增的提交与补丁上下文冲突，需要再重基一次）。
>
> **本机完整编译结果（2026-12-17）**：
> - `XRS_BUILD_DRY_PREPARE=1` 准备阶段通过——镜像 `xrs-fw-builder:24.04` 构建成功；固件提交 `699e36add6e7e0356436373e7377760dc6cc5987` 检出成功；公开 feeds 更新/安装完成（私有 feed `naoki66_app` 匿名不可访问，脚本按设计跳过并继续）；feed 补丁应用完成（`ttyd` 补丁因 feeds 前移不适用，mt76-only 构建跳过）；`1710.config` → `make defconfig` 成功；目标板 `airoha`，推导内核版本 `6.18.60` == 路由器 `6.18.60`。
> - **完整编译通过**：`tools/compile`（排除 `tools/llvm-bpf`）→ `toolchain/compile`（binutils 2.46.1 / gcc 14.4.0 / musl 1.2.6 / linux-headers 6.18.60）→ `target/linux/compile`（先编内核，规避并行下 kmod 与 kernel `.config` 的 race）→ `package/kernel/mt76/compile`（backports 7.2 / mac80211 / mt76 0936617d + 频谱补丁）全部成功。
> - 最终产物（事件分发修复后增量重编译）：`firmware/out/mt7996e.ko`（裁剪调试信息，473,360 字节，sha256 `f9b4526eaec041c1e5b442348e49e2d029de36d882f7eb9e9ac55d9a5d89a4a9`）、`firmware/out/mt7996e.debug.ko`（未裁剪，9,462,472 字节，sha256 `e8500acf7744dec2b71e8ab69c7991df7f81fbf80eb2677b810a6e13fbe0bb10`）、`firmware/out/kmod-mt7996e-6.18.60.2026.10.28~0936617d-r13.apk`、`build-info.txt`、`vermagic.txt`（`vermagic=6.18.60 SMP mod_unload aarch64`）、各阶段日志。
> - 安装路径：`scp` 上传 → 覆盖 `/lib/modules/6.18.60/mt7996e.ko` → `sync` → 重启路由器（约 21–25 s 后 SSH 恢复）→ 核验 sha256、`spectrum_trigger` 节点、`ap-mld0` 均正常；`INSTALL_OK`。完整的先构建再安装/回滚流程已在本机验证。
> - 构建缓存位于 Docker 卷 `xrs-fw-cache`（`/build/immortalwrt`）；增量重编译只需替换补丁后 `make package/kernel/mt76/clean && make -j6 package/kernel/mt76/compile`（数分钟内完成）。

## 4. 安装 / 回滚（已实际执行，采用 复制 + 重启）

```bash
# 只读检查 + 打印计划（不会改路由器）
firmware/scripts/install_module.sh firmware/out/mt7996e.ko

# 真正安装：备份 → 上传 → 覆盖模块 → sync → 重启 → 自动核验 sha256 / spectrum 节点 / WiFi AP
firmware/scripts/install_module.sh --apply firmware/out/mt7996e.ko

# 回滚（同样走 覆盖备份模块 → sync → 重启 → 核验原模块 sha256）
firmware/scripts/rollback.sh            # 干跑
firmware/scripts/rollback.sh --apply
```

安装机制与注意事项（2026-12-17 上机验证）：

- OpenWrt 的 `/sbin/modprobe`、`/sbin/rmmod`、`/sbin/insmod` 都是 `/sbin/kmodloader` 的符号链接；`kmodloader` **不支持 `modprobe -r`**（`modprobe: unrecognized option: r`）。在线 `rmmod mt7996e` 在本机固件上也不可靠：首次尝试在线卸载/重载时路由器重启了一次（随后新模块随启动正常加载）。因此脚本改为**覆盖模块 + 主动重启**，路径可预期（SSH 约 21–25 s 恢复，WiFi 中断约 30–60 s）。
- 备份只在首次安装时创建：`/root/xrs-backup/mt7996e.ko.orig`（`mkdir -p` + 不存在才 `cp -a`），后续重装不会覆盖原始备份。
- 重启后脚本自动核验：`sha256sum /lib/modules/$KREL/mt7996e.ko` 与本地一致、`/sys/kernel/debug/ieee80211/phy*/mt76/spectrum_trigger` 存在、`iw dev` 能看到 `ap-mld0`（若 WiFi 客户端未自动重连，让设备手动重连 SSID 即可）。
- 建议从有线网络执行；不要在无人值守时执行；确认 `XRS_ROUTER_HOST` 指向目标路由器。
- 路由器的 `mt7996e.ko` 存在 flash 覆盖层（`/lib/modules/` 可写且重启持久化），重启后仍为已安装版本。

## 5. 抓取 IQ（已实测通过）

```bash
# 把脚本 scp 到路由器后执行（busybox sh）：
scp -P 22 firmware/scripts/setup_iq_capture.sh root@<router-ip>:/tmp/
ssh -p 22 root@<router-ip> 'sh /tmp/setup_iq_capture.sh 5 20 256 4'
# band=5 → 5GHz；bw=20MHz；samples=256；repeat=4。生成 /tmp/spectrum.dump（本次为 8320 字节）
# 拷回分析主机：
scp -P 22 root@<router-ip>:/tmp/spectrum.dump examples/iq/iq-live-5g-20m.dump
PYTHONPATH=backend .venv/bin/python -m xrs.cli iq-analyze examples/iq/iq-live-5g-20m.dump
```

实测记录（2026-12-17，安装最终模块并重启后）：

| 项 | 值 |
|---|---|
| 命令 | `sh /tmp/setup_iq_capture.sh 5 20 256 4` |
| dump 大小 | 8,320 字节（4 × 2,080 字节 TLV） |
| 解析结果 | 4 条 type=5 记录，`seq_range=[0,3]`，`dropped=0` |
| 元数据 | `center_freq_mhz=5250`, `bandwidth_mhz=20`, `samplerate_mhz=40`, `gain_mb=9900`, `band=1`(5GHz), `adc_bits=14`, `n_samples=256`, `capture_node=0x10504000` |
| 特征 | `mean_power_db=29.8`, `peak_power_db=41.65`, `noise_floor_db=-14.84`, `dyn_std_db=5.172`, `center/left/right_energy=0.2497/0.4853/0.5147` |
| 驱动日志 | 无 `spectrum: capture failed` 报错（`dmesg | grep -i spectrum` 为空） |

debugfs 节点（上游 RFC 定义）：

| 节点 | 值 |
|---|---|
| `spectrum_band` | `2` / `5` / `6`（默认 2） |
| `spectrum_bandwidth` | `20` `40` `80` `160` `320` `auto`（默认 20） |
| `spectrum_samples` | ≤ `2048`（默认 256） |
| `spectrum_gain` / `spectrum_available_gains` | 增益 mB（默认最大） |
| `spectrum_repeat` | 每次手动触发的抓取数（默认 1） |
| `spectrum_trigger` | `disable` / `manual` / `background` |
| `spectrum_data0` | relay 通道（读）；读该文件时写 `spectrum_trigger` 只能写 `disable`（会停止并刷新通道） |

TLV 数据格式（`mt7996_spectrum_capture`, packed, 小端）：

```
u8 type=5 | be16 length | u8 adc_bits | le32 seq | le64 timestamp_ns |
le32 capture_node | le32 center_freq_mhz | le16 bandwidth_mhz | le16 samplerate_mhz |
le16 gain_mb | u8 band | u8 rsv | { le32 i, le32 q } * n
```

头 32 字节（3 字节 TLV 头 + 29 字节体），`length = 29 + 8n`。`xrs.iq` 中已实现解析与 FFT/DSP（含未知类型跳过、尾部残缺忽略、丢包 `dropped` 统计）。

## 6. 预期收益与限制

- 频谱 IQ 能给出**与关联终端无关**的宽带频谱动态（人体遮挡/运动引起的多径动态谱），比 T0 的链路统计更接近真实感知信号，可用于存在/运动更强特征。
- 但它是**频谱能量/动态谱**，不是 CSI 相位；对呼吸等微弱周期信号的分辨能力取决于带宽、采样率、增益与占用子带。
- **已取得真实 IQ 实测数据（2026-12-17）**：5 GHz（band=1，中心 5250 MHz）/ 20 MHz / 256 采样 / 4 帧 → 8320 字节，seq 0–3、dropped=0，`samplerate=40 MHz`、`gain_mb=9900`、`adc_bits=14`；`xrs.cli iq-analyze` 得到 `mean_power_db=29.8`、`peak_power_db=41.65`、`noise_floor_db=-14.84`、`dyn_std_db=5.17`、`left/right_energy=0.485/0.515`，保存于 `examples/iq/iq-live-5g-20m.dump`。随后又以 2048 采样重抓（`sh /tmp/setup_iq_capture.sh 5 20 2048 4` → 65,664 字节，4 帧、dropped=0，`adc_bits=14`，`mean_power_db=34.23`、`peak_power_db=71.83`、`noise_floor_db=-21.13`、`dyn_std_db=10.886`，`left/right_energy=0.319/0.681`），保存于 `examples/iq/iq-live-5g-20m-2048.dump`，驱动无报错。更大带宽（160 MHz）与动态谱人物感知的标定仍需后续实验。
- 该补丁是 RFC（未合入主线），固件版本/API 变化可能导致发布或触发失败；失败时立刻回滚即可。
- `mt7996e.ko` 的 `osa` 依赖链（mac80211/backports 等）版本必须与路由器当前用户态一致——用同一固件树构建可满足；如果只构建 mt76 包但内核/backports 有变，安装脚本的 vermagic 检查会拦截明显不匹配；若同 vermagic 但符号差异导致加载失败，请用 `rollback.sh --apply` 恢复原模块并重启。

## 7. T2 备选

- MT7996 CSI（厂商通道/MtkCSIdump 类）：公开主线 mt76 无 CSI 通道；本固件 `mt7996e.ko` strings 中也未发现 CSI/spectrum 相关符号。需要厂商闭源驱动/固件支持，风险高，暂不做。
- ESP32-C6/ESP32-S3 CSI 辅助节点：ESP32-C6 支持 Wi-Fi CSI（`esp_wifi_set_csi`），可作为辅助接收端补充 T0/T1 的空间维度；属后续扩展，本项目预留接口但未实现。
