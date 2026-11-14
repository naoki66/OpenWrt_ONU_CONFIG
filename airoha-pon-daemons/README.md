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
	option model ''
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
	option vendor_id ''
	option model ''
	option equipment_id ''
	option hardware_version ''
	option software_version ''
	option firmware_version ''
	option chipset_id ''
	option loid ''
	option loid_password ''
	option ge_ports '1'
```

`mode` accepts `xgpon`, `xgspon`, `epon-10g-1g` and `epon-10g-10g`. An empty value keeps the current driver mode. `omcc_version` accepts `0x86`, `0xa0`, `0xa8`, `0xb0` and `0xb4`, in either case, and defaults to `0xb0`.

`carrier` selects which carrier ONU capability ME the line offers, and `onu_type` is the class reported in it: `0` SFU, `1` HGU, `2` SBU, defaulting to HGU, the class this userspace implements. The capability ME is the entity an OLT reads to pick its provisioning template, and the carriers do not share one: Telecom defines class `0xFFF9` (operator ID `CTC`) and Unicom `0xFFB1` (operator ID `CUC`), both carrying the operator ID, the spec version, the ONU type and the Tx power supply control in that order. `auto` offers both and lets each OLT read its own class; `ctc` and `cuc` offer one; `cmcc` offers none, because neither the Realtek OMCI reference nor the Airoha OMCI adapter implements a China Mobile capability ME, so a Mobile line keeps the standard MIB and the OLT its own template. Each class reports its carrier's own operator ID and spec version (Telecom `0`, Unicom `3`); neither is separately configurable. Changing the profile takes effect when the PON interface restarts.

`mode` 支持 `xgpon`、`xgspon`、`epon-10g-1g` 和 `epon-10g-10g`。空值使用驱动当前模式。`omcc_version` 支持 `0x86`、`0xa0`、`0xa8`、`0xb0` 和 `0xb4`（大小写不限），默认 `0xb0`。

`carrier` 选择这条线提供哪家运营商的 ONU 能力（ONU capability）ME，`onu_type` 是其中上报的 ONU 类型：`0` SFU、`1` HGU、`2` SBU，默认 HGU（本用户态实际实现的类型）。OLT 读的正是这个能力 ME 来决定开局模板，而三家运营商并不共用同一个：电信为 `0xFFF9`（operator ID `CTC`），联通为 `0xFFB1`（operator ID `CUC`），两者属性顺序相同——operator ID、规范版本、ONU 类型、Tx 供电控制。`auto` 同时提供两者，各 OLT 只读自己那一类；`ctc`、`cuc` 只提供对应的一类；`cmcc` 不提供——Realtek OMCI 参考实现与 Airoha OMCI 适配库都没有移动的能力 ME，因此移动线路保持标准 MIB，类型由 OLT 自身模板决定。两个类各自上报对应运营商的 operator ID 与规范版本（电信 `0`、联通 `3`），两者都不可单独配置。切换运营商制式在 PON 接口重启后生效。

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

The identity options (`equipment_id`, `model`, `hardware_version`, `software_version`) describe the unit itself. When left empty, the equipment ID and hardware version follow the board model, and the software version follows the running image. A configured device model is used as the equipment ID when the latter is empty. For OMCI and EPON OAM, an explicit four-byte `vendor_id` takes priority. Otherwise the advertised vendor ID follows the first four bytes of the active PON serial, with `ZTEG` as the fallback. This does not change the PLOAM serial. On the EPON side, empty `software_version` and `firmware_version` also follow the running image.

OMCI advertises the CTC LOID Authentication ME (`0xfffa`) by default. Password mode keeps its LOID credential fields empty. Set `disable_ctc_loid_auth` to `1` if the OLT attempts LOID authentication on a line that uses only the PLOAM Registration-ID.

In password mode, an empty `registration_id` inherits the driver default: the module parameter when set, otherwise 36 zero bytes. Use `none` to force 36 zero bytes. LOID mode still clears the PLOAM Registration-ID.

身份字段（`equipment_id`、`model`、`hardware_version`、`software_version`）描述的是这台设备本身，因此留空时按运行中的系统取值，而不是上报占位常量：设备标识与硬件版本取板型名称，设备型号仅在设备标识留空时作为 Equipment ID 上报，软件版本取当前镜像的发布版本（`/etc/openwrt_release`，如 `23.05.4`；开发版取修订号）。厂商 ID 不提供配置：始终取这条线注册所用序列号的前四个字节，旧配置里残留的值会被忽略。占位值只在设备自己也答不上来时才出现。EPON 侧同样处理 `software_version` 和 `firmware_version`；`model`、`hardware_version`、`chipset_id` 是 CTC 自己的定长编码，保持原有默认值。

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
