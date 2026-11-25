# airoha-pond

`airoha-pond` provides OMCI for GPON-family modes and OAM for EPON-family modes.

`airoha-pond` 为 GPON 系列提供 OMCI，为 EPON 系列提供 OAM。

## Configuration / 配置

Configuration is stored in `/etc/config/pon`.

配置文件为 `/etc/config/pon`。

```uci
config xpon 'line0'
	option device 'pon0'
	option mode 'xgpon'
	option carrier 'auto'
	option onu_type '1'
	option serial_number 'ABCD12345678'
	option registration_id ''

config omci 'line0_omci'
	option line 'line0'
	option device 'omci0'
	option omcc_version '0xb0'
	option disable_enhanced_security '0'
	option alloc_id_timeout '30'
	option equipment_id ''
	option hardware_version ''
	option software_version ''
	option loid ''
	option loid_password ''

config oam 'line0_oam'
	option line 'line0'
	option device 'oam0'
	option operator 'ctc'
	option ctc_oui '111111'
	option ctc_versions '21 30'
	option ctc_identity_38 '0'
	option vendor_id ''
	option model ''
	option equipment_id ''
	option hardware_version ''
	option software_version ''
	option firmware_version ''
	option chipset_id ''
	option loid ''
	option loid_password ''
```

`mode` accepts `gpon`, `xgpon`, `xgspon`, `epon-1g`, `epon-10g-1g` and `epon-10g-10g`. An empty value keeps the current driver mode. Changing the hardware mode requires a system reboot. `omcc_version` accepts `0x86`, `0xa0`, `0xa8`, `0xb0` and `0xb4`, in either case, and defaults to `0xb0`.

`carrier` selects which carrier ONU capability ME the line offers, and `onu_type` is the class reported in it: `0` SFU, `1` HGU, `2` SBU, defaulting to HGU, the class this userspace implements. The capability ME is the entity an OLT reads to pick its provisioning template, and the carriers do not share one: Telecom defines class `0xFFF9` (operator ID `CTC`) and Unicom `0xFFB1` (operator ID `CUC`), both carrying the operator ID, the spec version, the ONU type and the Tx power supply control in that order. `auto` offers both and lets each OLT read its own class; `ctc` and `cuc` offer one; `cmcc` offers none, because neither the Realtek OMCI reference nor the Airoha OMCI adapter implements a China Mobile capability ME, so a Mobile line keeps the standard MIB and the OLT its own template. Each class reports its carrier's own operator ID and spec version (Telecom `0`, Unicom `3`); neither is separately configurable. Changing the profile takes effect when the PON interface restarts.

`mode` 支持 `gpon`、`xgpon`、`xgspon`、`epon-1g`、`epon-10g-1g` 和 `epon-10g-10g`。空值使用驱动当前模式。切换硬件模式需要重启系统。`omcc_version` 支持 `0x86`、`0xa0`、`0xa8`、`0xb0` 和 `0xb4`（大小写不限），默认 `0xb0`。

`carrier` 选择这条线提供哪家运营商的 ONU 能力（ONU capability）ME，`onu_type` 是其中上报的 ONU 类型：`0` SFU、`1` HGU、`2` SBU，默认 HGU（本用户态实际实现的类型）。OLT 读的正是这个能力 ME 来决定开局模板，而三家运营商并不共用同一个：电信为 `0xFFF9`（operator ID `CTC`），联通为 `0xFFB1`（operator ID `CUC`），两者属性顺序相同——operator ID、规范版本、ONU 类型、Tx 供电控制。`auto` 同时提供两者，各 OLT 只读自己那一类；`ctc`、`cuc` 只提供对应的一类；`cmcc` 不提供——Realtek OMCI 参考实现与 Airoha OMCI 适配库都没有移动的能力 ME，因此移动线路保持标准 MIB，类型由 OLT 自身模板决定。两个类各自上报对应运营商的 operator ID 与规范版本（电信 `0`、联通 `3`），两者都不可单独配置。切换运营商制式在 PON 接口重启后生效。

All carrier profiles share the standard autonomous port inventory. ANI-G `0x8001`
reports one PON port and 16 T-CONTs, with GEM block length 48. G.988 (11/2022),
clauses 9.1.5/9.1.6, 9.2.1, 9.2.10, 9.5.5 and 9.12.1 define the inventory,
relationships and defaults used here:

- Integrated Cardholder/Circuit Pack pairs `0x0100` (four Ethernet UNIs) and
  `0x0180` (one Multi-PON port), retaining the existing UNI and T-CONT IDs.
  The Airoha VEIP layout also has pair `0x010a` for VEIP `0x0a01`.
- The PON Circuit Pack reports 16 T-CONT buffers, 128 upstream queues and 16
  schedulers; the Ethernet pack reports 32 downstream queues. ONU2-G reports zero
  additional ONU-wide queues/schedulers, avoiding double-counting slot resources.
  Downstream queue related-port pointers refer to the existing Ethernet UNI IDs.
- ANI-G SF/SD defaults are 5/9; receive thresholds use `0xff` and transmit thresholds
  `0x81` to select internal policy. Optional optical power attributes are omitted
  until live measurements are available. GEM block length is a GPON reporting
  parameter; other ITU-T PON systems retain their fixed TC-layer reporting unit.
- VEIP's read-only IANA assigned port defaults to `0xffff` (unspecified). UNI-G's
  deprecated first attribute and Circuit Pack's bridge/IP indicator are writable.
  Integrated Circuit Pack identity follows ONU-G, including active serial refresh
  and MIB Reset. All autonomous instances are restored on MIB Reset and included
  in MIB Upload as appropriate.

`carrier=cuc` additionally selects the ALCL HGU template layout reported in upstream
[issue #15](https://github.com/pbs05/openwrt-pon-userspace/issues/15): VEIP `0xff01` replaces `0x0a01`, and compatibility Circuit Pack `0xffff`
is present. There is one VEIP, with independent duplicate state avoided. The
reserved slot `0xff` does not create a standard Cardholder. These two vendor
instance IDs are not enabled by `auto`, `ctc` or `cmcc`; the common ANI-G and
physical port inventory are always present. The profile remains independent of
`onu_type` and authentication mode. Existing settings need no migration; select
China Unicom in the operator profile, save/apply and restart the PON interface.

所有运营商统一提供 ANI-G `0x8001` 和按现有端口布局建立的 Cardholder/Circuit Pack：
`0x0100` 对应四个以太网 UNI，`0x0180` 对应一个 Multi-PON 口；默认 VEIP `0x0a01`
另有 `0x010a` 配对。T-CONT、优先队列和调度器按所属 Circuit Pack 统计，ONU2-G 不重复计数，
下行队列指向实际存在的 Ethernet UNI。ANI 阈值、VEIP IANA 端口默认值和属性读写权限按上述
G.988 条款处理；尚未接入实时光功率的可选属性不伪报为 0 dBm。集成 Circuit Pack 身份跟随
ONU-G，驱动序列号更新和 MIB Reset 后保持一致。

选择 `carrier=cuc`（中国联通）时，额外启用上游 issue #15 的 ALCL HGU 布局：唯一 VEIP
改为 `0xff01`，增加兼容用 Circuit Pack `0xffff`，不为保留 slot `0xff` 创建标准 Cardholder。
`auto`、电信、移动继续使用 `0x0a01`，但同样拥有完整的通用端口实例。
沿用现有运营商选项，保存并应用后重启 PON 接口生效，无需迁移配置。

This covers the initial MIB for the existing port model, not complete G.988
conformance. Stored threshold/administrative attributes do not add driver alarm,
per-port power control or telemetry support. The ALCL compatibility is based on
the issue author's live test; other OLT models still need line validation.

Validation on 2026-11-25: all 98 Rust tests passed, including CTC object capacity,
replacement/session reset and OMCI carrier layout, attribute access, MIB Reset
and Upload. Changed Rust modules pass rustfmt; Clippy adds no diagnostics against
the main baseline (existing warnings remain). The aarch64 musl release build
passed, and its `--version`/`--help` ran on XG2010G without replacing the running
daemon or changing device configuration. Local OLT registration and live service
traffic were not exercised.

此次补齐范围为现有端口模型的初始化 MIB，不代表完整 G.988 一致性认证。
保存阈值、管理状态等属性不会自动增加驱动侧告警、逐端口供电控制或测量能力；
ALCL 兼容依据 issue 作者的线路验证，其他 OLT 仍需实机确认。

`alloc_id_timeout` is the number of seconds an OMCI data path may wait for PLOAM to assign its Alloc-ID before the data path state becomes `alloc-id-timeout`. The kernel keeps the request, so a later assignment still applies it. `0` disables the timeout.

`alloc_id_timeout` 是 OMCI 数据通道等待 PLOAM 分配 Alloc-ID 的秒数，超时后数据通道状态变为 `alloc-id-timeout`。内核仍保留该请求，之后分配到时照常生效。`0` 表示不超时。

The OMCI agent checks kernel GEM mappings every second, including after provisioning
has completed. If a MAC recovery clears them, the retained MIB is reapplied without
waiting for another OLT request, and responses cached before the lost mappings are
discarded. The deadline also runs during continuous OMCI traffic. If the control
interface is removed or replaced, the agent exits so procd can reattach it.

OMCI agent 每秒核对一次内核 GEM 映射，开局成功后也继续检查。MAC 恢复清空
映射时，使用保留的 MIB 重建业务，无需等待 OLT 再次下发请求，同时清除旧映射
时期的应答缓存。持续 OMCI 流量不会推迟检查；控制接口被删除或替换时，agent
退出并由 procd 重新启动。此恢复流程适用于本机拨号和桥接业务。

EPON OAM also checks carrier state and its change counter while no PDUs arrive.
A deregistration/reregistration cycle resets the IEEE/CTC sessions, including
cached authentication and VLAN status; the counter detects even a brief flap
between polls. Renewed CTC version negotiation also drops the old authentication.
Service readiness is read back from the kernel and retried after failures instead
of being remembered as published. EPON LLID/data-path setup remains in the driver.

EPON OAM 在无报文时也检查 carrier 及其变化计数，注销/重新注册后重置 IEEE/CTC
会话，清除旧认证和 VLAN 状态；计数器可以发现两次检查之间已经完成的短暂掉线。
CTC 重新协商版本时同样清除旧认证。业务就绪标志按内核实际值核对，发布失败后
继续重试。EPON 的 LLID 和数据通道仍由驱动配置，不使用 OMCI 的 GEM 恢复流程。

CTC VLAN status retains the rules for up to 32 OLT-provisioned object instances,
including both one-byte and four-byte object indices. `vlan_ids` is their sorted,
deduplicated union; `vlan_object` and `vlan_mode` describe the last successful Set.
Updating an instance replaces only its rule, and transparent mode contributes no
VLAN IDs. At capacity, a new instance returns `NO_RESOURCE` (`0x87`), while existing
instances can still be updated. Session reset or renewed version negotiation
clears all instances. This incorporates upstream [PR #14](https://github.com/pbs05/openwrt-pon-userspace/pull/14)'s status aggregation;
the HGU continues to preserve tags for Linux VLAN/netifd policy.

CTC VLAN 状态最多保存 OLT 下发的 32 个对象实例，支持一字节和四字节对象索引。
`vlan_ids` 汇总所有实例并排序去重，`vlan_object`、`vlan_mode` 保持最近一次成功
SET 的含义。同一实例重新下发只替换自身规则，透明模式不贡献 VLAN ID；达到上限后，
新增实例返回 `NO_RESOURCE`（`0x87`），已有实例仍可更新。会话重置或重新协商版本时
清空全部实例。此处吸收上游 PR #14 的状态汇总修复，HGU 仍保留标签交由 Linux
VLAN/netifd 策略处理。

OMCI reports `equipment_id` as the 20-byte ONU2-G Equipment ID, using `AN7581-XG-PON-ONU` when unset or empty. Legacy OMCI `model` options are ignored. Unset or empty hardware/software versions default to `V2.0`, as does EPON OAM's independent `firmware_version`. Explicit versions take priority. For OMCI and the optional 38-byte EPON identity block, an explicit four-byte `vendor_id` takes priority. Otherwise the advertised vendor ID follows the first four bytes of the active PON serial, with `ZTEG` as the fallback. This does not change the registration serial.

OMCI advertises the CTC LOID Authentication ME (`0xfffa`) by default. Password mode keeps its LOID credential fields empty. Set `disable_ctc_loid_auth` to `1` if the OLT attempts LOID authentication on a line that uses only the PLOAM Registration-ID.

In password mode, an empty `registration_id` inherits the driver default: the module parameter when set, otherwise 36 zero bytes. Use `none` to force 36 zero bytes. LOID mode still clears the PLOAM Registration-ID.

OMCI 的设备标识（`equipment_id`）作为 ONU2-G 的 20 字节 Equipment ID 上报，未设置或留空时使用 `AN7581-XG-PON-ONU`。旧的 OMCI `model` 配置不再参与取值。硬件、软件版本未设置或留空时均默认 `V2.0`；EPON OAM 独立的 `firmware_version` 也默认 `V2.0`，显式填写的版本优先。OMCI 及可选的 EPON 38 字节身份块优先使用配置的四字节 `vendor_id`，否则取注册序列号的前四个字节，再回退到 `ZTEG`。这些设置不改变注册 SN。

`/etc/config/pon` remains the configuration file across the LuCI identity-page merge. On first boot and PON start/reload, `airoha-ponctl` migrates legacy `xpon.registration_id` into the linked OMCI section, infers a missing `auth_mode` using the same LOID/password rule as the daemon, and maps a valid `onu_capa` to an unset `onu_type`. Nonempty new options take precedence; `none` explicitly clears the Registration-ID. Before committing changes, the original file is backed up to `/etc/pon.pre-identity-migration` with mode 0600. Explicit line modes, serials, credentials and identity overrides are preserved.

身份页合并后继续使用 `/etc/config/pon`。首次启动及 PON 启动/重载时，`airoha-ponctl` 迁移旧 `xpon.registration_id` 到关联 OMCI 段，按后端已有规则推断缺失的 `auth_mode`，并把有效 `onu_capa` 补入未设置的 `onu_type`。新字段非空值优先；`none` 表示显式清空 Registration-ID。提交前把原配置备份为 `/etc/pon.pre-identity-migration`，权限 0600；保留已有模式、SN、凭据及身份覆写。

CTC OAM ONU SN (branch `0xc7`, leaf `0x0001`) defaults to the active 8-byte registration serial (four vendor bytes and four serial bytes), following upstream `a903fcc` (2026-11-16). An explicit `vendor_id` does not replace bytes of an active serial. When no active serial is available, the response falls back to the resolved vendor ID plus the last four bytes of the control-interface MAC. Setting `ctc_identity_38 '1'` explicitly selects a 38-byte response instead: vendor ID (4), model (4, default `AN75`), control-interface MAC (6), hardware version (8), software version (16). Fixed-width strings are zero-padded or truncated to their wire widths. This option never changes the actual registration serial. The separate firmware leaf (`0x0002`) always reports `firmware_version`. Legacy OAM `equipment_id` remains readable but is not sent in either format. OLT compatibility still requires testing on hardware.

CTC OAM ONU SN（branch `0xc7`、leaf `0x0001`）默认跟进上游 2026-11-16 的 `a903fcc`，应答为实际生效的 8 字节注册 SN（厂商 4 字节＋序号 4 字节）。显式 `vendor_id` 不覆盖已生效 SN 的前缀；没有生效 SN 时，才使用解析后的厂商 ID 加控制接口 MAC 的末四字节回退。只有显式配置 `ctc_identity_38 '1'` 才改为 38 字节：厂商 ID（4）＋型号（4，默认 `AN75`）＋控制接口 MAC（6）＋硬件版本（8）＋软件版本（16）。定长字符串不足补零、超长截断，该选项不修改实际注册 SN。独立的固件叶子（`0x0002`）始终上报 `firmware_version`。旧 OAM `equipment_id` 仍可读取，但不进入这两种格式。与具体 OLT 的兼容性仍需实测。

LuCI exposes `firmware_version` as the EPON Software version (1–127 ASCII characters, default `V2.0`) on the identity tab. The Compatibility tab contains the 38-byte switch (off by default). Vendor ID, CTC model code, hardware version and `software_version` (1–16 ASCII characters) appear there only when CTC and the switch are enabled. Hidden values are retained when switching back to 8 bytes. The two software-version settings populate independent responses.

For CTC, the identity tab also exposes `chipset_id` (16 hex digits, leaf `0x0003`), independently of the 38-byte switch. Registration SN remains in Line settings; capability values retain the backend's fixed profile.

LuCI 在「设备标识」中将 EPON 的 `firmware_version` 显示为「软件版本」（1–127 个 ASCII 字符，默认 `V2.0`）。「兼容设置」新增默认关闭的 38 字节开关；厂商 ID、CTC 型号代码、硬件版本及 `software_version`（1–16 个 ASCII 字符）均移入此处，仅在 CTC 且开关开启时显示。切回 8 字节时保留隐藏字段的存储值。两个软件版本输入项分别控制独立的应答。

CTC 协议下，「设备标识」还可设置 `chipset_id`（16 个十六进制数字，叶子 `0x0003`），不依赖 38 字节开关。注册 SN 仍在「线路设置」中维护；设备能力值沿用后端固定配置。

EPON Ethernet port count is fixed at four in the backend and has no LuCI editor or shipped UCI option. Legacy `ge_ports` options are ignored. Both CTC capability leaves (`0x0004` and `0x0007`) always report four ports; the port bitmap in `0x0004` is `0x0f`.

EPON 以太网口数量在后端固定为 4，LuCI 不提供编辑入口，出厂 UCI 模板也不再提供此选项。旧配置中的 `ge_ports` 会被忽略。CTC 能力叶子 `0x0004`、`0x0007` 始终上报四口，`0x0004` 的端口位图固定为 `0x0f`。

## CLI

```sh
/etc/init.d/airoha-pond restart

pondctl status --line line0
pondctl datapath --line line0
pondctl events --line line0
pondctl events --line line0 --after 42
```

Run one line in the foreground / 前台运行指定线路：

```sh
airoha-pond --line line0
```
