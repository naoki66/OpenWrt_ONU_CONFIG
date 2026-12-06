# OpenWrt ONU 用户态配置栈

面向 Airoha PON SoC（EN75xx 系列）的 OpenWrt 用户态软件包：OMCI/OAM 协议代理、线路控制、抓包诊断，
以及整合 PON 状态、板级身份、认证、上网、IPTV、语音、内网主机与诊断的顶级 **ONU** LuCI 菜单。

An OpenWrt userspace stack for Airoha PON SoCs (EN75xx): an OMCI/OAM agent, line control,
diagnostics, and a top-level **ONU** LuCI menu for identity, authentication, internet, IPTV, VoIP and LAN hosts.

`keep-gpon-epon` 的身份设置、IPTV 与模式控制功能已合并到 `main`。
GPON 与 1G EPON 暂时仅在 `mode.js` 的下拉选项列表中注释；底层六种模式
仍沿用内核编号 1–6，已有低速模式配置继续兼容。启用低速档位需要固件
及增强驱动中的 PCS 支持。首次启动后的线路模式保持锁定，修改后需重启设备。

> Fork 自 [pbs05/openwrt-pon-userspace](https://github.com/pbs05/openwrt-pon-userspace)，之后做了大量
> 重构与扩展（分叉点 `cce9d75`）。
> Forked from [pbs05/openwrt-pon-userspace](https://github.com/pbs05/openwrt-pon-userspace) and heavily
> reworked since merge base `cce9d75`.


<img width="450" height="716" alt="QQ20261021-011227_f9d7a8d6-09f4-4125-8801-6e6af90d527e" src="https://github.com/user-attachments/assets/49e885bc-e4bf-4acb-82c2-f0845b2ae5bd" />



## 软件包 / Packages

| 软件包 / Package | 版本 | 用途 / Purpose |
| --- | --- | --- |
| `airoha-pond` | 0.3.0 | OMCI（GPON/XG/XGS-PON）与 OAM（EPON/10G-EPON）协议代理 / OMCI and OAM agent |
| `airoha-ponctl` | 0.2.0 | 线路模式、身份、状态与数据通路配置 / Line control |
| `airoha-pon-debug` | 0.1.0 | 状态、日志与抓包诊断 / Diagnostics and capture |
| `luci-app-onu` | 0.1.0 | ONU 菜单：状态、ONU 身份、上网、IPTV、语音、诊断 / LuCI ONU menu |
| `luci-app-pon-status` | 0.1.0 | 状态概览页 PON 卡片：光模块指标、端口速率、连接卸载数 / PON card on the status overview page |

## 主要特性 / Highlights

- **认证模式**：LOID 与 Password（Registration-ID）显式区分；默认上报 CTC LOID ME，可在兼容性设置中隐藏。
  / Explicit LOID vs Password auth; the CTC LOID ME is advertised by default and can be hidden in Compatibility.
- **顶级 ONU 菜单**（`admin/onu`）六个子页，不依赖 UCI/rpcd 状态始终可见，完整简体中文翻译。
  / A top-level ONU node with six pages, always registered, fully localized into Simplified Chinese.
- **ONU 身份**（`admin/onu/identity`）：合并 hardware 与 config，统一配置线路模式、注册 SN、
  认证、协议身份和兼容选项；同页编辑 Flash 身份字段（SN/MAC）及备份/恢复完整板级镜像。
  旧的 hardware/config 地址仍可访问。
  / One editor for line mode, registration SN, credentials, protocol identity and compatibility,
  plus in-place Flash identity editing and full-image backup/restore. Legacy URLs remain available.
- **旧配置兼容**：继续使用 `/etc/config/pon`（保留配置刷机时随备份恢复），首次启动或 PON 重载时
  自动迁移旧 Registration-ID、认证模式及 `onu_capa`。迁移前备份到
  `/etc/pon.pre-identity-migration`（权限 0600）；保留线路模式、SN、LOID、版本与自定义字段。
  / First boot and PON reload migrate legacy options in place with a private backup. Existing line settings remain intact.
- **上网**：桥接 / DHCP / PPPoE 三种上联与业务 VLAN；nftables EtherType 过滤、stock WAN 可逆停泊、
  PPE flowtable 硬件卸载。
  / Bridge, DHCP or PPPoE uplink with EtherType filtering, reversible WAN parking and PPE offload.
- **IPTV**：机顶盒端口桥接或单线复用（每 VLAN 独立网桥）、IGMP/MLD snooping/proxy、组播转单播中继。
  / Port bridge or per-VLAN trunk, IGMP/MLD proxy and multicast-to-unicast relay.
- **语音**：H.248 / SIP / IMS SIP、FXS 参数、数图与 Codec，参数模型来自运营商光猫实机抓包。
  / H.248/SIP/IMS SIP voice profile captured from a carrier ONT.
- **内网主机**：抄自运营商固件状态页的「在线主机」表——在线判定走 ARP，主机名取 DHCP 租约并配厂商
  图标（随包内置 OUI 素材），上传/下载/总流量与连接数取自 conntrack 计费（硬件卸载的流同样计数），
  IPv6 地址按 DHCPv6 / SLAAC 分色（SLAAC 由邻居表廉价发现），同一设备两种地址并列显示；IPv4 地址按
  动态租约 / 静态保留 / 手动配置三色区分（保留取自 `dhcp` 的 host 段，因为本固件的保留租约仍带普通
  有效期）；表头另有活动连接数、在线用户数与上/下行总带宽（Mbps）四行统计。主机流量与主机名会写入
  `/tmp` 下的历史（保留 7 天，**不写 Flash**），离线的设备在历史期内仍以灰显行保留；OUI 库由 IEEE
  注册表生成，1.9 万条前缀 / 78 个品牌图标。表头可点击排序（状态、主机名、IPv4/IPv6、MAC、上/下行、
  总流量、连接数）。页面没有可写配置项。
  / Online-host table ported from the carrier firmware: ARP liveness, DHCP-lease names with vendor
  icons, conntrack accounting for rates (offloaded flows included), DHCPv6/SLAAC-coloured IPv6
  addresses discovered from the neighbour cache, IPv4 addresses coloured by source (dynamic lease,
  static reservation, or set by hand), and the overview's four summary figures (bandwidth in
  Mbps). Per-host totals and names are kept in a /tmp history (7 days, never on flash) so offline
  hosts keep a greyed row, and the OUI table is generated from the IEEE registries (19.7k prefixes,
  78 brand icons). Every column is sortable from its header, and the page has no writable settings.

界面设计决策见 [luci-app-onu/DESIGN.md](luci-app-onu/DESIGN.md)，板级身份布局见 [IDENTITY.md](IDENTITY.md)，
代理配置与 CLI 见 [airoha-pon-daemons/README.md](airoha-pon-daemons/README.md)。

## 与上游的差异 / Changes relative to upstream

- `luci-app-pon` 重命名为 `luci-app-onu` 并提升为顶级菜单；`/etc/config/pon` 名称不变。
  / Renamed to `luci-app-onu` and promoted to a top-level menu.
- 吸收独立的 `luci-app-iptv` 包，业务配置统一命名空间为 `onu-internet` / `onu-iptv` / `onu-voice`。
  / Merged `luci-app-iptv`; business configs namespaced as `onu-*`.
- 新增上网、语音页面及其后端（`internet-apply`、`voice-apply`、nftables 规则），IPTV 页大幅扩展。
  / Added internet and voice pages with backends; expanded IPTV.
- 重构硬件身份页与 Argon 风格状态页；协议代理新增 `auth_mode` 并修正空 LOID 误上报。
  / Reworked hardware/status pages; added `auth_mode` and fixed empty-LOID advertisement.
- 2026-11-24 核对上游 main（最新 `a903fcc`，2026-11-16），恢复 CTC `0x0001` 叶子的
  8 字节实际注册 SN 应答，保留本地 V2.0 默认值、厂商配置及链路恢复逻辑。
  / Restored upstream active-serial reporting in CTC leaf 0x0001 while retaining local identity defaults and recovery.

## 验证 / Validation

在 Linux 或 WSL 环境运行 `bash test.sh`，执行可用的静态检查、前端与 Python 测试、Shell 回归和 Rust 测试。
需要 OpenWrt `uci`、Rust `cargo` 或隔离网络命名空间的测试会在对应工具缺失时标记为跳过。

## 致谢 / Acknowledgments

感谢上游 [pbs05/openwrt-pon-userspace](https://github.com/pbs05/openwrt-pon-userspace) 及全体贡献者：
**pbs05**（用户态 PON 栈作者）、[nyacat](https://github.com/nyacat)（线路掉线处理、华为 OLT 兼容、抓包）、
[22p](https://github.com/22p)、[Hideo Suzumiya](https://github.com/HideoSuzumiya)、
[lotusmomo](https://github.com/lotusmomo)（界面与 CTC LOID/OMCI 修正）。

Thanks to the upstream project and its contributors: **pbs05**, **nyacat**, **22p**,
**Hideo Suzumiya** and **lotusmomo**.

## 许可证 / License

Rust 组件与 `airoha-pon-debug` 为 GPL-2.0-only；`luci-app-onu` 为 Apache-2.0 / GPL-2.0-only 双许可。
完整文本见 [LICENSES](LICENSES/)。

Rust components and `airoha-pon-debug`: GPL-2.0-only. `luci-app-onu`: Apache-2.0 / GPL-2.0-only.
See [LICENSES](LICENSES/).
