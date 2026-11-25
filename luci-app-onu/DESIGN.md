# luci-app-onu 界面设计说明

## ONU 身份页整合（2026-11-24）

当前实现以本节为准；后文保留早期设计记录。hardware 和 config 已合并为
`view/onu/identity.js`，菜单仅显示「ONU 身份」（`admin/onu/identity`）；旧路由与模块继续作为别名。

- 线路区统一维护六种模式、运营商、ONU 类型和注册 SN。SN 直接保存到 `pon` 的 `xpon.serial_number`，
  留空使用板载 SN，GPON 与 EPON 共用同一入口。
- 协议卡片分为「认证 / 上报身份 / 兼容性」标签；按当前线路模式显示 OMCI 或 OAM。
  两套表单均先渲染，切换后即刻显示已有值；不适用的选项跳过校验并保留存储值。
- 板载身份区沿用字段校验、Flash 读回验证及完整镜像备份/恢复流程。合并后仍先采集板载字段，
  再保存 UCI；纯 Flash 写入不触发空 UCI apply。虚拟板载字段不写入 UCI。
- 保存后的表单重绘同样恢复协议卡片显隐和图标；模式修改仍需保存并应用后确认重启。
- 从 EPON 选择空的「驱动默认模式」时，以表单的空值为准，同时切换卡片及校验规则；
  仅在表单控件尚不存在时回退到存储值，避免显示 OMCI 却仍校验 OAM。
- `airoha-pond` 订阅 `pon` 配置重载事件，利用 procd 的配置文件变更检测刷新代理；
  应用认证及上报身份后进程也读取新值，避免只有 UCI 和内核生效而 OMCI/OAM 仍使用旧配置。
- 协议默认跟进上游 `a903fcc`：CTC SN 叶子 `0x0001` 返回实际生效的 8 字节 SN。
  「兼容设置」提供默认关闭的 `ctc_identity_38`，显式开启才返回 38 字节设备信息。
  厂商 ID、CTC 型号代码、硬件和软件版本仅在该选项开启且协议为 CTC 时显示；隐藏时保留已有值。
  厂商覆写不改实际注册 SN；未读到 SN 时回退到厂商 ID 加 MAC 末四字节。
  独立的软件版本继续由 `0x0002` 上报，保留「设备标识」中的入口。
- EPON「设备标识」同时提供芯片 ID，仅在 CTC 协议下显示，用于 `0xc7/0x0003` 应答，
  不依赖 38 字节开关。以太网口数量在后端固定为 4，不提供编辑入口，旧 `ge_ports` 覆写不再生效。
  注册 SN 继续在「线路设置」维护。

回归入口：`node --test tools/test-identity.cjs tools/test-mode-reboot.cjs`、
`python3 tools/po-audit.py`、`python3 tools/check-duplicates.py`；协议测试运行
`cargo test --manifest-path airoha-pon-daemons/src/Cargo.toml`。真实 OLT 注册和业务仍需上机验证。

### 刷机与旧配置恢复

页面合并不改变配置包名和字段存储：仍使用 `/etc/config/pon`，它已经在 `airoha-ponctl`
的 conffiles 中。保留配置刷机可继续恢复该文件；清空配置刷机需用户先恢复其备份。

`airoha-ponctl` 安装 `/etc/uci-defaults/70-pon-identity`，与 `pon` 的 start/reload 共用
`/lib/functions/pon-identity.sh`。首次启动和之后导入旧配置再重载 PON 都会执行：

- 旧 `xpon.registration_id` 移到该线路关联的 OMCI 段；现有非空新字段优先，`none` 仍表示显式清零。
  UCI 把空字符串当作未设置，因此模板中的空新字段不会遮盖旧凭据。缺少关联 OMCI 段时保留旧字段。
- 缺少/空 `auth_mode` 时沿用后端规则：有 LOID 则选 LOID，否则选 Password，不改显式选择。
- `onu_type` 缺少/为空时接收有效的旧 `onu_capa`（0/1/2），保留旧别名和其它自定义字段。
- 保留模式、注册 SN、两套凭据、厂商、版本、端口数和 LOID 补零配置。旧空模式在页面上显示
  「驱动默认模式」，保存其它字段不会改成 XG-PON；OAM 以太网口数量由后端固定为 4。
- 仅有实际变更才提交，并先把本次原文件备份到 `/etc/pon.pre-identity-migration`（0600）。
  存在用户暂存的 PON 修改则延后；写入、备份或提交失败会撤销本轮暂存，后续启动/重载可重试。

LuCI 本身也可读取尚未迁移的字段，修改或清空 Registration-ID 时同步清理旧位置，避免凭据复活。
迁移回归使用真实 OpenWrt UCI CLI：`bash airoha-ponctl/tests/identity-migration.sh`，覆盖旧字段、
多线路和匿名段、重复运行、新值优先、备份权限、不泄露凭据、暂存变更及失败回滚。

### XG2010G 实机回归（2026-11-24）

部署到 `192.168.1.1` 的 Gemtek XG2010G（AN7581，aarch64/musl），固件为
`ImmortalWrt naoki66 XG2010G 20261124-5b1c4628`。本轮热部署 LuCI、协议代理、
初始化脚本和迁移库；通过旧配置恢复、首次启动入口及正常 PON 重载路径测试迁移，未重新刷写固件。

按发布固件范围，只测试 XG-PON、XGS-PON、XE-PON 10/1、XE-PON 10/10。
四种模式的 12 个有向切换全部通过（行表示切换前，列表示切换后）：

| 从 / 到 | XG-PON | XGS-PON | XE-PON 10/1 | XE-PON 10/10 |
| --- | --- | --- | --- | --- |
| XG-PON | — | 通过 | 通过 | 通过 |
| XGS-PON | 通过 | — | 通过 | 通过 |
| XE-PON 10/1 | 通过 | 通过 | — | 通过 |
| XE-PON 10/10 | 通过 | 通过 | 通过 | — |

每步保存后调用 `reload_config`，确认配置模式更新、待重启标志置位，实际模式和 PCS 仍为原值；
重启后配置模式、实际模式、PCS 一致，待重启标志清除、启动错误为 0，OMCI/OAM 选择正确。
除模式外的整份 `pon` 配置每次均与原始备份的 UCI 输出哈希一致，包含两套凭据及自定义字段。
单次恢复 SSH 与代理服务耗时 119.9–127.1 秒。明细保存在本地
`.build/device-test-20261124/four-mode-results.json`。

另外重复一次 XGS-PON→XG-PON，最终保留 XG-PON。四种模式下均确认内核实际 SN 与
配置 SN 相同且无待重载 SN。XG-PON 下恢复旧 `onu_capa`、移除 `auth_mode` 后走正常
PON 重载，迁移保留身份、生成私有备份、重复执行不变；测试结束后恢复完整原配置（模式保留 XG-PON）。
认证方式保存后经 `reload_config` 能被 OMCI 代理读取，测试后恢复原认证配置；
设备上 11 个关键部署文件的 SHA256 与最终部署包逐一一致。

真实 UCI 的隔离迁移回归在设备及 WSL 均通过，并增加了四种发布模式的旧字段迁移、
两套凭据保留、迁移结果与当前模式无关及重复运行不变的检查。
设备无光信号，本轮结论覆盖配置、模式启动和协议进程；OLT 注册、加密及业务流量仍需接光验证。

## 侧栏图标刷新修复（2026-11-24）

六个 ONU 子菜单的图标原本随 ONU 视图动态加载；直接刷新普通 LuCI 页面时缺少样式。
现将侧栏样式独立为 `htdocs/luci-static/resources/menu.d/onu.css`，所有选择器限定在
`#mainmenu`。固件仓库通过现有的
`patches/feeds/argon/ucode/template/themes/argon/102-head-menu-stylesheets.patch`
修补上游 Argon 的 `head.ut`，在所有已登录页面的头部加载 `resources/menu.d/*.css`，
按文件时间及大小生成缓存版本，无需等待视图脚本或 RPC。本包发布号为 `60`；
主题继续来自 `jerrykuku/luci-theme-argon`，不依赖另建的主题 fork。

固件侧沿用 `scripts/apply-feed-patches.sh` 和 `prepare-tmpinfo` 构建钩子。
图标补丁在 Argon 3.1.4、3.2.0 均可应用并被重复执行识别；两版模板/菜单回归
分别通过 9、17 项。当前 3.2.0 的原有默认配置补丁同步重基，保留其新增配置项。
设备原始 `head.ut` 应用本补丁后已重新部署，实际 ucode 的 6 项渲染检查通过。

ONU 内容样式继续按页加载，通过 CSS import 保留旧版主题访问 ONU 页面时的图标兼容；
六个视图的样式缓存版本统一更新为 `20261124b`。登录页不加载菜单扩展。

已部署到 `192.168.1.1`，保留界面备份 `/root/onu-icon-fix-20261124/before/ui.tar.gz`。
设备实际 ucode 渲染 ONU 身份、状态总览、网络接口三类页面及其登录态共 6 项检查通过；
主题模板与菜单回归 9 项、ONU 页面回归 26 项通过，8 个静态资源的 HTTP 内容与源码
SHA256 一致，部署前后 `pon` 配置哈希相同。浏览器仍在登录页，连续刷新的视觉实测待登录。

## 0. 命名约定（2026-11-07 冻结）

组件前缀统一为 `onu-*`，`pon-` 不再是组件前缀。这一层只覆盖**样式与 DOM 组件标识**：

| 层级 | 前缀 | 例子 |
| --- | --- | --- |
| 组件命名空间 | `onu-*` | `.onu-tile`、`.onu-scan__hit-proto`、`--onu-tile-accent`、`@keyframes onu-scan-sheen`、`data-onu-details` |
| 底层 PON 共用配置 / 上行设备 | `pon` | `uci 'pon'`、`pon0`、`/usr/libexec/pon-board-identity` |
| 本包业务 UCI 配置 | `onu-*` | `onu-internet`、`onu-iptv`、`onu-voice` |
| 稳定的 DOM 元素 ID | `pon-*` | `#pon-status`、`#pon-vlan-scan`、`pon-vlan-scan-from`、`pon-debug-download` |

两点需要留意：

- `onu-*` 同时是 CSS 组件前缀和 UCI 包名，靠上下文区分，不要因为「看起来撞名」就去改 UCI 配置。
- **元素 ID 有意保留 `pon-` 前缀并冻结**：它们由 JS 按 id 查找，不属于样式命名空间；迁移只会扩大改动面，还会与 helper `/usr/libexec/onu-vlan-scan` 混淆。所以「组件前缀只剩一套」不等于「仓库里没有 `pon-` 字样」。

命名法本身有两套且都要保留：独立组件用短名（`.onu-tile`），VLAN 扫描卡内部用 BEM（`.onu-scan__*`）。新代码不得引入第三种前缀或第三套命名法。

另外，本文第 1 节末尾关于「Argon 没暴露 surface / chip / rule / text，插件需自建 `--pon-*` 六色」是 **P0 之前的历史结论**：Argon 3.1+ 已公开主题 token，插件侧私有调色板与判模式代码均已删除，现存代码只消费主题变量。该段保留仅作改造前对照。

这些约束由 `tools/check-duplicates.py` 守护。提交前运行：

```sh
python3 tools/check-duplicates.py
```

它校验六份 `ensureStylesheet()`、两份 `toggleModeSections()` 是否字节一致、六个视图的 `STYLESHEET_REV` 是否统一，以及组件前缀没有回退到 `pon-*`。任一处漂移即以非零码退出。仓库目前没有 CI workflow，所以这一步暂时是提交前本地检查；将来接入 CI 时直接调用同一脚本即可。

## 1. 设计原则：跟随 Argon，不自建设计系统

luci-theme-argon 已经提供了完整的调色板、字体栈、卡片与表单样式。PON 页面**不引入第二套设计系统**，
所有颜色与字体都通过主题变量解析，因此浅色/深色主题、用户自定义主色都能自动生效。

luci-app-onu 只补充主题没有提供的东西，全部集中在 `view/onu/onu.css`（约 230 行）：

| 类名 | 用途 | 为什么主题不够用 |
| --- | --- | --- |
| `.onu-grid` | 自适应指标网格 | Argon 内嵌 Pure 的 `.pure-u-*` 是固定宽度，小屏不换行 |
| `.onu-tile` | 常显指标瓦片 | 主题只有整块 `cbi-section`，没有小尺寸指标瓦片 |
| `.onu-num` / `.onu-unit` | 读数与单位分级 | 数值与单位同号会淹没读数本身 |
| `.onu-list` | 明细/计数用的键值行列表 | 主题没有无边框的键值列表；十几块瓦片会读成一张表格 |
| `.onu-fold` / `.onu-fold-body` | 折叠分组（线路详情 + 计数与诊断） | 主题的 `details` 无间距 |
| `.onu-count` | 折叠标题上的条目数 | 主题没有计数徽标 |
| `.onu-dot` / `.onu-state` | 状态圆点 | 主题没有状态指示件 |
| `.onu-subhead` | 分组标题 | 主题只给 `.cbi-section > h4:first-child` 加了间距 |

复用（零新增样式）：`.cbi-map`、`.cbi-section`、`.cbi-section-descr`、`.cbi-value`、
`.cbi-value-title`、`.cbi-value-field`、`.cbi-input-text`、`.cbi-input-invalid`、
`.ifacebadge`、`.cbi-page-actions`、`.cbi-button-action`、`.pull-right`、`details/summary`。

> **统一性约束**：状态页不使用 `.table`。数值、状态与计数只用两种件——
> **瓦片**（一眼扫读的状态量）和**键值行**（明细与计数）——同一页不出现「卡片 + 表格」
> 两套视觉语言。层级由**位置与密度**表达，而不是由「换一种组件」表达：
> 瓦片有边框有阴影、键值行只有发丝分隔线，因此「把明细也做成瓦片」和「把明细做成表格」
> 是两个极端，都会毁掉层级——前者十几个方块读起来就是一张表格，后者与卡片割裂。

## 2. 配色方案

颜色**一律引用变量**，禁止在 JS/CSS 里写死色值。Argon 在 `:root` 提供的语义色：

| 变量 | 默认值 | PON 页面用途 |
| --- | --- | --- |
| `--primary` | `#5e72e4` | 链接、主按钮（主题自身使用） |
| `--success` | `#2dce89` | 正常：已注册 / 已同步 / O5 / 已应用 / 认证通过 |
| `--warning` | `#fb6340` | 进行中：等待同步 / 等待发现 / 未同步 / 待生效 |
| `--danger` | `#f5365c` | 异常：错误 / 注册被拒 / O7 / 应用失败 |
| `--info` | `#11cdef` | 中性提示 |
| `--gray` | `#8898aa` | 未知 / 不适用 / 线路已停止 |
| `--gray-dark` | `#32325d` | 标题与正文主色 |
| `--background-color` | `#f4f5f7` | 页面底色 |
| `--border-color` / `--text-primary` / `--text-secondary` / `--bg-light` | 由主题派生 | 卡片描边与文字，均带字面量兜底 |

状态语义映射（status.js 中的 `…Severity()` 函数）：

| 状态点 | 触发条件（例） |
| --- | --- |
| 绿 `ok` | `operational` / `in-sync` / `O5` / `registered` / `accepted` / `applied` / 布尔为真 |
| 橙 `pending` | `wait-line-sync` / `hunt` / `O1`–`O4` / `O6` / `pending` / 等待 CTC 发现 |
| 红 `error` | `error` / `O7` / `denied` / `password-mismatch` / `apply-failed` / 布尔为假 |
| 灰 | `stopped` / `not-applicable` / `Unknown` |

**无障碍约束**：状态点始终是 `aria-hidden` 的装饰件，旁边一定有文字把状态写出来。
颜色从不单独承载语义，因此不存在"只看颜色分不清状态"的问题，也避开了
`#2dce89` / `#f5365c` 作为文字色时对比度不足（约 2:1）的 WCAG 风险。

### 暗色模式：跟主题的 `data-argon-mode`，不能只跟系统偏好

`.onu-tile` / `.onu-list` / `.pon-chip` 需要 Argon 没暴露的四个颜色（surface / chip / rule / text），
在 `onu.css` 里以 `--pon-*` 声明，按模式各写一份。判色规则必须覆盖 Argon 的**三种**模式——
`argon.@global[0].mode` 由主题头部模板写进 `<html data-argon-mode="...">`：

| `argon.mode` | `data-argon-mode` | 生效方式 |
| --- | --- | --- |
| `dark` | `dark` | `html[data-argon-mode="dark"]`，与系统偏好无关 |
| `light` | `light` | 只吃 `:root` 的浅色（任何暗色规则都不匹配它） |
| `normal` | `normal` | 仅在 `@media (prefers-color-scheme: dark)` 内匹配 `[data-argon-mode="normal"]` |
| 非 Argon 主题 | 无该属性 | `html:not([data-argon-mode])` 跟随系统偏好 |

> **只写媒体查询会栽两次**（已经栽过两次）：主题被设成固定 `dark`、而机器系统偏好是浅色时，
> 媒体查询不成立 → 卡片被主题刷成 `#252526`，瓦片却还是白底 + `#32325d` 文字，读数几乎看不见。
> 反过来，显式 `light` 配系统 `dark` 也必须保持浅色：所以暗色规则只能挂在
> `dark` 与 `normal` 这两个取值上，不能挂在 `:root` 上。
>
> 验证方式：Playwright 里 `colorScheme` 取 light/dark 两遍，再手动把
> `document.documentElement.dataset.argonMode` 改成 `normal` / `light`，共五种组合比对
> 瓦片背景与文字的计算值（`getComputedStyle`），不能只看截图。

## 3. 字体方案

字体栈直接沿用主题：

```
--font-family-sans-serif: "Google Sans", "Microsoft Yahei", "WenQuanYi Micro Hei", sans-serif
```

字号刻度（全部来自主题既有层级，未新增）：

| 层级 | 规格 | 应用位置 |
| --- | --- | --- |
| 页面标题 | `h2` | 「PON 状态」「硬件身份」 |
| 卡片标题 | `h3`，1.1rem，`--gray-dark` | 每个 PON 线路 / 身份分组 |
| 分组标题 | `.onu-subhead`，0.875rem | 板级身份下的存储目标 |
| 指标名 | `.onu-tile > dt`，0.75rem，`--text-secondary` | 接收光功率等 |
| 指标值 | `.onu-tile > dd`，1.125rem / 600 | 同上 |
| 读数 | `.onu-num`，1.375rem / 600 | 收/发光功率、温度的数字部分 |
| 读数单位 | `.onu-unit`，0.8125rem / 500，`--text-secondary` | dBm / °C |
| 明细名 | `.onu-list > dt`，0.8125rem，`--text-secondary` | 线路详情与计数的标签 |
| 明细值 | `.onu-list > dd`，0.875rem / 600 | 线路详情与计数的值 |
| 说明文字 | `.cbi-section-descr`，small / 1.5 行高 | 卡片说明、字段描述 |
| 标识值 | `<var>`（主题：斜体 `#0069d6`） | ONU-ID、LLID、序列号、各类 ID |

`<var>` 是主题自带的等宽语义样式（对比度约 4.6:1，满足 AA），用于承载所有需要抄写的标识值，
比自己写一个 `.monospace` 更省也更一致。

## 4. 布局与断点

- 容器：`.cbi-map`（主题已为 flex 列 + 1rem 间距），卡片即 `.cbi-section`（白底、圆角、阴影）。
- 指标网格：`grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr))`，**无需媒体查询即可自适应**；
  仅在 ≤30rem（约 480px）时显式降为单列，避免小屏挤压。
- 键值列表：`.onu-list` 两列 `minmax(7.5rem, 32%) 1fr`；计数加 `.onu-list--split` 后
  ≥48rem（768px）变四列、每行两对，组内间距 1rem、组间 1.5rem，窄屏自动退回一对一行。
- 表单行：`.cbi-value` + `.cbi-value-title`（右对齐固定宽）+ `.cbi-value-field`，沿用主题表单节奏。
- 移动端优先：先保证 320px 单列可用，再向上增强为多列。

## 5. 组件清单与状态

| 组件 | 实现 | 状态 |
| --- | --- | --- |
| 模式/协议徽章 | `.ifacebadge` | 静态文本（XGS-PON / OMCI / EPON OAM） |
| 状态指示 | `.onu-state` + `.onu-dot[data-state]` | ok / pending / error / 灰 |
| 常显指标瓦片 | `dl.onu-tile` + `dt` + `dd`（读数用 `.onu-num` + `.onu-unit`） | 值缺失显示「未知」 |
| 折叠明细分组 | `details.onu-fold[data-onu-details]` + `.onu-subhead` + `dl.onu-list`（计数段加 `--split`） | 首段「线路详情」无小标题，其后按主题分组的计数段；≥48rem 时每行两对；数字 `tabular-nums` 对齐；轮询重建后保持展开态 |
| 折叠条目数 | `summary` 上的 `.onu-count` | 纯数字，提示是否值得展开 |
| 文本输入 | `input.cbi-input-text` | 校验失败加 `.cbi-input-invalid`（主题红色描边） |
| 操作按钮 | `.cbi-button-action` / `.cbi-button-negative` | 只读权限时 `disabled` |

## 6. 微交互

- 不新增动效：主题的按钮 hover/active 已足够，避免动画干扰长时间驻留的运维页面。
- 状态页 3 秒轮询：整块 `dom.content` 重建，重建前后读取并恢复 `details` 的展开集合，
  不会把用户展开的计数器合上。
- 写入板级身份：失败时把对应输入框标红并弹出 danger 通知；成功弹 info 通知并刷新基线值。
  「没有修改任何字段」也给出提示，避免点了按钮没反应。

## 7. 信息架构

菜单为**独立的顶级节点** `admin/onu`（不再挂在 `admin/network` 下），显示名 ONU，`order` 为 20。
父节点使用 `firstchild` 展开子菜单，并由顺序最前的 `admin/onu/status` 作为默认
落地页；不能使用 `alias`，否则 Argon 会把顶级 ONU 当成没有子菜单的普通链接。
父节点也不再用 `depends.uci.pon` 限制整个菜单。这样即使首次启动时 PON 配置尚未生成或为空，ONU
菜单仍会注册；菜单可见性也不依赖 rpcd ACL、UCI 配置或诊断程序是否存在。ACL
只约束页面发起的 UCI、ubus 和文件操作，不负责隐藏入口。页面本身再报告后端或
配置尚未就绪。
子页顺序（自上而下，**由 `menu.d` 的 `order` 决定，与 JSON 书写顺序无关**）：

| Order | 子页 | 视图 | 可见条件 |
| --- | --- | --- | --- |
| 10 | **状态** | `onu/status` | 始终显示 |
| 20 | **硬件身份** | `onu/hardware` | 始终显示 |
| 30 | **认证配置** | `onu/config` | 始终显示 |
| **35** | **上网** | `onu/internet` | 始终显示 |
| 40 | **IPTV** | `onu/iptv` | 始终显示 |
| 45 | **语音配置** | `onu/voice` | 始终显示 |
| 50 | **PON诊断** | `onu/diagnostics` | 始终显示 |

> ⚠️ **「上网」插在 30 与 40 之间，所以用的是 35 而不是 40 之后的值。** 现有两边分别是 30（认证）与
> 40（IPTV），中间还有空位；直接挤到 45/46 会把语音页顶乱。LuCI 在 `menu.d/*.json` 里按 `order`
> 排序，**书写顺序不影响显示顺序**——早期版本（`.lua` controller 时代）由 `entry()` 的注册顺序决定，
> 本树早已不在那个模型上。

> ⚠️ **`order: 20` 为什么能保证排在 Network 之前**：luci-base 的顶层
> `order` 是 **status 10 / system 20 / services 40 / network 50 / vpn 70 / logout 999**
> （不是 30），菜单由 `ui.js` 的 `getChildren()` 排序：`order` 升序，**相等时按节点名字母序**
> （`naturalCompare`）。`onu` 与 `system` 同为 20，但 `onu` < `system`，所以稳定落在
> Status 与 System 之间、Network 之前。想再往前（如排到 Status 之前）改成 **5** 即可；
> 想紧贴 Network 之前改成 **45**。注意顶层之间有 tie 时结果由节点名而非文件加载顺序决定，
> 所以在自己的节点里不要依赖"我文件写得早"。

> ⚠️ **ACL 与 UCI 名的关系**：改名只改包名/路径/ACL 名，**不改 `/etc/config/*` 的名字**
> PON 共用配置仍使用 `pon`；本项目自有业务配置使用 `onu-internet` / `onu-iptv` / `onu-voice`。

IPTV 原本是独立的 `luci-app-iptv` 包（菜单挂在 `admin/network/iptv`），现已整体并入
`luci-app-onu` 成为第四个子页：`/etc/config/onu-iptv`、`/etc/init.d/iptv`、`iptv-apply`
与 ACL 全部随包迁移，ACL 合并为单一 `luci-app-onu` 条目。原因是它配置的正是
「把 LAN 口桥接到 PON 上联承载的运营商 VLAN」，本来就是 PON 业务的一部分；
代价是 `luci-app-onu` 现在依赖 `firewall4` 与 `kmod-nft-bridge`。
IPTV 页始终显示；如果配置或后端组件尚未就绪，页面内报告具体状态。

### 状态页

每张 PON 线路 = **一张卡片**，自上而下两层，密度递减：

1. **常显指标网格** `.onu-grid`（瓦片）：两种模式固定六项，第一行为**光信号、ONU 状态 / MPCP
   状态、业务状态**，第二行为**接收光功率、发射光功率、上行发送**；上行发送显示「已就绪 / 未就绪 / 未知」。线路总状态保留在标题栏，
   详细的生命周期值也可在线路详情中查看，避免再占一张重复瓦片。收发光功率与详情中的温度用
   `.onu-num` + `.onu-unit`，数字压过单位。业务状态直接读 `datapath.service_ready`，两种模式都显示；
   注册尚未完成显示「等待注册」，注册完成但业务未就绪显示「等待业务配置」，缺失值显示「未知」。
2. **折叠「线路详情」** `details.onu-fold`，默认合上，统一按六组展示：
   「线路配置」（当前/配置模式、配置状态、线路状态、PCS 配置档）、
   「链路就绪状态」（接收器、PHY 与 GTC/XGTC 或 PCS 同步、数据通路）、
   「注册与身份」（ONU-ID 或 LLID0、配置/当前生效 SN、SN 锁存与待生效状态，以及 ITU-T 的
   Registration-ID 状态）、「链路事件」、「帧计数」（ITU-T）或「注册过程」（EPON）、
   「光模块」（温度、电压/偏置电流、校准和发射门，读取失败时附原始错误码）。沿用普通键值行，宽屏每行两对，
   不增加交互控件。

> **配置身份与运行身份分开**：配置的 SN 仍显示 UCI 覆盖值或板载身份来源，当前生效 SN 单独读取
> 驱动 `active_serial_number`，对应本次线路启动锁存的值。读取失败或旧驱动不支持时显示「未知」，
> 不用本机配置代替运行值。SN 和 Registration-ID 的下一次启动配置标志、待重载标志按后端实际字段展示。
> EPON 不显示 ITU-T 专属的 PHY ready、GTC/XGTC、ONU-ID、Registration-ID 或 GEM/PLOAM 计数。
>
> **等待与故障分开**：启动中尚未检测到光、尚未同步、尚未建立数据通路等使用等待色；线路停止时
> 未就绪值保持中性。正常运行或报告故障时，异常的就绪标志使用故障色。缺失字段不填成 `0` 或「否」，
> 不可用的光学读数不展示 `NaN` 或伪造的零值；64 位累计计数保留原始十进制字符串。
> 窄屏标题徽章单独成行，避免较长的 10G-EPON 模式名浮动到指标网格旁边、挤窄瓦片。

> **为什么线路详情与计数合成同一个折叠**：两者在同一个时刻被读——瓦片说"这条线有问题"，
> 紧接着要问的就是"配置对不对"（详情）和"丢在哪一层"（计数），拆成「常显详情 + 折叠计数」
> 等于只把后半段藏起来。合成一个折叠后卡片静止时只有瓦片一行高，排查时一次展开全都能看。
> （早期版本让线路详情常显、只有计数折叠，理由是详情与瓦片一起读；实测常显的十来行把
> 状态页拉得过长，得不偿失。）

> **折叠头统一叫「线路详情」，不再单列计数标题**：`ITU-T PON counters and diagnostics` /
> `EPON line counters and diagnostics` 两个词条随之作废（`.po` 里已移除）。分组的小标题
> 已经说明每段是什么，再套一层"计数与诊断"只是重复。

> **排序原则：状态优先于标识。** 常显网格只放"看一眼就知道线通不通"的量——
> 即设备状态（ONU state / MPCP state）和实时光功率这类会随链路变化的量。
> ONU-ID / LLID0 这类**分配下来的编号**只在注册成功后才有意义、且不随链路状态变化，
> 一律放在「线路详情」里。

> **ONU 状态瓦片用 ITU-T 的七个状态名，且不翻译。** `displayOnuState()` 展开 G.987.3 的
> O1 Initial / O2 Standby / O3 Serial-Number / O4 Ranging / O5 Operation / O6 POPUP /
> O7 Emergency-Stop，全部按英文原样输出（**不套 `_()`**，`.po` 里那五条旧译文已删除）——
> 它们是协议标识符，不是界面文案。取值由驱动给：O2/O3 靠 SN 请求/已发中断区分（MAC 的
> `ACTIVATION_ST` 把两者并成一个值）、O6 是丢下行又还持有 ONU-ID 时的软件状态、
> O7 来自 `Disable_Serial_Number` 的 disable 选项，此时上游保持关闭，直到 OLT 重新 enable
> 串号或重启 PON 接口。完整 O1–O7 由 `airoha-xpon` 的“报告七个 ONU 状态”改动提供
> （`naoki66/openwrt-pon-drivers-enhanced`，commit `e19bde0`，合并提交 `82708b2`）。
> 旧驱动把 O2 与 O3 并报为 `O2_3`（其余 O1/O4/O5/O7 照报），页面仍保留该分支做旧驱动
> 兼容；新驱动已单独上报 O3 与 O6。

> **GTC/XGTC 状态属于线路详情，不属于瓦片。** 它只是 ONU 状态之下的那一层帧同步，
> 同一信息在 EPON 侧就是详情里的「PCS synchronized」；做进瓦片会让 ITU-T 比 EPON 多一块，
> 破坏两侧对称。位置沿用改版前/上游的顺序：**PHY ready → GTC/XGTC 状态 → ONU-ID**。

> **模块电压/偏置电流共用一行，统一放在「光模块」分组。** 这两项是 SFF-8472 的 Vcc / Tx bias，
> 格式沿用总览页：`3.25 V / 12.06 mA`，两值均保留两位小数，不与链路同步或注册身份混排。

层级由**密度**表达：瓦片（有边框有阴影）→ 键值行（只有发丝分隔线），折叠只改变可见性、
不改变语言，因此展开折叠不会突然换一种组件。
OMCI / EPON OAM 同为「常显指标网格 + 折叠『协议详情』键值列表」，并按线路模式只显示对应协议的那一张。

> **EPON OAM 常显六项**：OAM 承载状态、IEEE OAM 发现、CTC 发现、LOID 认证结果、CTC 协商版本、
> OAM 报文收发。承载状态只代表接口 carrier，不能等同于协议发现完成；尚未就绪和等待发现用等待色。
> 标题徽章显示当前配置的协议和会话阶段。协议详情默认折叠，保留本机 LOID、最后下发的 CTC VLAN
> 对象/模式、解析错误，认证被拒绝时显示原始失败码。VLAN ID 汇总作为普通详情条目，用逗号分隔显示，
> 内容较长时自然换行；模式只描述最后一次成功 Set 的对象，不能套用到汇总列表的全部 VLAN。
> 三秒轮询保留折叠展开状态、摘要焦点和页面位置。

> **OMCI 瓦片与折叠的分工**：常显瓦片 = OMCI 通道、认证结果、数据通路状态、**认证方式**、
> **OLT 厂商 ID**；`ACTIVE_ALLOC_ID` / `ACTIVE_GEM_ID` 只在线路起来后才有值、线路一断就没了，
> 与 ONU-ID / LLID0 同属"分配下来的编号"，所以放回折叠的「协议详情」里。认证方式瓦片紧跟
> 认证结果瓦片：前者答"用哪种凭据"，后者答"认证通过了没有"，标题不同、值也不同，
> 不会读成同一格。

> **「组播下行 VLAN ID」按 G.988 还原语义，且只呈现 OMCI 自己给的东西。** 下行组播/IGMP 的打标
> 由 Class 309 属性 16（Downstream IGMP and multicast TCI，3 字节 = 1 字节动作 + 2 字节 TCI）
> 决定，只有 2/3/4（添加 / 替换 TCI / 替换 VID）才在 TCI 里给出 VLAN —— 这三种显示 VLAN 号；
> 0/1（透传 / 剥除外层标签）和 5..7（VID 取自用户侧的组播业务包表）本身不含 VLAN，于是这行写
> 「OMCI 未下发 · OLT 只下发标签动作」，动作码另起 `Multicast downstream tag action` 一行承载，
> 不再像"有配置但读不出来"。
>
> 两台真机（2026-10-12）都是 `01 0000`（剥除外层标签），且 OMCI 里根本找不到线上真正跑的那个
> 组播 VLAN：ME 281 的组播地址表行（VPI/Port-ID + VCI/spare + IP 起址 + IP 止址，12 字节）
> **不含 VLAN**（第 2、3 字节是 VCI/spare，别当 VLAN 读）；ME 84 的 VLAN 白名单里只有单播业务
> VLAN；30.1 全量 datapath 里搜 `0fc3`(4035) 零命中。**结论：OLT 不通过 OMCI 告知组播 VLAN。**
>
> **这条卡片的信息边界**：OMCI 协议详情里**只放 PON 或 OMCI 读到的值**。本机侧的值（`onu-iptv`
> 的 `service_vlan` / `multicast_vlan`）属于 IPTV 页面——把它搬进这张卡片，等于用配置去冒充
> "OLT 说了什么"，会把 PON 信息读坏；因此这里**不读 uci、不做"配置 vs OMCI"比对、不标红**。
> 想对照就去 IPTV 页面看配置值，本站只负责如实转述 OLT 说了什么。
>
> 线上真值只能抓 `pon0`（组播走 GEM 65534，`pondctl datapath` 里 VLAN 全通，所以 OLT 推什么
> VLAN 都原样落到 `pon0`）：`tcpdump -i pon0 -e -nn -c 80 | grep -o 'vlan [0-9]*' | sort | uniq -c`。
> 本页**不做自动采集**，只把「OMCI 未下发」写清楚，判断交给用户。

设备只有一个固定的 PON 口，因此状态页标题只显示 `PON`、`OMCI` 或 `EPON OAM`，
不再展示 `line0`、`pon0` 等内部 section 和设备名；这些标识仍用于后端数据关联及折叠控件 ID。

### 硬件身份页（板级数据与 ONU 身份统一入口）

| 区块 | 数据来源 | 说明 |
| --- | --- | --- |
| 板载身份 | `pon-board-identity`（Flash） | 身份字段按存储目标分组，**逐个就地改写** |
| PON board data（**最下面一块**） | `airoha-pon-data`（Flash） | 整份镜像的两个方向：**「下载备份」**与**「上传并写入」**；目标多于一个时才出现目标下拉 |
| ONU 身份 — OMCI | UCI `pon.omci` + UCI `pon.xpon`（序列号） | 仅当线路为 **GPON / XG-PON / XGS-PON** 时显示 |
| ONU 身份 — EPON OAM | UCI `pon.oam` | 仅当线路为 **EPON / 10G-EPON** 时显示 |

> ⚠️ 底部两块**顺序固定**：先「板载身份」（改字段），再「PON board data」（整份替换）。
> 上游 `config.js` 的 "PON board data" 卡片就是后者，本页把它并到硬件身份页的**最下面**，
> 与身份字段上下相邻——两者写的是同一份镜像，分开两页会让人以为是两个不相干的东西。

#### ⚠️ 页面里的东西必须挂在 form map 上，不能自己在 `m.render()` 外面拼 DOM

判定"某个区块在标签页下不显示"时，先看它是**怎么被挂上去的**，而不是先怀疑样式。
LuCI 的 `form.js` 在 `renderTabContainers()` 里只为 **section 内注册的 option** 建
`data-tab` 容器，主题（Argon）的标签 JS 只显示这些容器里的内容：

- `s.option()` / `s.taboption()` 注册的 → 一定会被渲染进对应标签页；
- 在 `m.render().then(map => E([], [ ...手写卡片..., map ]))` 里**自己拼的 DOM** →
  只是 map 的兄弟节点，既不进任何 `data-tab` 容器，也不会被标签逻辑显示。

> ⚠️ **本页原先就是这个坑**：板级身份卡片是手写的 `E('div', { class: 'cbi-section' })`，
> 被 `cards.concat([ map ])` 放在 map 外面，于是整张卡在任何情况下都不显示，
> 而被误判成"上传入口丢失"。修法是**把卡片改成 form section**（`m.section(...)` +
> `s.option(...)`），让所有内容都进入 map。上游 `pbs05/openwrt-pon-userspace` 的
> `config.js` 里那段 "PON board data" 同样是手写卡片拼在 map 后面——**照抄它的写法不行，
> 要照抄的是它的操作**（目标存储 + 上传并写入），那部分收进本页最下面的 section。

**板级身份与板级数据本来就是同一个东西的两面**，所以放在相邻的两个 section：两者都通过
`board.json` 的 `pon_data` 定位存储目标，`pon-board-identity write` 是读出镜像后
**按 offset 就地改写字段**再写回，`airoha-pon-data write` 则是**整份镜像替换**。

一台设备通常只有**一个** `pon_data` 目标（DSD 分区），因此页面上：

- **目标下拉只在真的有多个目标时才建**——单目标时下拉永远只有一项，是噪音；分区名与容量
  由 `airoha-pon-data list` 的 label 直接显示成一行文字；
- 也不存在"只能写校准、没有身份字段"的目标，所以身份字段只在 `identity.targets` 声明了
  字段时出现；`airoha-pon-data list` 失败时仍会退到 `pon-board-identity` 报告的目标；
- 全页**只有一个**「上传并写入」，在最下面的「PON board data」里——它是整份替换，
  与"改几个字段"不是一个量级的操作。

> ⚠️ **两个 section 的合成实例名必须不同**（`board` 与 `image`）。`TypedSection` 的
> `renderContents()` 用 `cbi-<config>-<sid>` 给实例节点编号，两个 section 同用 `board`
> 会产出两个同 id 的节点；同时要 `s.anonymous = true`，否则实例名会被打印成第二个 `<h3>`。

> ⚠️ **这个上传入口的措辞必须是「板级身份文件」，不能叫「校准镜像」。** 上传的就是 DSD 分区的
> 整份镜像，身份字段与校准数据都在里面；设备并不存在一个"只能写校准"的目标。早期版本把它标成
> 「校准镜像」后，用户按"板级身份"去找就完全找不到入口，等于把功能改没了——措辞本身承载了
> "这个分区是什么"的信息，不能随意降级成其中一半。

> ⚠️ 两个动作共用一份镜像：**写板级身份文件会覆盖同一目标里的身份字段**。这不是能靠 UI 规避的，
> 所以在 section 说明里直接写明，而不是把两者藏在不同的 section 里假装无关。

**备份与写入是同一份镜像的两个方向**，所以并排放进「板级身份文件」分组，不做第二个 section：

- 「**下载备份**」：`airoha-pon-data read NAME` 把整份镜像读到固定路径
  `/tmp/pon-board-backup.bin`，前端用 `fs.read_direct(..., 'blob')` 触发浏览器下载，
  文件名带目标名与时间戳——**与诊断页下载诊断包同一套路**，镜像不经过页面自身持有；
- 「**上传并写入**」：仍是 `ui.uploadFile()` + `airoha-pon-data write NAME` 整份替换、
  读回校验，原镜像另存 `/tmp/pon-board-data.*.bin`。写入前加了确认弹窗：这一步要动
  Flash，而且会连同身份字段一起覆盖。

> ⚠️ 备份只读 Flash，因此**不随 `m.readonly` 禁用**。ACL 相应地在 `read` 段放开
> `/usr/libexec/airoha-pon-data read *` 的 exec 与 `/tmp/pon-board-backup.bin` 的 read；
> 同时要在 `read` 段的 `ubus.file` 里列上 `exec`，否则 read 段里那些命令对只读用户
> 永远不可达（`fs.exec` 走的就是 `file.exec`，光在 file 列表里放行不够）。
> 写入仍留在 `write` 段，只有可写用户可用。

保存走 `handleSave()`：先 `save` 表单（UCI 的线路身份覆盖项），再逐目标
`pon-board-identity write` 写板级字段，最后 `apply`。板级写入放在 UCI 之后，
这样板级失败时不会留下"UCI 已改、镜像没动"的静默不一致。

降级仍然是各自独立：`pon-board-identity list` 失败 → 板载身份只剩一行说明，PON board data
照旧；`airoha-pon-data list` 失败 → **上传与备份按钮仍然保留**（`pon-board-identity` 的目标名同样来自
`pon_data`，可以直接当 `airoha-pon-data write` / `read` 的目标用）；两者都失败 → **两块都还在，
只是各自写明原因**，不影响下面的 ONU 身份区块。

> ⚠️ **卡片"消失"会被读成"功能被删了"**，所以底部两块**永远渲染**，缺数据时用一行
> `DummyValue` 说明缺的是什么（`identity` 没声明 / `pon_data` 没声明 / 读失败），
> 而不是 `if (!…) return` 把整块砍掉。
>
> ⚠️ **`loadIdentity()` 里每个字段的 read 必须各自 `.catch()`。** 原来的写法把所有 field 的
> read 串成一条 `sequence`，**任何一个字段读失败就会 reject 整条链**，`loadIdentity()`
> 落到外层 `.catch()` 返回 `null` —— 于是"一个字段读不出来"表现成"整块板载身份不存在"，
> PON 序列号与板载 MAC 全部消失。现在失败的字段记成 `null`（渲染成空输入框），布局照旧。

两个 ONU 身份区块都由 `s.filter` 按 `xpon.mode` 生效（与状态页同一套 `isEponMode()` 判据），
并在区块内显示「PON 线路」和「线路模式」两个只读字段，避免多线路设备上认错区块。
EPON 与 GPON 的字段集合不同（EPON 多了 CTC 型号代码、芯片 ID，软件版本的上报字段也不同，
且各字段长度上限不同），因此分两个 section 而不是合并成一个。

#### OMCI 设备标识与 EPON 短型号

OMCI 只显示「设备标识」（`equipment_id`），接受 1–20 字节，作为 ONU2-G 的 20 字节
Equipment ID（属性 1）上报。前端在输入框中预填 `AN7581-XG-PON-ONU`，后端在未配置或留空时
使用同一个默认值。旧的 OMCI `model` 选项不再参与取值；如需上报铭牌型号，可填写设备标识。

EPON 的「兼容设置」提供默认关闭的「38 字节设备信息」开关。厂商标识符、CTC 型号代码
（`model`）、硬件版本和软件版本（`software_version`）均放在此处，仅在 CTC 且开关开启时显示。
芯片 ID 放在「设备标识」，不依赖该开关；留空使用 `0000758100000000`。
不上报的 OAM 设备型号（`equipment_id`）不提供输入项。
芯片 ID 仅在 CTC 协议下显示。以太网口数量不提供编辑入口，后端在设备能力
`0xc7/0x0004` 与 `0xc7/0x0007` 中固定上报 4；旧 `ge_ports` 配置被忽略。
实际注册 SN 继续由「线路设置」统一配置，不在 EPON 设备标识内新增独立 SN。

当前 CTC OAM 的 `0xc7/0x0001` 默认返回完整的 8 字节实际注册 SN；开启兼容选项后返回
厂商 ID 4 字节＋CTC 型号代码 4 字节＋控制接口 MAC 6 字节＋硬件版本 8 字节＋软件版本 16 字节。
兼容选项及字段覆写均不修改实际注册 SN。`0xc7/0x0002` 独立返回 `firmware_version`
（最多 127 字节）；页面在「设备标识」中将它显示为「软件版本」，仍保存到原配置键，
保留 1–127 字节校验和留空时的 `V2.0` 默认值。38 字节块的软件版本使用独立的
`software_version`，限制为 1–16 个 ASCII 字符；旧 OAM `equipment_id` 保留读取但不参与上报。

#### 序列号（SN）从「PON 线路」移到这里

序列号是**ONU 向 OLT 注册用的身份**，与板级身份同属一类，因此放在 ONU 身份—OMCI 区块，
紧挨着厂商 ID 等身份字段。**成对出现**：

| 字段 | 来源 | 可编辑 | 说明 |
| --- | --- | --- | --- |
| 序列号（SN） | UCI `pon.xpon.serial_number` | 是 | 覆盖板级烧录值；留空则按烧录值注册 |
| 板级序列号（SN） | `pon-board-identity read <target> pon_sn` | 否（在「板载身份」里改） | 烧录在 Flash 里的值 |

两者并排是为了**一眼看出不匹配**——注册失败时这是第一个要查的点。可编辑的那个仍写回
`pon.xpon.serial_number`（由 `pon.init` 下发给内核 `xpon/serial_number`），没有换存储位置，
只是换了所属区块与措辞。

`pon.init` 的回落顺序相应变为 **UCI 覆盖值 → 板级烧录值 → `default`**：留空不再直接等于
`default`，而是先用烧录值。板级读取失败（无 `pon_sn` 字段、无 `pon-board-identity`）仍
回落 `default`，行为与从前一致。

原 configuration 页的两个「ONU identity」标签页已移除，改为在该分区留下指向硬件身份页的说明。
原 configuration 页末尾的「PON board data」上传卡片也已移入硬件身份页**最下面一块**（名字沿用
"PON board data"：它就是写进 Flash 的板级身份文件，与身份字段同类；config 页只留一行指向说明）。

#### 身份字段留空时的取值

硬件身份页的 OMCI 字段留空时，守护进程按下表取默认值：

| 字段 | 取值 | 为什么 |
| --- | --- | --- |
| `vendor_id`（厂商 ID） | 注册所用序列号的前四个字节；无法取得时用 `ZTEG` | 对应 ONU-G 的厂商标识 |
| `equipment_id`（设备标识） | `AN7581-XG-PON-ONU` | 与上游默认值一致，填入 ONU2-G Equipment ID |
| `hardware_version`（硬件版本） | `V2.0` | 未设置和留空使用同一默认版本 |
| `software_version`（软件版本，即主/备软件版本） | `V2.0` | ME 7 的两个 image 报同一个默认版本 |

显式填写的身份字段始终优先。OMCI 和 OAM 的硬件版本、软件版本均默认 `V2.0`，
OAM 独立的 `firmware_version` 也默认 `V2.0`，不再从板型或运行镜像推导这些版本。
前端版本输入框均以 `V2.0` 为占位符；OAM 硬件版本及 `software_version` 仅在 38 字节模式上报，
「设备标识」内的 OAM「软件版本」由独立的 `firmware_version` 上报。保留各自的长度
校验；CTC 的 `model`、`chipset_id` 保持各自默认值。

> 驱动只在线路 opened 时才把 pending 身份锁存成 active（`airoha-xpon-main.c`
> 的 `identity.active_identity = identity.pending_identity`），守护进程启动时读到的
> `active_serial_number` 常常还是 `none`。因此厂商 ID 必须与 ONU-G 属性 3 一起刷新：
> `Mib::set_onu_serial()` 总是把属性 1 更新成该序列号的前四个字节，晚到的 SN 也能跟上；
> OAM 侧则在拿到 SN 后重新 adopt 一次。

### ONU 类型与运营商制式：走「ONU 能力」ME，不走 ONU2-G 属性 3

> ⚠️ **ONU2-G（ME 257）属性 3 不是 ONU 类型。** 它是 **vendor product code**（厂商产品码，
> 2 字节）：G.988 的定义（本地 `omci-lib-go` 生成代码）与厂商参考实现（`_omci_ref` 的
> `mib_Ont2g.h` 把该属性命名为 `VPCode`，`omci_PonResetOntGOnt2G()` 也只填设备号、队列数与
> GEM 数）都这么写。曾经把 SFU/HGU/SBU 写进该属性高字节的 `onu_capa` 实现**已经删除**：
> OLT 不会从那里读类型，改它不会有任何效果（真机现象就是「下拉框怎么改都还是 SFU」）。

OLT 判断 ONU 大类型读的是运营商规范的 **「ONU 能力」（ONU capability）ME**，三家的类号与
规范版本各不相同：

| 运营商 | ME 类号 | 属性（顺序） |
| --- | --- | --- |
| 中国电信 CTC | `0xFFF9` | operator ID(`CTC`) / 规范版本 / ONU 类型 / Tx 供电控制 |
| 中国联通 CUC | `0xFFB1` | operator ID(`CUC`) / 规范版本 / ONU 类型 / Tx 供电控制 |
| 中国移动 CMCC | **无** | 两份厂商参考（Realtek OMCI 源码、Airoha OMCI 适配库）都没有移动的能力 ME |

ONU 类型取值三家一致：`0` SFU / `1` HGU / `2` SBU（电信另有 CBU/MDU/MTU/RSD 的扩展取值）。

#### 落点：`carrier` + `onu_type` 放在「PON 模式」

它们与线路模式同为**线路注册属性**（描述这条线以什么身份注册），因此 UI 放在「PON 模式」
板块、线路模式之上，UCI 落在 `xpon` 段，而不是 `omci` 段。后端读取走 `agent.rs` 显式跨段：

```rust
identity.set_carrier(line.option("carrier"));
identity.set_onu_type(line.option("onu_type").or_else(|| line.option("onu_capa")));
```

最后一行保留 `onu_capa` 作为**旧名的回落值**，让已经写好的配置继续生效。

| 选项 | 含义 | 默认 |
| --- | --- | --- |
| `carrier` | `auto` / `ctc` / `cuc` / `cmcc`：提供哪家的能力 ME | `auto`（两家都提供） |
| `onu_type` | 能力 ME 中上报的类别：0 SFU / 1 HGU / 2 SBU | `1`（HGU） |

能力 ME 的 operator ID 与规范版本随制式固定（电信 `CTC` / `0`，联通 `CUC` / `3`），不提供单独配置；
CTC LOID 认证 ME `0xFFFA` 的 operator ID 同样取自制式（`ctc`/`auto` → `CTC`，`cuc` → `CUC`，
`cmcc` → `CMCC`），避免同一概念出现第二个配置源。

`auto` 同时上报电信与联通的能力 ME：各 OLT 只读自己那一类，读不到就当未知 ME，所以一份固件
可以同时兼容两家。`cmcc` 不额外上报任何能力 ME，保持标准 MIB，类型由移动 OLT 自己的模板
决定——**这一条是当前实现的边界**：如果移动侧实际要求某个能力 ME，只需要在
`config.rs` 的 `CarrierProfile::capabilities()` 里补一行（类号 + operator ID + 规范版本），
`schema.rs` 再补对应的 ME 定义即可，其余逻辑（class table 广告、实体的插入与「未知 ME」应答）
都已按数据表驱动写好了。

确认移动侧到底读哪个类号的办法：在移动 OLT 上删掉这台 ONU 后重新注册，同时
`pondctl events --line line0` 抓 OLT 的请求，看有没有对某个 `class=` 的 GET。

重建后同样可以验证电信/联通这条链路：OLT 侧删掉 ONU 重新注册，`pondctl events --line line0`
里应出现 `class=65529`（0xFFF9，电信）或 `class=65457`（0xFFB1，联通）的 GET，并且 OLT 侧
的 ONU 类型应从 SFU 变成能力 ME 里声明的那一类。**类型是开局属性**：OLT 只在注册/MIB upload
时读一次并缓存，所以改完必须让 OLT 重新识别，只重启 ONU 不会刷新 OLT 的显示。

> EPON 侧的同类信息在 CTC OAM 的 ONU 能力叶子里（`oam/ctc.rs`）。那一侧目前仍按 HGU 写死，
> 本次只改 OMCI 侧；EPON 线路要跟 `onu_type` 联动，需要按 CTC OAM 的叶子布局另做一次。

#### 不按类型裁剪上报实体

> ⚠️ **不要因为 `onu_type != HGU` 就摘掉 VEIP，也不要因为 `onu_type == HGU` 就摘掉 PPTP。**

HGU 同时上报 PPTP(11) 与 VEIP(329) **是功能完整的体现，不是类型混淆**：PPTP 描述设备具备的
物理 LAN 口，VEIP 描述承载网关业务的虚拟管理接口，二者是同一台设备的两类不同对象。业务实体
（PPTP/VEIP）只作佐证与补充描述，不用来推翻能力 ME 里声明的类型；本仓库 `mib.rs` 同时
`insert` 两类实体是**正确行为**，无需与 `onu_type` 联动裁剪。

### 认证方式：LOID 与 Password 是二选一，不是"LOID 是否配置"

**运营商发什么凭据，就用哪种认证方式**，这是运营商的属性而不是 ONU 的偏好：

| 认证方式 | 凭据 | 上报的 ME |
| --- | --- | --- |
| LOID 认证 | `loid`（纯 LOID，或 LOID + LOID 密码） | `CLASS_CTC_LOID_AUTH`（0xfffa） |
| Password 认证 | `registration_id` | 不上报 LOID ME，`registration_id` 作为凭据 |

> ⚠️ **不要把 `loid` 为空直接解释成 `loid-not-found`。** 空 LOID 只是"没有 LOID"，而
> OLT 报 `loid-not-found` 是因为**它被要求查一个不存在的 LOID**。两者之间隔着一个真正的
> 错误：把空的 CTC LOID ME 报给 OLT。

> ⚠️ **不要把 `loid_configured=false` 当作必然失败条件。** Password 认证的线路上它就是
> 正常状态，标红是把用户的正确配置说成故障。

因此判定收敛到**一个**函数 `advertise_ctc_loid_auth()`：

```rust
match self.auth_mode {
    AuthMode::Password => false,          // 凭据是 Registration-ID，不上报 LOID
    AuthMode::Loid => !self.loid.is_empty(), // 有 LOID 才有东西可供 OLT 查
}
```

MIB 只在这个函数为真时才 `insert(CLASS_CTC_LOID_AUTH, ...)`——**没东西可查就根本不提供这个
ME**，OLT 也就无从报 `loid-not-found`，更不会对已经到 O5 的线路 Deactivate。这是
password-only 场景下 O5 反复掉线的根因。

`AuthMode` 只有 `Loid` / `Password` 两个值（`auth_mode` 未配置时不叫"第三种模式"）：
`loid` 非空 → `Loid`，否则 → `Password`。落库则在 `pon.omci.auth_mode`，下拉二选一，
`loid` / `loid_password` 仅在 LOID 认证下显示（兼容早期配置：两个 `depends()` 调用是 OR，
`auth_mode` 为空时同样显示，不至于把老配置的 LOID 藏起来）。

状态页同理由 `credentialSeverity()` 判定，不再直接用 `booleanSeverity(loid_configured)`：

| 场景 | 显示 | 严重度 |
| --- | --- | --- |
| Password 认证，未配 LOID | Registration-ID | 中性 |
| Password 认证，残留 LOID | 已保存 LOID，但当前不使用 | 中性 |
| LOID 认证，已配置 | 已配置 | ok |
| LOID 认证，已上报 LOID ME 但 LOID 为空 | 未配置 | **error**（唯一真故障） |
| LOID 认证，未上报 LOID ME | 未配置 | 中性 |
| 旧 agent 未上报 `auth_mode` | 回退为布尔显示 | 有 LOID 才 ok |

`auth_mode` 与 `ctc_loid_advertised` 都进了 OMCI 状态 JSON，所以页面判定的是
**agent 实际做了什么**，而不是**配置看起来像什么**。

认证**结果**磁贴（OMCI 卡片第二格）随认证方式切换，始终回答"这条线路认证成功了没有"：

| 认证方式 | 判据 | 磁贴标题 | 值 |
| --- | --- | --- | --- |
| LOID 认证，ME 已上报 | `ctc_loid_advertised` 为真 | LOID 认证结果 | OLT 回写的 `authentication_meaning`（未收到 → 「OLT 尚未上报」pending） |
| LOID 认证但无 LOID 可查 | `ctc_loid_advertised` 为假 | LOID 认证结果 | 不适用（中性） |
| 密码认证 | `auth_mode=password` | **密码认证** | PLOAM 注册结果：O5 → 认证通过（ok）；O7 → 尚未认证（error）；其余 → 等待结果（pending） |
| 旧 agent 未报 `ctc_loid_advertised` | `!== false` | LOID 认证结果 | 维持原显示，不误伤 |

> ⚠️ **密码认证的结果不在 OMCI 里。** 注册 ID 由 PLOAM 注册阶段校验：OLT 认就分配 ONU-ID
> 把 ONU 带到 O5，不认就不给注册。所以密码认证线路的认证结果只能取 ONU 状态——显示
> 「不适用」虽然不算错，却把"认证成功了吗"这个问题原样推给读者，而答案（O5）本来就在
> 旁边的 PON 卡片上。这里给结论比给"不适用"有用。


### 语音配置页

`view/onu/voice.js` 是一张 `form.Map('onu-voice')`，按运营商光猫「应用 → 宽带电话设置」的子页
（语音配置 / 数图配置）组织成**六个** section，顺序与设备一致：

| Section | 类型 | 内容 |
| --- | --- | --- |
| 语音业务网络 | `NamedSection('network','network')` | **本页唯一的开关「启用语音业务」**（`onu-voice.network.enabled`）、交付方式（route 本机三层 / bridge 专用口桥接 / trunk 单线复用）、上联设备、VLAN ID、桥接模式专用语音口、单线复用 Trunk 口、IP 获取方式（仅 route：DHCP / 静态）、静态四件套、以及只读的派生接口行 |
| 语音配置 | `NamedSection('config','voice')` | 语音协议（H.248 / 软交换 SIP / IMS SIP）、DTMF 转移模式、PayLoad 类型值、来电显示、拍叉时间间隔上下限、催挂音/忙音/久叫不应时间、Codec 协商规则、传真编码方式、传真协商方式、同步话机时间，**以及唯一 FXS 口的三行只读标识（FXS 设备 / PCM 通道 / 终端 ID）与其参数**（认证用户名、认证密码、电话号码——后三项仅 SIP、呼出增益、呼入增益、开启回声抑制） |
| H.248 | `NamedSection('h248','h248')` | 仅协议为 H.248 时出现。四个 tab：基本配置（编码类型、主备服务器地址与端口、MG 注册方式、域名、MG 端口、授权方式、物理端点前缀）、资源（RTP 临时端点前缀/起始/对齐模式/数字长度/数目）、高级配置（ACK 消息、长定时器、PENDING 定时器、重传定时器、重传次数/间隔/时长、重注册周期）、心跳（模式、周期、次数） |
| SIP | `NamedSection('sip','sip')` | 软交换 SIP 与 IMS SIP 共用。四个 tab：服务器（代理/注册/出局代理/归属网关域名的地址、端口与承载协议）、备用服务器（代理/注册/出局代理的备用地址、端口与承载协议）、高级配置（信令 DSCP、媒体 DSCP、注册周期、注册重试周期、会话更新周期、最小会话更新周期）、心跳（开启心跳、周期、超时次数、模式） |
| 数图配置 | `NamedSection('digitmap','digitmap')` | 启用拨号计划、匹配模式（最大/最小匹配）、摘机不拨号时间、拨号短定时器、拨号长定时器、数图（多行文本） |
| 编码设置 | `TableSection('codec')` | 四行 codec：编码（G.711 A-law / G.711 u-law / G.722 / G.729）、打包时长、优先级 |

> ⚠️ **只有一个 FXS 口，所以没有「线路设置」卡片。** 板子的语音口就是
> `/dev/en75xx-fxs0`（PCM 通道 `PCM0`，向软交换上报的终端标识 `EN75XX/0`），没有第二路可选，
> 因此「第几路」这个概念在 UI 上不成立：三行只读标识直接放进「语音配置」，
> 增益 / 回声抑制 / SIP 账号也从原来的线路段移进 `onu-voice.config`。
> `codec` 段同样不再带 `line` 字段——编码就是这一路的编码列表。

> ⚠️ **全页只有一个「启用」开关，就是 `onu-voice.network.enabled`（页面上叫「启用语音业务」）。**
> 原先「语音配置」卡片里还有一个 `onu-voice.config.enabled`，但**全仓没有任何消费者**：
> `voice-apply` 只做 IP 承载（它的 `config_get_bool VN_ENABLED network enabled` 是唯一入口），
> 本树也没有语音守护进程，所以那个开关是一个"点了没反应"的死开关，
> 中文标签还与网络的那个撞成「启用语音业务」/「启用语音业务网络」两个近似名字。
> 两个合并成有后端响应的那一个：开关留在 `network` 段（后端读的就是它），
> 文案改成「启用语音业务」并在描述里写明它是全页唯一开关、关闭时什么都不写。
> `onu-voice.digitmap.enabled`（启用拨号计划）性质不同——它是"要不要下发数图"的配置开关，保留。

> **语音 VLAN 的三种交付方式（`onu-voice.network.mode`，旧配置无此选项时按 `route` 处理）：**
>
> | 模式 | 拓扑（受管 UCI 段 → 内核设备） | 是否占 LAN 口 | 三层/防火墙 |
> | --- | --- | --- | --- |
> | `route`（默认，兼容旧行为） | `luci_voice_vlan`（8021q）→ `ct-voice`；接口 `voice` 带 `luci_voice=1` 标记 | 否 | ONU 自身 DHCP/静态取地址；`luci_voice_zone`（name=`voice`，in/out/forward=DROP/ACCEPT/DROP） |
> | `bridge` | `voice_br_vlan`（8021q）→ `ct-voice`；`voice_br_dev`（bridge）→ `br-voice`（端口＝专用 LAN 口 + ct-voice）；无地址接口 `voice_bridge`（proto none） | 专用口在启用期间移出 br-lan | 纯二层，无 zone；专用口即隔离边界，不需要 nft 过滤器 |
> | `trunk` | `voice_up`/`voice_dn`（一对 8021q，分别在 pon0 与 trunk 口）→ `voice-up`/`voice-dn`；`voice_mux_dev` → `br-voice-mux`；无地址接口 `voice_mux` | 否，trunk 口留在 br-lan，VLAN 带标签离开 | 纯二层，无 zone |
>
> bridge/trunk 与 IPTV 页的两种拓扑完全同构（复用同一套「专用口 / 单线复用」模型）。
> **trunk 口允许与 IPTV 的 trunk 口是同一个物理端口**：不同 VLAN 各有独立的 8021q 子接口对与网桥，
> 在软件 VLAN 上天然共存，下挂设备一根网线同时拿到 IPTV 与语音的标签帧。
>
> **三页端口/VLAN 互斥矩阵**（前后端双校验，后端是手改配置的兜底）：
>
> - 专用桥接口（上网 bridge 端口、IPTV lan_port、语音 lan_port）两两互斥；
> - 专用桥接口不能同时是任一页的 trunk 口；语音/IPTV 的两个 trunk 口可以相同；
> - 语音 VLAN 不得与上网 VLAN、IPTV 业务 VLAN、光猫组播 VLAN，以及专用机顶盒口模式的 IGMP VLAN 重复；
>   反向 IPTV 应用时同样校验语音 VLAN；
> - 切模式/停用会把旧专用口按「从 `voice_br_dev` 回溯」的方式还回 br-lan，IPTV/上网脚本的
>   detach 保护名单均已加入 `voice*`/`luci_voice*`；
> - **三个脚本各有一份完整的互斥检查**，缺一个方向就等于允许一页把另一页的端口抢走：
>   `internet-apply` 的 `port_owned_elsewhere()`（IPTV 专用口/trunk 口 + 语音专用口/trunk 口）、
>   `iptv-apply` 的 `check_internet_port()` + `check_voice_port()`、
>   `voice-apply` 的 `check_port_conflict()`。UI 侧三个页面同样各自过滤加校验。
>
> ⚠️ **`config_load` 会替换整份内存配置**：`voice-apply` 里 `check_vlan_conflict()` /
> `check_port_conflict()` 都要 `config_load onu-*`，若它们跑在 `config_load network` 之后，
> 随后的 `detach_lan_port()` → `config_foreach detach_from_device device` 就会去遍历
> `onu-iptv` 而不是 `network`，**静默什么都不摘**（端口留在 br-lan 与 br-voice 打架）。
> 因此主流程里所有 `onu-*` 的读取都必须在 `config_load network` 之前完成。
>
> 受管段每次写入前全量清扫 `network.voice*` / `network.luci_voice*` 与 `firewall.luci_voice*`，
> 旧版本留下的 `voice_device` 会在下一次应用时一并清理。
>
> ⚠️ **H.248 的 `physical_term_prefix` 是运营商可填字段，默认仍为 `A0`**，与上面那个固定的
> 终端标识 `EN75XX/0` 不是一回事：前者是 H.248 基本配置里的**物理端点前缀**（运营商自定义，
> 页面 placeholder 与 shipped 值都是 `A0`），后者是本板唯一 FXS 口上报的终端标识（硬件固定）。

字段与取值来自真机（中国移动 ONT，`voice_config.cgi?v=prof|dmap|line`）实测抓取，
命名沿用 TR-104/CT 前缀（`X_CT_COM_*`、`X_ASB_COM_*` 之外的公开字段），
但 UCI 里统一改为小写下划线：例如 `X_CT_COM_ServerType` → `protocol`（`h248`/`sip`/`ims_sip`）。
SIP 段的字段在 H.248 机器上由 CGI 分支掉、抓不到页面，因此取自 `help.cgi?help=use_sip`，
取值范围与提示文案与设备一致；H.248 段与数图段都是页面实测值。

注意点：

- 设备原始值是数字/驼峰（`InBand`、`ASN.1`、`RemoteFirst`），除协议类型外尽量保留原始取值，
  便于将来直接喂给守护进程，不再做一次映射；
- 协议下拉用**对象写法**的 `depends()`：同一个对象里的多个 key 是「与」，多次调用 `depends()`
  才是「或」；带点的 key 会被 `transformDepList()` 解析成 `cbid.<key>`，所以 H.248 / SIP 段
  才能引用另一个 section 的协议字段——`forH248(o)`、`forSip(o, { heartbeat_enabled: '1' })`
  两个助手就是把「协议 + 嵌套条件」一次性写进一个对象。
  FXS 口的三个 SIP 账号字段现在与协议下拉**同处 `config` 段**，写法不变（`cbid.onu-voice.config.protocol`
  指的就是本段的控件），不需要特殊处理；
- LuCI 只会按依赖隐藏单个字段，空掉的 section 容器仍在，所以 `m.render()` 之后还要用
  `toggleProtocolSections()` 给整张卡片补 `.hidden`（取值走 `protocolOption.formvalue('config')`，
  变更走 `o.onchange`）；
- `dtmf_payload` 只在 `dtmf_method == RFC2833` 时显示，心跳周期/次数在心跳模式非「关闭」时显示，
  隐藏字段不参与校验；
- 拍叉时间上下限用自定义 `validate` 比较（最小值留空时报的是「必填」，不重复报错）；
- 增益是 `range(-14,6)`，LuCI 的 `range()` 支持负数；
- **后端目前只有 `voice-apply`，它只读 `onu-voice.network.*`**（交付模式 / VLAN / 接口 / zone）。
  加新开关前先确认有没有消费者：`voice-apply` 的注释已写明它从不碰线路与协议；
  bridge/trunk 是纯二层转发，不建 zone、不生成 nft（专用口隔离），route 才写 `voice` zone；
- `voice.js` 的端口下拉来自 `network.getDevices()`（与 IPTV 页同一个来源），
  专用口/trunk 口的互斥在前端 `validateVoicePort()` 先挡一遍，后端 `check_port_conflict()` 兜底；
  IP 四件套只在 `mode=route` 时显示，派生设备行按模式显示 ct-voice / br-voice / br-voice-mux；

- FXS 口**只有一路**，因此不再有 `TypedSection('line')`：端口数是硬件事实，页面上做成
  `DummyValue` 只读行（`/dev/en75xx-fxs0` / `PCM0` / `EN75XX/0` 三个常量在文件顶部），
  参数写进 `voice.config`；codec 用 `TableSection`，一张表就是这一路的编码列表；
- 页面只读性仍走 `m.readonly = !L.hasViewPermission()`，rpcd ACL 已授权 UCI `onu-voice` 的读写。

语音页面的数据源是 `/etc/config/onu-voice`，该文件随包安装。

### 上网业务页

`view/onu/internet.js` 是一张 `form.Map('onu-internet')` → 单个 `NamedSection('config')`，与 IPTV 页同一个套路（页面标题已经在 Map 上，单个 section 不必带标题；IPTV 页因为拆成两个板块才给 section 各自起名）。
字段按"上网方式 → 各方式自己的参数 → 派生结果"排成一列，用 `depends()` 切换，而不是分 tab：这里的模式开关本身就在隐藏另一半字段，
再叠一层 tab 只会把字段藏得更深。

UCI schema（`/etc/config/onu-internet`）：

| Option | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `0` | 关闭时不写任何 LAN/VLAN 改动，并把原 `wan`/`wan6` 放回原位 |
| `mode` | `bridge` | `bridge` 桥接 / `dhcp` DHCP 客户端 / `pppoe` 系统拨号 **（三种）** |
| `uplink` | `pon0` | 承载运营商 VLAN 的设备；页面不展示，UCI 与后端继续默认 `pon0` |
| `vlan` | 空（必填） | 上网业务 VLAN，例如 466 |
| `ports` | list | 桥接模式下加入上网网桥的 LAN 口（多选） |
| `handoff` | `dedicated` | 桥接交付方式：`dedicated` 将 LAN 口移出 `br-lan` 并无标签交付；`trunk` 保留物理 LAN 口在 `br-lan`，仅让其 VLAN 子接口加入上网网桥 |
| `trunk_vlan` | 空 | 仅 `handoff=trunk` 且上行 `transparent_mode=untag` 时必填的本地交付 VLAN；TAG 上行自动复用 `vlan` |
| `ipoe` | `0` | 桥接模式下额外放行原生 IPv4/IPv6（ARP/IP/IPv6） |
| `ip_version` | `ipv4` | `ipv4` IPv4 only / `ipv4_ipv6` 双栈。**`dhcp` 与 `pppoe` 都提供这两档**，取值相同、来源不同；旧配置的 `ipv6` 仍被接受但不再提供 |
| `username` / `password` | 空 | PPPoE 凭据（`pppoe` 必填用户名） |
| `mtu` | `1492` | PPPoE 接口 MTU |
| `offload` | `1` | **本页不再显示开关**（硬件卸载迁到独立页面）。`internet-apply` 仍然读这个 option，所以既有配置的行为不变 |

#### 三种拓扑

| 模式 | 拓扑 | IPv6 从哪来 |
| --- | --- | --- |
| `bridge` | 专用交付：`ct-wanup` + 选中 LAN 口 → `br-wanup`；管理共线：`ct-wanup` + 每个 `lanN.<vid>` → `br-wanup`，`lanN` 的无标签流量仍留给 `br-lan`（TAG 下 `ct-wanup=pon0.<vlan>`；**UNTAG 桥接例外见下方说明**） | 不涉及：网桥只转帧，地址由下游路由器拿 |
| `dhcp` | `pon0.<vlan>`（`ct-wanup`）→ `network.wan`（proto `dhcp`） | 双栈时**另写一个真实的 `wan6`**（**device 直接绑 `ct-wanup`** + `dhcpv6`，`reqprefix auto`）。不能写 `@wan`：别名要等 wan 协议层 up 后才解析得到设备，IPv4 租约 pending 期间（无光/DHCP 慢）wan6 会 `NO_DEVICE`，LuCI 报"网络设备不存在" |
| `pppoe` | `pon0.<vlan>`（`ct-wanup`）→ `network.wan`（proto `pppoe`） | **会话自己协商**，netifd 在 ppp 设备上起虚拟 `wan_6`；**不写 `network.wan6`** |

> **透明模式（`transparent_mode`）只决定 `ct-wanup` 的物理形态，不改变上面的拓扑骨架：** TAG（默认）`ct-wanup` 是 `<uplink>.<vlan>` 的 802.1q 子接口；UNTAG（除桥接外）`ct-wanup` 是承载裸 `<uplink>` 的网桥设备（不施加 VLAN 标签）。
>
> **⚠️ UNTAG 桥接模式的唯一例外（已实机核实）：Airoha/ImmortalWrt 内核禁止"桥中桥"——`ip link set <bridge> master <bridge>` 直接报 `RTNETLINK answers: Symbolic link loop`，无法把承载 `pon0` 的网桥 `ct-wanup` 再塞进 `br-wanup`。** 因此 UNTAG 桥接**不创建 `ct-wanup`**，直接把裸 `pon0` 作为成员端口内联进 `br-wanup`，nft 规则的 `iifname/oifname` 与桥接端口也都引用裸 `pon0`。这样拓扑可行；代价是 NPU 卸载锚点 `ct-wanup` 在 UNTAG 桥接下不存在，桥接卸载只能靠 `br-wanup → pon0` 的成员展开（见 NPU 卸载小节）。

> ⚠️ **`wan_6` 与 `wan6` 是两个不同的东西，别混。** `wan_6`（下划线）是 netifd 在 `option ipv6 'auto'`
> 时**为 PPPoE 接口自动生成**的虚拟接口——它没有 UCI section，随会话一起生灭，proto 由 netifd 决定。
> `wan6` 是我们（或用户）在 `/etc/config/network` 里写死的 DHCPv6 客户端接口。
> 所以 PPPoE 分支的正确做法是 `ipv6='auto'` + `delegate='1'`，**而不是**写一个 `network.wan6`：
> 后者会在同一条 PPPoE 会话上再挂一个 DHCPv6 客户端。

> ⚠️ **切到 PPPoE 时必须把现有的 `wan6` 停掉。** `write_network_config()` 在 `pppoe` 分支调
> `park_wan6()`：把仍存在的 `wan6` 置 `auto=0` + `disabled=1`，并把它原来的 `auto` 记进
> `luci_wanup_prev_auto`；离开 PPPoE 时 `unpark_wan6()` 原样还回去。
> **停泊而不是删除**——删掉的 `wan6` 恢复不出来，而 stock `wan6` 本来就是靠 rename 收起的，
> 这套动作与 `take_over_stock()` / `restore_stock()` 是同一种"可逆"思路。
> 因此**前端不需要**在保存时 `uci.remove('network','wan6')`：后端已经覆盖，前端再删一次只是重复。

> ⚠️ **两种模式都写在 `network.wan` 上，而不是新建一个 `luci_wanup` 接口。** fw4 的 zone 按接口名引用成员，
> 如果新建名字而把 stock `wan` 收起，zone 里的 `network 'wan'` 就悬空了，每次 reload 都会报 "Zone 'wan' has no device(s)"。
> 反过来每个确实消失的接口（比如从双栈切回 IPv4 时的 `wan6`）都由 `drop_dead_zone_references()` 从所有 zone 里摘掉，
> 之后需要时再 `ensure_in_zone()` 加回去。同一个函数也顺手摘掉旧版本留下的 `luci_wanup_uplink`：这个辅助接口
> 早已不再创建，但升上来的设备 zone 里可能还留着它，fw4 每次 reload 都只能忽略。

> ⚠️ **统一写在 `wan` 而不是另起一个接口名，不代表可以丢掉原来的配置。** stock `wan`/`wan6` 一律 **rename 到 `luci_wanup_stock_wan{,_wan6}`**，
> 并把 section type 改成私有的 `luci_wanup_stock`：`uci rename` 不动任何 option，因此原本的 proto/device/ipaddr 全都原样保留，
> 同时不会被 LuCI「接口」页或 netifd 当成可用的 `interface`；页面关闭时先改回 `interface`，再按 `luci_wanup_prev_auto` 还原。
> 删除-再重建做不到这一点——尤其 `wan6` 通常是 `@wan`，不收起来的话它会在系统拨号之后接着在上行张口要 DHCPv6。

#### 桥接模式的二层隔离

`handoff=shared` 是「无标签 PPPoE（保留 LuCI）」：要求 TAG 上联、关闭 IPoE，且 `br-lan` 未启用 VLAN 过滤。选中的物理 LAN 口留在 `br-lan`，仅加入运营商 802.1Q 子接口 `ct-wanup`，不把 `br-lan` 关联到 WAN zone。独立的 `bridge wanup_shared` 表只允许选中端口与上联交换 PPPoE（0x8863/0x8864），阻止 PON 与 ONU 本机交换流量及非 PPPoE 入桥。规则安装失败时不接入上联。此模式先用软件桥接，未启用桥接 NPU 卸载。

- `handoff=dedicated` 时，选中端口要独占 netifd 归属（`detach_ports()`，与 IPTV 的 `detach_lan_port()` 同一套 `device` / `interface` / `bridge-vlan` 遍历）：
  一端留在 `br-lan` 里，两个网桥会互相抢同一个端口；
- `handoff=trunk` 时不把物理口加入第二个桥：`lanN` 保留在 `br-lan`，只创建 `ct-wanup-dN=lanN.<vid>` 加入 `br-wanup`。下游路由器 WAN 必须发送/接收该 VLAN；PPPoE 路径为 `lanN.<vid> → ct-wanup-dN → br-wanup → ct-wanup=pon0.<vlan> → pon0`，无标签帧仍走 `lanN → br-lan` 到管理面。UNTAG 上联改用 `trunk_vlan` 在 LAN 侧做同样的分流。
- **释放专用口**：上网、IPTV 和语音共用 `onu-lan-ownership.sh`。摘口时记录端口以及
  `br-lan` 和 `bridge-vlan` 的原成员项；写完新业务拓扑后，仅归还没有其他业务、网桥或手工接口接管的受管端口。
  优先恢复原成员项（包括 VLAN 标签和 PVID）。无历史记录时，普通 `br-lan` 默认收回，启用 VLAN 过滤时不猜 VLAN。
  升级时从旧业务桥识别专用口；没有归属记录的独立手工接口不迁移，也不再为闲置端口创建 `proto=none` 接口。
- 专用交付的端口归入 **wan zone（`input='REJECT'`、`proto='none'` 无 DHCP）**，所以光猫不再给这些口提供地址与管理面；管理共线则只把 VLAN 子接口放进 `br-wanup`，物理 LAN 口仍属于 `br-lan`，可从同一根线上的无标签网络访问管理面；
- `br-wanup` 永远不合并进 `br-lan`，因此光猫自己的管理面（br-lan、dnsmasq、Web）不受影响；
- 所有桥接流量按 EtherType 在 **`bridge` 家族**里过滤（见下），只放行会话需要的帧去上行口，其余留在本地；
- 与 IPTV 机顶盒模式争同一端口时 **`fail`**：一个端口不能同属两个网桥，谁后被 netifd 应用谁胜出，属于会导致静默损坏的一类 bug。UI 侧同样先拦；
- 把全部 LAN 口都选走时只 warn 不 fail：`br-lan` 上的无线仍能提供管理面。

#### nftables：bridge 家族的 EtherType 过滤（`/etc/internet.nft`）

```
table bridge wanup
flush table bridge wanup
table bridge wanup {
	# 仅当内核支持 bridge 家族 flowtable 时才写这一段
	flowtable wanup_ft {
		hook ingress priority 0;
		devices = { "ct-wanup", "lan1" };
		counter;
		flags offload;
	}
	chain wanup_forward {
		# 仅当上面那段存在时才有意义
		ct zone set 1 counter comment "internet-bridge-ct-zone"
		iifname "lan1" oifname "ct-wanup" ether type { 0x8863, 0x8864 } counter accept
		iifname "ct-wanup" oifname "lan1" ether type { 0x8863, 0x8864 } counter accept
		... 每个端口一对，ipoe=1 时再多一对 { arp, ip, ip6 } ...
		iifname "ct-wanup" counter drop          # 上行口进来的非 PPPoE
		oifname "ct-wanup" counter drop          # 试图去上行口的非 PPPoE
		counter accept                           # LAN 口之间照常二层互通
	}
	chain forward {
		type filter hook forward priority filter - 1; policy accept;
		meta ibrname "br-wanup" jump wanup_forward
		meta ibrname "br-wanup" meta l4proto { tcp, udp } flow offload @wanup_ft
	}
}
```

- `0x8863`（PPPoE discovery）/ `0x8864`（PPPoE session）覆盖会话的全部帧：PPPoE 场景下互联网流量都在会话帧里，
  所以按 EtherType 过滤等价于"只放行上网流量"；
- **UNTAG 桥接要多匹配一层 VLAN**：`transparent_mode=untag` + `mode=bridge` 时 VLAN 由下游路由器自己打，
  它在 `lanX` 发出的 PPPoE/IPoE 帧外层 EtherType 是 `0x8100`（`0x88a8` 同理），
  上面那种 `ether type { 0x8863, 0x8864 }` 只匹配**外层**类型，带标签的 PADI 与下行应答都不会命中，
  随后被 `drop-non-pppoe-*` 吃掉——表现正是"下游拨号无应答"。因此只有 UNTAG 桥接才追加
  `ether type 0x8100 vlan type { 0x8863, 0x8864 }`（`ipoe=1` 时再加 `vlan type { arp, ip, ip6 }`）；
  TAG 模式**不能**加：那里标签属于 `ct-wanup`，再放行一层就等于打双标签；
- 判定顺序要在 `drop` 之前：nftables 链是首个匹配生效，追加到 `drop` 之后的全放行规则永远不可达，
  不能用"临时加一条 accept 后计数为 0"来证明上行没有回包；
- 规则由 `firewall.luci_wanup` 这个 `include` 挂载（`position ruleset-append`），与 IPTV 页完全同构；
- 落盘前先 `nft -c -f` 校验、通过再 `mv` 覆盖，跟 `iptv-apply` 一致，避免一条坏规则把整个 reload 拖死；
- **不要混用 ebtables**：固件是 fw4（nftables），旧表会各管一半。

硬件卸载那一半（`flowtable wanup_ft` + `forward` 链里的 `flow offload @wanup_ft`，以及只有在有 flowtable 时才有意义的
`ct zone set 1`）是**可选**的，脚本按运行时探测结果决定是否写进去：

- `bridge` 家族的 flowtable 只有厂商内核补丁才注册（stock 内核只注册 `inet` / `netdev`），所以
  `probe_bridge_flowtable()` 用 `nft -c` 在 `bridge` 家族里建一个一次性 flowtable 来探测，**不问内核配置、只看行为**；
- 探测失败（内核没打该补丁的固件，`nft -c` 对 `bridge` 家族的 flowtable 报 `ENOENT`）时只写过滤半张表：
  EtherType 过滤照旧，卸载回落软件路径，`logger -t internet` 记一条告警；
- **校验失败不再 `fail`**：`/etc/internet.nft` 是叠加在桥上的过滤，拓扑由 `write_network_config()` 决定，
  早版本的 `fail` 会在 `network.wan` 还没改写时就退出——页面上已经是「桥接」，`network` 里却还留着上一次
  PPPoE 的 `wan`/`pppoe-wan`，也没有 `br-wanup`。现在按 过滤+flowtable → 纯过滤 → 只写注释 三级降级，
  永不因为规则问题放弃拓扑切换；
- 离开桥接模式（PPPoE/DHCP/停用）时 `reload_runtime()` 会把内核里遗留的 `table bridge wanup` 删掉：
  `/etc/internet.nft` 只剩注释，注释不会拆表，旧表会一直挂着 `forward` base chain 和计数器。

#### NPU 卸载：什么能卸载，什么不能（已核实）

先摆结论：

| 场景 | 能否进 PPE | 原因 |
| --- | --- | --- |
| 系统拨号（PPPoE 本机终结，路由） | ✅ 可以 | 路由路径上有 conntrack → netfilter flowtable → `airoha_eth` → PPE |
| 桥接模式 + PPPoE（下游拨号） | ✅ 可以（**需内核配置 + conntrack zone + 一个 sysctl**） | 本仓库内核树已带 `generic/pending-6.18/675-0x` 桥卸载补丁系列（明确标注 "Adapted for Airoha AN7581 PPE offload"）：桥 conntrack 能解析内层 PPPoE（`675-07`），flowtable 在桥家族里生成 `FLOW_ACTION_PPPOE_PUSH`。前提是 `CONFIG_BRIDGE_NETFILTER` / `NF_CONNTRACK_BRIDGE` / `NF_FLOW_TABLE` / `NFT_FLOW_OFFLOAD` 全开、帧进非默认 conntrack zone，且 `bridge-nf-filter-pppoe-tagged=1` |
| 桥接模式 + IPoE（原生 IP） | ⚠️ 有条件 | 同上；IPoE 无需 conntrack zone（无内层封装），但仍需 `br_netfilter` |
| 组播 | ❌ | 见上一节，flowtable 不卸组播 |

依据（不是推测）：

- `airoha_eth` 的 `ndo_setup_tc`（`airoha_dev_tc_setup`）只接受 `TC_SETUP_CLSFLOWER`、`TC_SETUP_CLSMATCHALL`、`TC_SETUP_QDISC_*`、**`TC_SETUP_FT`**——
  `TC_SETUP_FT` 就是 flowtable 走的那一类，所以本平台唯一的卸载入口还是 netfilter flowtable，与上一节的结论一致；
- `airoha_ppe_setup_tc_block_cb()` 里三种 `addr_type`：`IPV4_ADDRS` → `IPv4 5T`、`IPV6_ADDRS` → `IPv6 5T`、
  **`addr_type == 0` + `ETH_ADDRS` → `PPE_PKT_TYPE_BRIDGE`（L2B）**。PPE 硬件本身支持纯二层表项；
- **桥接 PPPoE 的喂流路径已在本仓库内核树里**（`target/linux/generic/pending-6.18/675-01..675-07`）：
  `675-02` 提供 `nft_flow_offload_is_bridging()` + FDB 选路，`675-07` 在 `nf_conntrack_bridge.c` 里
  增加 `nf_ct_bridge_inner()`，把 `ETH_P_PPP_SES → PPP_IP/PPP_IPV6` 剥开建 conntrack。
  有了桥 conntrack，`nf_flow_table_ip.c` 的 `nf_flow_tuple_encap()` 才能填 `encap[].proto = ETH_P_PPP_SES`，
  进而 `nf_flow_table_offload.c:720-733` 才生成 **`FLOW_ACTION_PPPOE_PUSH`**（携带 Session-ID）；
- ⚠️ **`675-07` 明确声明 "Using a conntrack zone is a hard requirement"**：桥 conntrack 只在
  `nf_ct_zone_id() != NF_CT_DEFAULT_ZONE_ID` 时才解析内层 PPPoE/802.1q（`nf_conntrack_bridge.c:336`）。
  所以 `internet-apply` 生成的桥规则第一条就是 `ct zone set 1`；
- ⚠️ **`bridge-nf-filter-pppoe-tagged` 必须为 1**。内核默认是 0（`br_netfilter_sysctl_default()`），
  此时 `br_nf_pre_routing()` 对带 0x8100 tag 的 0x8863/0x8864 帧**直接放行、不进 netfilter**：
  这类帧既不会命中 `internet-apply` 的 EtherType 白名单，也不会进桥 flowtable，
  表现是「桥接能通、但完全没卸载」，实测掉到 ~750 Mbps；置 1 后同一条线路 2547 Mbps
  （外部复现：`pzzfl/BrightSpeed-XG2010G`，Issue #99）。
  `internet-apply` 的 `write_bridge_nf_sysctl()` 在桥接模式下置 1 并写
  `/etc/sysctl.d/90-onu-bridge-nf.conf`（重启后桥先于用户态起来，drop-in 兜住这个窗口），
  离开桥接模式或关闭本页时恢复原值；内核未编 `br_netfilter` 时只告警、不阻断拓扑变更；
- 5.13 起 flowtable 会自己解析 VLAN/PPPoE 之下**真实设备**，因此桥上要把真实设备（`lan1`、`pon0`/`ct-wanup`）放进 flowtable；
- PPE 计数可由 `airoha_ppe_debugfs` 读出：`/sys/kernel/debug/ppe/entries`（全部表项）、`/sys/kernel/debug/ppe/bind`（仅已绑定）。

> ⚠️ **驱动侧的硬限制仍在**（`airoha_ppe.c` `FLOW_ACTION_PPPOE_PUSH` 分支）：
> `if (data.pppoe.num == 1 || data.vlan.num == 2) return -EOPNOTSUPP;`
> —— 单个 FOE 最多 **1 层 PPPoE + 1 层 VLAN**。双层 VLAN + PPPoE 的拨号方式会被判不支持下发，
> 必然回落软件转发。这是设计限制，不要当成 bug 去修。

> ⚠️ **内核配置是这条路的真正开关。** `generic/config-6.18` 里
> `BRIDGE_NETFILTER` / `NF_FLOW_TABLE` / `NFT_FLOW_OFFLOAD` / `NF_CONNTRACK_BRIDGE` 默认**全 off**。
> 本仓库已在 `target/linux/airoha/{an7581,an7583,en7523}/config-6.18` 里打开它们。
> 若换 target，必须自行确认；否则 `internet-apply` 的 `bridge` 家族 flowtable 探测失败，
> 桥接模式退化为「只过滤不卸载」（EtherType 过滤仍然生效，日志里有一条告警），**不会**再因为
> 规则集被内核拒绝而放弃整次 apply。实测过一类常见情况：设备跑的第三方 ImmortalWrt 只带
> `nf_flow_table_inet.ko`，`bridge` 家族没有 flowtable 类型，`nft -c` 直接返回 `ENOENT`。
>
> ⚠️ **MTU 也要跟着改**：PPE egress MTU / WAN MTU 寄存器按「不含 FCS 的 L2 帧长」比较，
> PPPoE 会话帧比裸 IP 多 `PPPOE_SES_HLEN`(8) 字节。补丁 `920-16` 只加了 `VLAN_ETH_HLEN`，
> 本仓库新增 `920-17` 在 uplink GDM（`AIROHA_PRIV_F_PON`）上再 `+ PPPOE_SES_HLEN`；
> 不加的话 VLAN+PPPoE 满帧（1518）会超出寄存器判据（1510）而被硬件丢弃——表现为「大包不通、小包通」。

> ⚠️ **原版 fw4 只按 zone 成员推导 flowtable 设备，而且只认 `zone.network`，不认 `zone.device`。**
> 这条来自 fw4 源码本身：`related_physdevs` 只用 option `network`（`fw4.uc`），`list device` 只进 `match_devices`；
> `resolve_offload_devices()` 再对每个设备走 `resolve_lower_devices()`，后者只对 `devtype` 为 `vlan` / `bridge` 的递归展开成员。
> 而 PPPoE 拨号起来后 wan 的 `l3_device` 是 `pppoe-wan`（devtype `ppp`，不递归），物理设备 pon0 因此永远进不了 flowtable。
>
> 本包统一采用 **zone `list device` 锚定**：PPPoE 模式（且开启卸载）向 wan zone 写 `list device`，指向当前服务设备
> （TAG 模式为 `ct-wanup`，即 pon0.vlan；UNTAG 模式——仅非桥接——同样为 `ct-wanup`，只是它变成承载 `pon0` 的网桥设备）。该锚定是** zone 的 device 引用，而非 UCI 接口**，
> 因此既不产生任何多余的 `network` 接口段，也永远不会出现在 LuCI「接口」页（这是早期 `luci_wanup_uplink` 辅助接口
> 的痛点的彻底解决）。
>
> - **补丁版 fw4（首选）**：固件树对 firewall4 打补丁（新增 `zone_offload_devices()`，让 hw/sw 两处 offload
>   设备解析循环同时遍历 `zone.device`）。脚本写 `list device 'ct-wanup'`，TAG 与 UNTAG（非桥接）都是它（UNTAG 非桥接下 `ct-wanup` 是承载 pon0 的网桥，hw/sw offload 均能沿网桥递归展开到 pon0），
>   fw4 沿 vlan / 物理口递归展开到 pon0，卸载生效。
> - **原版 fw4（自动回退）**：补丁缺失时 `list device` 条目仍写入但 fw4 不会据此卸载，属 fw4 能力限制；接口页同样干净。
>
> DHCP 模式两种情况都不需要辅助手段：wan 直接跑在服务设备上，经下层递归即可展开到 pon0。
> 桥接模式同样不写 `list device` 锚定（`ZONE_DEVICE_UPLINK` 仅 PPPoE 置位）：服务设备是 `br-wanup` 的成员，顺着网桥就已经展开到 pon0。TAG 桥接下该成员是 `ct-wanup`（pon0.vlan），UNTAG 桥接下该成员是裸 `pon0` 本身（因 UNTAG 桥接不建 `ct-wanup`），两种情形都能沿网桥递归展开到 pon0。
> 写入的 `list device` 由脚本托管，停用页面 / 切换模式时由 `purge_managed_zone_devices()` 自动清除
> （同时清扫 `ct-wanup` 与 `pon0`，覆盖 TAG<->UNTAG 切换残留）。

#### 验收方式（到设备上可执行）

```sh
# 1. 卸载开关（defaults 是匿名段，必须用 @defaults[0]，注意引号）
uci get 'firewall.@defaults[0].flow_offloading'    # 应为 1
uci get 'firewall.@defaults[0].flow_offloading_hw' # 应为 1

# 2. flowtable 里必须是真实设备，不能只出现 pppoe-wan / ct-wanup
nft list flowtable inet fw4 ft                     # devices = { lan1, lan2, pon0 ... }

# 3. 真的下到了硬件（[HW_OFFLOAD]，软件快路径只有 [OFFLOAD]）
conntrack -L | grep -c HW_OFFLOAD

# 4. PPE 里的表项
mount -t debugfs none /sys/kernel/debug 2>/dev/null
cat /sys/kernel/debug/ppe/entries                  # BND IPv4 5T orig=... new=... packets=...
cat /sys/kernel/debug/ppe/bind                     # 只看已绑定

# 5. 桥接模式的 EtherType 过滤有没有走在命中
nft list chain bridge wanup forward
nft list chain bridge wanup wanup_forward          # 看 counter

# 6. 二层拓扑
bridge -d link show | grep br-wanup
bridge fdb show br br-wanup
```

`ppe/entries` 的一行形如：`<index> <BND|UNB|FIN|INV> <IPv4 5T|IPv4 3T|L2B|IPv6 5T|...> orig=.. new=.. eth=.. etype=.. vlan=.. packets=.. bytes=..`；
`packets/bytes` 在涨就说明这条流确实在 NPU 里转发。

### IPTV 页

表单为 `form.Map('onu-iptv')` 下的两个 `NamedSection('config')`，没有 tab。PKG_RELEASE 65 移除 IPTV 状态与连接详情板块；启用/停用勾选框位于业务设置顶部，页面不再轮询状态。

| 卡片 | 内容 |
| --- | --- |
| 业务设置 | 启用/停用、PON 上联（只读）、接入方案、接入方式、端口和 VLAN |
| 组播设置 | IGMP 侦听、组播查询器；代理、MLD 和组播泛洪收进高级选项 |

> **PKG_RELEASE 52 起的页面补充。** 「快速设置」只切换透传方式与组播查询器，不写入任何 VLAN 号；
> VLAN 仍按运营商要求手填。`mcast_flood` 默认关闭，只在单线复用且配置了独立光猫组播 VLAN 时出现，
> 打开后 `iptv-trunk-multicast` 把下联口设为 `mcast_flood on mcast_router 1`，用于直播约四分钟后
> 中断的线路。命令行状态脚本的检查项 id 固定为 `config` / `mux-up1` / `br-mux-1` / `mux-dn1` / `filter` /
> `mux-mc1` / `relay-zone` / `fdb`；专用口模式下同一组 id 描述 `br-iptv` 与该模式的下联口。
> 三个 VLAN 字段与语音 VLAN 的冲突在页面保存前就会拦下（后端 `check_voice_vlan()` 仍是最后一道）。

> **2026-11-24 XG2010G 实机复验。** `rc.common` 的实际入口是 `restart()`，没有
> `restart_service()` 钩子；已验证删除 nft 表与 `mux-mc1` 后 restart 能恢复交接。
> 健康脚本读取 `brport/multicast_flood`，下联 RX 表示机顶盒发来的流量，TX 表示下联发送量；
> 无载波显示待检查，端口必须属于目标网桥，无独立组播 VLAN 的 trunk 不要求分流过滤表。
> 页面在 `renderContents()` 后重建附加控件，保存与重置保留启用状态和高级选项；隐藏字段使用 `retain`
> 保留原配置。实机未接光纤，未覆盖运营商 A/B 认证、真实节目流及长时间播放。
>
> 健康脚本保留稳定的 `code`、`args` 和原始 `detail`，供命令行诊断使用。
> `node tests/iptv-i18n.js` 检查页面译文覆盖；`tests/iptv-status.sh`
> 在空网络命名空间中检查状态码、参数和 JSON 转义。

> **PKG_RELEASE 29 起拆成两张卡片。** 26 起是一个平铺卡片、中间夹一行 `IPv4 / IPv6 multicast`
> （`form.DummyValue`，`cfgvalue` 返回空串，只看标签）作分隔。那行只是标签列的一行文字，读起来
> 仍像「更多 VLAN 字段」；现在它升级为**第二张卡片的标题**（原文沿用），组播开关成为独立板块：
> 第一张回答「业务 VLAN 从哪个口出去」，第二张回答「哪些组被转发、在哪个 VLAN 上」。
> （tab 从 26 起就没有了：最早是 bridge / IPv4 / IPv6 / 组播转单播四个 tab，中继页先被删、
> 其余三个随后拆平——拆成两张卡片仍然不引入 tab：卡片是并列可读的，tab 一次只显示一个。）
>
> 两张卡片编辑的是**同一个 UCI section**（`onu-iptv.config`），所以 `form.js` 会给两张卡片的
> `.cbi-section-node` 打上同一个 id（`cbi-onu-iptv-config`）。`render()` 之后把第二张的 id 摘掉，
> 保持 HTML 合法：没有任何代码按这个 id 查节点（`option.getUIElement()` 用的是
> `cbi-<config>-<section>-<option>` 这一级），留下重复 id 只是脏标记。

> **组播转单播（rtp2httpd）已无页面入口，也不由本页托管。** 中继的实例开关、HTTP 监听、
> 频道列表与 `upstream_interface` 全部归 luci-app-naoki66-iptvserver 的「服务 → IPTV 转发」页面。
> 本页对中继的唯一职责是防火墙：`iptv_relay` zone 让本地 join 的组播能进本机协议栈；
> `iptv-apply` 既不读写 `/etc/config/rtp2httpd`，也不启停 `rtp2httpd`。

> **组播 VLAN 仍紧跟业务 VLAN。** 它与业务 VLAN 是一对：留空就表示"组播也走业务
> VLAN"（校验器还会拒绝两者填成同一个值），所以两者之间不插任何别的东西，
> 上游 `luci-app-iptv` 也是把 `multicast_vlan` / `igmp_vlan` 平铺在 `service_vlan` 后面的。

> **卡片标题不复述页面名。** `form.Map` 的标题已经是「IPTV」，两张卡片各自写自己的内容
> （「交接与 VLAN」「IPv4 / IPv6 组播」），页面上不再出现第三个「IPTV」。
> LuCI 只在 `title != null && != ''` 时才输出 `<h3>`（`form.js` renderContents），
> 所以不给 section 传标题也是安全的、不会留下空的标题块；原本挂在 section 上的说明要合并进
> Map 的说明，不要删掉内容。
注意一旦定义了 tab，就必须用 `taboption()`，`option()` 添加的字段不会被渲染。

`depends()` 的语义是这里最容易踩的坑：**一次传对象 = 与**（`o.depends({ enabled: '1', mode: 'trunk' })`），
**多次调用 = 或**。所以「启用且机顶盒模式」必须写成对象形式，写成两次 `depends()` 会变成「启用或机顶盒模式」。
页面加载共享的 `onu.css`，卡片/说明/表单行全部沿用主题，不新增样式。

#### 两种透传方式

| 方式 | 拓扑 | 说明 |
| --- | --- | --- |
| `bridge` 机顶盒独占一个端口（BR-IPTV） | `pon0.<vid>` + 选定 LAN 口 → `br-iptv` | 端口被移出 `br-lan`；可用 snooping / querier / proxy |
| `trunk` 单线复用（MUX-IPTV） | 两侧业务 VLAN 子接口共用 `br-mux-1`；可另接一个 PON 组播入口 | 端口留在 `br-lan`；交换机侧只交接 IPTV 业务 VLAN |

**以 10.10.30.1 为例：`service_vlan=297` 是 IPTV 业务 VLAN，`multicast_vlan=4035` 是光猫组播 VLAN。**
两个值按运营商、地区及实际接入线路填写，都不是默认值。IPTV 是业务名称；这两个 VLAN 分别承载该业务的不同流量。

- 机顶盒的 IGMP Join/Leave、认证、点播和快速切台单播按业务路径双向交接：
  `机顶盒 ↔ 交换机 ↔ lan1.297 (mux-dn1) ↔ br-mux-1 ↔ pon0.297 (mux-up1)`。
- 下行直播组播：`pon0.4035 (mux-mc1) → br-mux-1 → lan1.297 (mux-dn1) → 交换机 → 机顶盒`。
  独立组播口只接受目的地址在 224.0.0.0/4 的原生 IPv4 UDP，不转发到 PON 业务口，也不允许从组播口发包。
- 交换机上联将业务 VLAN 设为 Tagged；机顶盒口将同一 VLAN 设为 Untagged，并设为 PVID。
  交换机不配置光猫组播 VLAN，也不需要 MVR。没有独立组播 VLAN 的线路把该项留空；
  例如直播封装在 IPTV PPPoE 会话内时，业务 VLAN 继续透传 PPPoE。

受管 UCI 段固定为 `mux_up1`、`mux_dn1`、`mux_br1`、`mux_iptv_1`。
配置独立组播 VLAN 时强制启用网桥组播侦听，关闭下联口的未知组播泛洪和组播路由器标记。
`iptv-trunk-multicast` 在业务网桥及 nft 方向规则就绪后挂接 `mux-mc1`；接口下线或重配时摘除，
挂接失败时回滚。netifd 不负责这个入口，因为它不提供所需的端口组播泛洪选项。
`igmp_vlan` 只用于专用机顶盒口模式；单线复用不读取旧 `trunk_vlans`、`unicast_vlan`，
应用时清理旧 `mux_*` 受管段。

从 30.1 的临时方案升级时，先备份并停用本机专用 hotplug 和 nft 规则，摘除旧 `iptv-mc4035`，
再应用新配置，避免同一个 PON VLAN 被两个子接口争用。包不会清理用户自建的规则。
真机验收：在 PON 确认 IGMP 上行为业务 VID、直播 UDP 下行为组播 VID；在交换机上联确认 IPTV
只有业务 VID；连续切换 HD/4K，检查首播、单播到组播的衔接，并在重启和重载后复测。

Trunk 端口不需要移出 `br-lan`：内核 `vlan_do_receive()` 会先把带匹配 VID 的帧交给子接口的 rx handler，
不会再落到 `br-lan` 的 rx handler 上，所以一根网线上的 untagged 上网流量和 tagged IPTV 流量互不干扰。
前提是 **`br-lan` 不能开 `vlan_filtering`**，否则帧在 `br-lan` 这一层就被按 VLAN 过滤掉了。

代理与单线复用互斥：proxy 必须终结 VLAN（自己发成员报告、自己收组播流），而 trunk 是二层透明透传。
`resolve_proxy()` 在 `MODE=trunk` 时直接返回并打日志说明原因，UI 上对应开关也已经用 `depends` 隐藏。

#### 默认路由与网关跃点

IPTV 与语音共用运营商接入网，但**默认路由只属于上网 WAN**。两个 apply 脚本在写接口时一并写入：

| 脚本 | 位置 | 写入 |
| --- | --- | --- |
| `iptv-apply` | `configure_interface_address()`（`br_iptv` / `br_iptv_mc` / `br_iptv_igmp` / `mux_iptv_1`） | `defaultroute='0'`、`metric=2000`（`IPTV_METRIC`） |
| `voice-apply` | `write_route_network()`（`voice`） | `defaultroute='0'`、`metric=2100`（`VOICE_METRIC`） |

- `defaultroute='0'`：接口即使拿到或手填了网关，也不作为默认网关发布；
- `metric` 2000 / 2100：仍然进路由表的条目排在上网 WAN（跃点 0）之后，阶梯值让 IPTV 优先于语音。

> ⚠️ `static` 协议的默认路由由 netifd 的 `gateway` 直接生成，`defaultroute` 不一定被它读取。
> 语音页的「网关」只用于访问语音网络，真正挡住它抢默认路由的是 2100 的跃点。

#### Option 与 OpenWrt 能力的对应关系（四个开关不是都能独立实现）

| 开关 | 落地方式 | 说明 |
| --- | --- | --- |
| IGMP snooping | bridge `igmp_snooping` | netifd 直接支持 |
| IGMP proxy | `omcproxy` 的 `config proxy` 段 | 需要独立组播或 IGMP 上行 VLAN、机顶盒模式，且 omcproxy 已安装 |
| MLD snooping | 同上，**同一个内核开关** | 内核 `multicast_snooping` 同时管 IGMP 和 MLD，netifd 没有 `mld_snooping` 选项 → 取两者的或 |
| MLD proxy | 同上，**同一个代理实例** | omcproxy 一次同时代理 IGMPv3 与 MLDv2，无法只代理其中一种 |
| 组播查询器 | bridge `multicast_querier` | 不配查询器时 snooping 的组成员会超时断流 |

「上游连接」对应光猫界面里的 WAN 连接选择；本设备只有一条 PON 上联，因此用 VLAN 号表达，
即 `igmp_vlan`，留空时按组播 VLAN → 业务 VLAN 的顺序回落。

代理模式会改变网桥结构：`iptv-apply` 把组播/IGMP 子接口**移出** `br-iptv`，改为独立 interface
（`br_iptv_mc` / `br_iptv_igmp`）作为 omcproxy 的 uplink，`br_iptv`（br-iptv）作为 downlink，
并新建一个全放行的 firewall zone（`iptv_zone`，zone 名 `iptv`）承载内核组播路由的 forward 流量。
单 VLAN（既无独立组播 VLAN 也无独立 IGMP 上行 VLAN）时无处可终止，脚本打日志并退回透明桥接。

#### 组播 VLAN 端口不学 MAC

组播流的源 MAC 与运营商网关 MAC 相同，而桥 FDB 不区分 VLAN，只有一份。放行学习时，
后学到的组播口会覆盖单播口：机顶盒发往网关的单播包被转到组播 VLAN，再被
`block-service-to-multicast` 丢掉，表现为认证/EPG 走不通、机顶盒卡在加载进度。

所以 `iptv-apply` 在「非 proxy + 配了组播 VLAN」时给该端口写 `learning='0'`。
它写在该端口自己的 `config device` 段上，netifd 建立桥端口时落到 `brport/learning`
（`system-linux.c` 的 `system_bridge_add_port()`），因此重载网络或改配置后依然生效——
一次性 `bridge link set` 会被下一次 netifd 重配冲掉。
IGMP 与组播同一个 VLAN 时也**不必**保留学习：组成员流量按组播 MAC 转发、走泛洪，不查 FDB。
proxy 模式不适用，因为组播 VLAN 已被移出桥。

#### 已知内核局限：VLAN 子接口当桥端口时 snooping 不转发

外部复现（Issue #99，XG2010G + 四川电信 10G-EPON，`pzzfl/BrightSpeed-XG2010G`）表明：
`ct-iptv-mc` 这类 VLAN 子接口作为桥端口时，内核 IGMP snooping 登记不进电视频道组，
手工 `bridge mdb add` 之后转发仍为 0，`multicast_querier=1` 也无效。此时
`igmp_snooping=1` 实际等价于泛洪（端口 `mcast_flood` 默认 1），全部频道约 90 Mbps
都推给机顶盒，4K 频道会马赛克。

需要真正收敛时用 proxy 模式（`omcproxy` 终结组播 VLAN），不要在桥上另叠 userspace
tcpdump 监听：它依赖常驻抓包与硬编码端口名，而且 bridge family 里 `accept` 会终止同一
hook 的后续基链——与本页 `iptv_forward` 白名单并存时两边互相短路。

#### 组播转单播（rtp2httpd）

`iptv-apply` **不写** `/etc/config/rtp2httpd`，也**不启停** `rtp2httpd`：中继实例的开关、监听地址
（`list listen`）、`upstream_interface`、频道列表、FCC（快速切台）、工作线程全部归
luci-app-naoki66-iptvserver 的「服务 → IPTV 转发」页面。

早期版本曾由 `write_unicast_config()` 托管 `enabled` 与 `upstream_interface`（输入来自
`/etc/config/onu-iptv` 的 `unicast*`），结果与应用页的「启用实例」互相覆盖：`unicast=0` 时任何一次
`reload_config`（保存 rtp2httpd 设置、网络重载都算）都会把实例置 0 并停掉正在跑的中继
（2026-11 在 XG-040G 真机复现）。该函数与 `restart_daemon "$UNICAST_INIT"` 调用已整体删除，
`/etc/init.d/iptv` 的 `service_triggers()` 也撤掉了 `rtp2httpd` 触发器。

本页对中继只剩防火墙职责：`write_unicast_firewall_zone()` 恒写 `iptv_relay` zone（理由见下）。
udpxy 与 msd_lite 是可替换的其它中继程序，各有自己的页面、**从来不由此处配置**。

`upstream_interface` 必须是**能加入组播组的三层接口**；未启用组播代理时使用网桥本身（`br-iptv` 或 `br-mux-1`），
**绝不能是网桥的成员端口**：作为 bridge slave 的端口收上来的帧不会交给本机协议栈，绑上去收不到组播。
所以中继要生效，网桥必须带 IP（`unicast_addr`），否则没有可用于 join 的源地址。

单线复用的中继始终监听 `br-mux-1`。专用口模式启用组播代理时监听代理上联 `ct-iptv-igmp` 或 `ct-iptv-mc`，其余情况监听 `br-iptv`。

中继有**自己的 firewall zone**（`iptv_relay`，只含 `UNICAST_IFACE`）：firewall4 会丢弃没有 zone 的
接口上的入站流量，不给它 zone 的话 ONU 根本收不到自己 join 的组播。这个 zone 与代理的 `iptv` zone 分开，
因为两者语义不同——代理需要 `forward ACCEPT` 让内核做组播路由，中继只是在本机收流，所以 `forward REJECT`。

> ⚠️ **该 zone 无条件创建，不做任何判断**（2026-11 在 XG-040G 真机部署 rtp2httpd 时确诊）：
> 组播消费端完全可能不由本页托管——例如 naoki66-iptvserver 协调器管理的 rtp2httpd 直接 join 在
> `br-mux-1` 上，而本页的 relay 选项是关的。此时故障形态非常隐蔽：`mux-mc1` 抓包能看到组播在 VLAN
> 4035 里正常流动、内核 MDB 与 `ip maddr` 都显示成员关系正常、tcpdump 在 `br-mux-1` 上也能看到包，
> **但 socket 一个字节都收不到**——fw4 的 input 基础链 `policy drop`，而 `mux_iptv_1` 不属于任何
> zone，本地递交在 netfilter 阶段被丢弃。因此 `write_unicast_firewall_zone()` 恒写 `iptv_relay` zone：
> relay 选项开启时指向其上联，关闭时按模式回落到 `mux_iptv_1`（trunk）或 `br_iptv`（bridge）。
> 对照检查：`uci get firewall.iptv_relay_zone.network`。

HTTP 监听端口不需要额外放行：rtp2httpd 监听 `0.0.0.0`，LAN 侧客户端走 `br-lan` 地址访问，
落在 lan zone 的 input ACCEPT 上。

#### 网桥侦听与 PPE 组播

从 PKG_RELEASE 46 起，IPTV 页面只配置网桥侦听和代理。旧 `xpon_*` 配置不再由
`iptv-apply` 读取或写入 PON 驱动；驱动诊断仍可用 `ponctl igmp`。独立光猫组播 VLAN
的单线复用依赖网桥的组成员表（MDB），应用脚本会强制开启网桥侦听。

AN7581 的 PPE 兼容接口可维护已绑定的组播二层表项，参考厂商 `hw_nat` 的端口掩码、
更新和退组行为实现。它独立于上网使用的 netfilter flowtable。当前维护路径要求原生
L2B 表项的入口和出口 VLAN 与报告所用 VLAN 一致；不会为新频道创建表项，也不会把独立
光猫组播 VLAN 改写成业务 VLAN。跨 VLAN IPTV 继续由上述软件网桥转发，PPE 需单独上板验收。

`/etc/init.d/iptv` 的 `service_triggers()` 只挂本页自己的 `onu-iptv`：中继的启停与上游接口已不归本页，
改动 rtp2httpd 不应触发网桥/子接口重算（否则保存中继设置会连带重启 IPTV 拓扑）。

设备名长度受 netifd 与内核限制（≤15 字符）：序号命名后最长情形（4094 个透传 VLAN）
`br-mux-4094` 10、`mux-up4094` 9，实际透传数量远小于此，均在限制内。

## 8. 本次改动文件

| 文件 | 改动 |
| --- | --- |
| `htdocs/.../view/onu/onu.css` | 新增：指标网格、指标瓦片、读数/单位、键值列表（含 `--split` / `--numeric`）、常显分组、折叠分组与条目数徽标、状态圆点、分组标题 |
| `htdocs/.../view/onu/status.js` | 重构为卡片 + 指标网格 + 状态点；线路详情改为常显键值列表，计数改为分组键值列表并折叠，保留轮询与展开态 |
| `htdocs/.../view/onu/hardware.js` | 底部由一张「校准数据」卡拆成两块：**「板载身份」**（身份字段按存储目标分组、逐个就地改写）+ **最下面「PON board data」**（移植自上游 `config.js`：目标存储 + 「下载备份」/「上传并写入」，目标多于一个时才出下拉）；两块**永远渲染**、缺数据时写原因；`loadIdentity()` 的每个 field read 各自 `.catch()`，单个字段读失败不再让整块消失；两个合成 section 用不同实例名（`board` / `image`）且 `anonymous = true`；ONU 身份仍按 EPON/GPON 分流 |
| `htdocs/.../view/onu/config.js` | 移除两个 ONU 身份标签页与「PON board data」上传卡片，只保留线路模式与认证/兼容性 |
| `htdocs/.../view/onu/iptv.js` | 由 `luci-app-iptv/view/iptv/config.js` 迁入并改为 PON 子页；四个 tab（bridge / IPv4 / IPv6 / 组播转单播），组播 VLAN 与 IGMP 上行 VLAN 归入 bridge tab 紧跟业务 VLAN；section 去掉重复的「IPTV」标题与说明（并入 Map 说明）；新增透传方式、Trunk 端口、要透传的 VLAN、组播转单播四个字段；新增「中继 VLAN」（仅单线复用，校验须在透传列表内）与 `trunkVlanList()`，`unicastUpstream()` 与之对齐；「中继程序设置」一行给出 rtp2httpd / udpxy / msd_lite 三个跳转。**后已改**：派生网桥按透传列表序号显示为 `br-mux-<n>`（不含 VLAN 号，`unicastUpstream()` 内 indexOf+1 映射），新增 `relayFallbackVlan()` 镜像后端四级回落，中继 VLAN 占位符改为显示实际回落 VLAN |**后已改**：本页也读 `onu-internet`/`onu-voice`（原来只 `uci.load('pon')`，连自己的 `onu-iptv` 都没加载）；`lan_port` / `trunk_port` 的候选项过滤掉上网网桥与语音已占用的端口，并各自挂 `validateIptvLanPort` / `validateIptvTrunkPort`（前者连语音 trunk 口也拒绝，后者允许与语音 trunk 口共享） |**后已改**：删除「组播转单播」tab 及其全部字段与 `trunkVlanList()` / `relayFallbackVlan()` / `unicastUpstream()` / `relayButtons()`，中继改由 rtp2httpd 自己的页面配置（`iptv-apply` 仍读既有 `unicast*` 配置）；随后删除全部 tab，bridge 行之后用一行 `form.DummyValue` 分隔行 `IPv4 / IPv6 multicast` 接 IGMP/MLD 开关，全页平铺无 tab |
| `htdocs/.../view/onu/internet.js` | 新增：上网业务页（order 35，插在认证配置与 IPTV 之间）。单张 `form.Map('onu-internet')` + `NamedSection('config')`，**不分 tab**，用 `depends()` 切换；字段：启用、上网方式（**桥接 / DHCP / 系统拨号三种**）、上联设备、VLAN、LAN 口（`MultiValue`，校验至少选 1 且与 IPTV 机顶盒口互斥）、IPoE、IP 版本（**IPv4 only / 双栈，DHCP 与 PPPoE 都显示**）、PPPoE 用户名 / 密码、MTU、`derivedDevices()` 只读派生设备行。**硬件卸载开关已移出本页** |**后已改**：UNTAG 时整行隐藏「上网 VLAN」（`depends({enabled:'1',transparent_mode:'tag'})`）而非置灰；LAN 口候选项过滤掉 IPTV/语音已占用的端口，`validatePorts()` 由「只查 IPTV 机顶盒口」扩为查 IPTV 专用口/trunk 口与语音专用口/trunk 口；全部端口被占时给出单独文案。**后已改**：透明模式说明改为「UNTAG 自身不打标签、桥接时下游路由器可自行打运营商 VLAN，带标签帧会透传」，与后端的 `vlan type` 放行一致 |
| `htdocs/.../view/onu/voice.js` | 新增：语音配置页（语音网络 / 语音配置 / H.248 / SIP / 数图配置 / 线路设置 / 编码设置，字段取自真机「宽带电话设置」与 `help.cgi?help=use_sip`）。**后已改**：删掉「线路设置」卡片改为单 FXS 口（三行只读标识 + 端口参数并入 `onu-voice.config`）；删掉无消费者的 `onu-voice.config.enabled`，全页只留 `onu-voice.network.enabled` 一个开关（文案「启用语音业务」）。**语音 VLAN 交付三模式**：新增 `mode`（route/bridge/trunk）、`lan_port`、`trunk_port` 控件与跨页端口/VLAN 校验，IP 四件套改为仅 route 显示，派生设备行随模式显示 ct-voice/br-voice/br-voice-mux |**后已改**：`lan_port` / `trunk_port` 的候选项同样过滤掉被占用端口（保留本页已存值以免静默丢配置），语义与 `validateVoicePort()` 一致——语音 trunk 可与 IPTV trunk 共享，专用口不行 |
| `root/etc/config/onu-voice` | 新增：`voice` / `h248` / `sip` / `digitmap` 四个配置段与四个 `codec` 段。**后已改为单 FXS 口**：删掉两个 `line` 段，端口参数（`auth_username` / `auth_password` / `phone_number` / `transmit_gain` / `receive_gain` / `echo_cancellation`）并入 `onu-voice.config`，`codec` 段去掉 `line` 字段。**network 段新增** `mode`（route/bridge/trunk，缺省 route）/ `lan_port` / `trunk_port` |
| `root/etc/config/onu-internet` | 新增：上网业务页的唯一数据源；`enabled` / `mode` / `uplink` / `vlan` / `ports` / `ipoe` / `ip_version` / `username` / `password` / `mtu` / `offload` |
| `root/usr/libexec/voice-apply` | 新增：把语音网络 UCI 翻译成受管的 `luci_voice_vlan` / `ct-voice` / `voice` 拓扑和 `voice` 防火墙 zone；兼容清理旧版 `network.voice_device` 及实验性 `network.luci_voice`，并对 PON 下层使用 `force_link=1`。**后已改**：按 `mode` 分三种拓扑——route 保持原行为；bridge 写 `voice_br_vlan`/`voice_br_dev`(br-voice)/`voice_bridge` 并把专用口移出 br-lan（停用/切换时从旧 `voice_br_dev` 回溯还口）；trunk 写 `voice_up`/`voice_dn`/`voice_mux_dev`(br-voice-mux)/`voice_mux`，trunk 口留在 br-lan。新增 `check_vlan_conflict()`（含 IPTV `trunk_vlans`）与 `check_port_conflict()`（上网桥接口/IPTV 专用口与 trunk 口互斥矩阵）；zone 仅 route 模式写。**后已改**：主流程把 `check_vlan_conflict()` / `check_port_conflict()` 移到 `config_load network` 之前——它们各自 `config_load onu-*`，会把内存配置换掉，使后面的 `detach_lan_port()` 遍历到错误的包而静默不摘口；新增 `load_internet_info()` / `internet_owns_port()`，`find_old_voice_port()` 归还时跳过上网网桥仍在用的端口 |
| `root/usr/libexec/internet-apply` | 新增：把上述 UCI 翻译成 network / firewall / nftables 的后端。**三种**模式统一落在 `network.wan` 上；stock `wan`/`wan6` 用 `uci rename` 收起并改为私有 section type（保留原 option且不出现在 LuCI 接口页）而不是删除；生成的 WAN 设 `force_link=1`，允许 PON 下层尚未报告 carrier 时由 netifd 继续创建 VLAN/拨号设备；桥接模式写 `ct-wanup` + `br-wanup` 并生成 `/etc/internet.nft`（`bridge` 家族按 EtherType `0x8863`/`0x8864` 过滤）；`dhcp` 模式写 DHCP，双栈时另写 `wan6`（DHCPv6 客户端）；`pppoe` 模式写 PPPoE **并且不再写 `wan6`**（IPv6 由会话协商，netifd 自起 `wan_6`），同时 `park_wan6()` 停泊现存 `wan6`、离开该模式时 `unpark_wan6()` 还原；**透明模式 `transparent_mode`**（tag/untag，新增 UCI）：服务设备名恒为 `ct-wanup`——TAG 写 802.1q 子接口 `ct-wanup`=<uplink>.<vlan>，UNTAG 写 `ct-wanup` 为承载裸 <uplink> 的桥设备；桥接模式把 `ct-wanup` 作为成员端口并入 `br-wanup`（TAG 下 `ct-wanup=pon0.<vlan>`，UNTAG 非桥接下 `ct-wanup`=承载裸 pon0 的网桥）；**UNTAG 桥接例外**：Airoha 内核禁止桥中桥（`ip link set <bridge> master <bridge>` 报 `Symbolic link loop`），故不建 `ct-wanup`，直接把裸 `pon0` 内联进 `br-wanup`，nft 规则与桥接端口均引用 `pon0`；PPPoE 卸载锚定统一采用 zone `list device`（TAG 与 UNTAG 非桥接为 `ct-wanup`；UNTAG 非桥接下 `ct-wanup` 为承载 pon0 的网桥，hw/sw offload 均可沿网桥展开到 pon0），是 zone 的 device 引用而非 UCI 接口，永不出现在 LuCI 接口页（旧 `luci_wanup_uplink` 辅助接口已删除），由 `purge_managed_zone_devices()` 在每次写入前清扫 `ct-wanup` 与 `pon0`；`firewall.luci_wanup` 为 `include`；页面关闭时按 `luci_wanup*` 前缀一键清扫并还原 stock 接口。**语音三模式加入后**：`load_voice_port()` 把语音专用口/trunk 口纳入桥接端口校验，detach 保护名单加入 `voice*`。**后已改**：`load_iptv_port()` 同时给出 IPTV 的专用口与 trunk 口（上网只有桥接模式占端口，故两者都不可选），新增 `port_owned_elsewhere()` 供 `validate_config` 与 `reattach_ports()` 共用。**后已改**：UNTAG 桥接再放行单层 802.1Q 标签内的会话——`ether type 0x8100 vlan type {0x8863,0x8864}`（`ipoe=1` 时 `vlan type {arp,ip,ip6}`），TAG 模式不加以免双标签，否则下游路由器自己打 VLAN 拨号时上下行都不命中 `ether type` 而被 `drop-non-pppoe-*` 丢弃 |
| `root/etc/init.d/internet` | 新增：`START=18`（早于 network/firewall，与 sibling `iptv` 同构），procd 服务 + `procd_add_reload_trigger "onu-internet"` |
| `root/usr/share/luci/menu.d/luci-app-onu.json` | 顶层标题 PON → ONU、order 85 → 5（排到「接口」之前）；子页本次新增 `admin/onu/internet`，order **35**（认证配置 30 与 IPTV 40 之间） |
| `root/usr/share/rpcd/acl.d/luci-app-onu.json` | 并入原 `luci-app-iptv` 的 UCI 与 network.device 权限，并授权 `onu-internet` / `onu-iptv` / `onu-voice` |
| `root/etc/config/onu-iptv`、`root/etc/init.d/iptv`、`root/usr/libexec/iptv-apply` | 由 `luci-app-iptv` 整包迁入；新增 `mode` / `trunk_port` / `trunk_vlans` / `unicast` / `unicast_port` / `unicast_addr` / `unicast_vlan`，`iptv-apply` 重写为按模式推导拓扑，新增 `resolve_unicast_vlan()` 校验中继 VLAN 在 `TRUNK_VLAN_LIST` 内，并写 `/etc/config/rtp2httpd`。**后已改**：受管段重命名（`luci_iptv*` → `br_iptv*`，trunk 侧 `mux_up/dn/br<n>` / `mux_iptv_<n>`、内核设备 `mux-up/dn<n>` / `br-mux-<n>`，**按透传列表序号命名、不带 VLAN ID**，`mux_index_of_vid()` 做 VLAN→序号映射，firewall/omcproxy 段改名），清扫兼容历史前缀（含中间态 `mux_*<vid>`）；中继 VLAN 留空回退改由 `resolve_relay_vlan()` 四级回落（回落值也要在透传列表内）；修复 rtp2httpd 写入——真机为匿名 `config instance`（`enabled`/`upstream_interface`），旧代码写 `main.disabled` 一直 Invalid argument 且从未生效。**语音三模式加入后**：新增 `load_voice_info()` / `check_voice_port()`（专用口互斥、仅两 trunk 口可共用）/ `check_voice_vlan()`（trunk 列表与 svc/mc/igmp 均不得撞语音 VLAN），detach 保护名单加入 `voice*`。**后已改**：补齐缺失的第三个方向——新增 `load_internet_info()` / `check_internet_port()`，机顶盒口与 trunk 口都不得占用上网网桥的端口（否则 `detach_from_device()` 会把端口从 `luci_wanup_bridge` 里抢走）；`find_old_iptv_port()` 归还时同样跳过上网网桥在用的端口 |**后已改**：`write_unicast_firewall_zone()` **无条件**写 `iptv_relay` zone（不做 relay/模式/proxy 判断）——naoki66-iptvserver 托管的 rtp2httpd 在 `unicast=0` 时 join `br-mux-1`，无 zone 则 fw4 input `policy drop` 静默丢弃本地递交的组播（真机确诊：tcpdump 可见包、MDB 正常、socket 无数据）；relay 关闭时 zone 回落到 `mux_iptv_1`（trunk）或 `br_iptv`（bridge）；测试补齐 relay 开/关与 bridge 模式三种 zone 断言。**后已改**：`write_unicast_config()` 整体删除——中继启停与 `upstream_interface` 归 luci-app-naoki66-iptvserver，`iptv-apply` 不再读写 `/etc/config/rtp2httpd`、不再重启 `rtp2httpd`；`service_triggers()` 撤掉 `rtp2httpd` 触发器 |
| `Makefile` | 新增 `+firewall4 +kmod-nft-bridge +omcproxy` 依赖（IPTV 迁入），本次再加 `+kmod-nft-offload +ppp-mod-pppoe`（卸载与拨号），`PKG_RELEASE` 6 → 7 |
| `po/zh_Hans/onu.po` | 新增与更新译文，并入原 `iptv.po`；补齐单线复用与组播转单播的 27 条译文；本次再补上网业务页约 26 条（上网方式 / 桥接 / 系统拨号 / Internet VLAN / LAN ports / 硬件卸载 / Derived devices 等） |
| `luci-app-iptv/` | 整包删除 |
| `root/usr/libexec/iptv-status`、`root/usr/libexec/iptv-trunk-multicast`、`root/etc/init.d/iptv`、`view/onu/iptv.js`、`view/onu/onu.css`、`root/etc/config/onu-iptv` | **PKG_RELEASE 52**：新增链路健康脚本（`status` 只读 / `fix` 重新同步交接，输出单行 JSON，ACL 只授权这两个子命令）；`iptv.js` 增加 PON 上联只读行、跨页语音 VLAN 校验、快速拓扑预设、高级组播折叠与健康卡片；`mcast_flood`（默认 0）由 `iptv-trunk-multicast` 落实为下联口 `mcast_flood on mcast_router 1`；`init.d/iptv` 覆盖 `restart()` 走 `iptv-apply restart`，避免 `rc.common` 的 restart 落到 boot 路径；`iptv-apply` 新增 `capture_static_address()`，重写受管段前保留用户手填的静态地址 |

> 硬件身份页的依赖条件从「存在 `/tmp/pon-board-identity.available`」放宽为「存在 `pon` 配置」，
> 否则合并后没有板级身份的机型会整个丢掉 ONU 身份入口。板级身份与校准数据各自独立降级：
> `loadIdentity()` 失败返回 null、 `loadStorages()` 失败返回 `[]`，对应卡片自动隐藏，
> 互不牵连——校准数据取不到列表不会拖垮板级身份，反之亦然。

## 9. 改名：`luci-app-pon` → `luci-app-onu`（顶级菜单）

应用整体改名为 `luci-app-onu`，菜单从 `admin/network/pon` 提升为**顶级菜单** `admin/onu`。
**只改「包的身份」，不改「设备的身份」**：UCI 配置、后台脚本、守护进程与 ONU 侧的 `pon*` 名词一律不动。

### 改了什么

| 旧 | 新 | 备注 |
| --- | --- | --- |
| `luci-app-pon/`（目录） | `luci-app-onu/` | `luci.mk` 里 `PKG_NAME=$(notdir ${CURDIR})`，包名自动跟着变；`Makefile` 无需写 `LUCI_PKG_NAME`/`LUCI_APPNAME` |
| `htdocs/.../view/pon/` | `htdocs/.../view/onu/` | 视图路径同时变成 `onu/*` |
| `view/pon/pon.css` | `view/onu/onu.css` | 5 个页面的 `STYLESHEET` 常量同步改 |
| `menu.d/luci-app-pon.json` | `menu.d/luci-app-onu.json` | 节点 `admin/network/pon*` → `admin/onu*`，父节点新增 `admin/onu`（`order: 20`） |
| `acl.d/luci-app-pon.json` | `acl.d/luci-app-onu.json` | ACL 组名 `luci-app-pon` → `luci-app-onu`；权限清单不动 |
| `po/zh_Hans/pon.po` | `po/zh_Hans/onu.po` | i18n 包随之变成 `luci-i18n-onu-zh_Hans`；`.lmo` 文件名只影响安装名，运行时 `load_catalog()` 按语言加载目录下**全部** `*.{lang}.lmo`，所以改名不影响译文命中 |
| 菜单父节点 | `admin/network/pon` → `admin/onu` | 不再挂在 Network 下；业务 UCI 包使用 `onu-internet` / `onu-iptv` / `onu-voice` |

### 没改什么（故意保留）

- `/etc/config/*`：`pon`、`onu-internet`、`onu-iptv`、`onu-voice`
- 后台与工具：`ponctl`、`pondctl`、`pon-board-identity`、`airoha-pon-data`、`pon-identity-image`、
  `airoha-pon-debug` 等二进制与 `libexec` 脚本名
- CSS 类名 `.pon-*`：只做样式命名，与页面路径无关

> ⚠️ **升级提示**：sysupgrade 整包刷机没有残留问题；如果是在运行中的系统上直接 opkg 覆盖安装，
> 旧的 `/www/luci-static/resources/view/pon/` 与 `/usr/share/rpcd/acl.d/luci-app-pon.json`
> 不会被自动删除，会作为孤儿文件留在机子上，于是出现"旧菜单还在、点进去却找不到视图"。
> 手动清一次即可：
> `rm -rf /www/luci-static/resources/view/pon /usr/share/rpcd/acl.d/luci-app-pon.json`
> 再清索引缓存 `/etc/init.d/rpcd reload`（这一步包的 `postinst` 已经自带）。

## 11. 诊断页：VLAN 探测

现场最常见的一类"拨不上号"不是固件坏了，而是**上游没告诉 ONU 该用哪个 VLAN**：EPON 侧
OAM 通常不下发业务 VLAN，GPON 侧没走 OMCI 配置时同样为空。此时手工办法是逐个 VLAN 试到
BRAS 应答为止——正是这条手工路径被做成了诊断页上的一张卡片。

**卡片位置**：`PON line diagnostics`（调试开关）与 `Diagnostic operations`（打包/重启）之间，
标题就一个字面量 `VLAN detection`。

### 边界：探测只给建议，不写配置

扫描**不写任何 UCI**。命中结果只通过查询参数把值交给《上网业务页》
（`admin/onu/internet?vlan=466&mode=pppoe`，无标签命中则 `?untag=1`），该页把这些值填进字段
并弹一条提示，其余字段（上网方式、账号、LAN 口）仍要人确认，最后照常点保存。理由是探测只能
证明"这个 VLAN 上有人应答"，不能证明"这条就是你的业务"——直接写盘等于替用户做决定，而且
写错了要等他发现上不了网才知道。

`internet.js` 侧的填充顺序不能反：`depends()` 在每次 change 时重建行，所以必须
启用 → 透明模式 → 上网方式 → VLAN 逐级等待元素出现（`whenElement()` 每 50ms 重试），
不能一次性 `getElementById` 完事。页面只读（无写权限）时不填充，避免只改 DOM 不改配置。

### 三段探针，顺序有理由

| 探针 | 干什么 | 为什么排这个位置 |
| --- | --- | --- |
| 被动侦听 | `tcpdump -p -i pon0 -e -nn -t -Q in`，一次抓包读出**标签链（单层/双层）+ 流量类型** | 零注入、无风险，先做；但**只能看到有泛洪的 VLAN**（管理/IPTV/广播域），纯本用户单播的 VLAN 永远看不到，所以只作为"下行观察"一栏，永不作为结果。组播 VLAN 只有这一路能看见——见下一节 |
| PPPoE 发现 | 临时 802.1q 子接口 + `pppoe-discovery -a 1 -t 1` | 只到 PADI/PADO：**不发 PADR、不建会话、不提交凭据**，是唯一"问一句就走"的主动探针；带回 `Access-Concentrator` 名字，是结果表里唯一能区分两条命中的信息 |
| DHCP 请求 | 同一子接口上 `udhcpc -f -n -q -R` | 只在 IPoE 线路上才有意义（那种线路完全没有 PPPoE 服务器）；会真实申请一次租约并 `-R` 释放 |

另有第四种情况单独探：**无标签上行**（结果里记为 VLAN 0），对应上网页的 UNTAG 模式。
这一条只做 PPPoE 发现——裸上行没有独立子接口可换 MAC，DHCP 客户端会与在用业务抢同一个接口
地址，风险不对等。

### 为什么是「一个一个来」，而不是并发扫（这条推翻了初版设计）

初版按实测速度定参数：`pppoe-discovery -a 1 -t 1` 单 VLAN 1.08s，32 路并发跑 32 个 VLAN 也只要
1s，于是打算 32 并发把全量 1–4094 压进三分钟。**这个设计是错的**，现场总结给出了直接证据：

> 短时间发出 40+ 个 VLAN 的 PADI 之后，**连原本能拿到 PADO 的 VLAN 11 也变成零响应**，
> 持续 10–15 分钟才恢复。

BRAS 对发现报文限速，而扫描器要的正是「有应答 / 无应答」这个二值结论——被限速之后**每一次
探测都会得到假阴性**，整轮扫描的结论全废，还会把用户正在用的线路一起拖哑。慢只是难看，
假阴性是错误答案。

因此：

| 项 | 值 | 理由 |
| --- | --- | --- |
| 单 VLAN 超时 | 2s | 实测一次发现约 1.1s，留 1s 余量 |
| VLAN 之间 | 2s | 平均速率压到 ~15 个/分钟以内，再靠批间静默摊薄 |
| 每批 | 10 个 | 与现场脚本一致（10–15 个/批） |
| 批间静默 | 30s | 折算约 **8 个/分钟**，低于触发限速的量级 |

代价必须写清楚：**全量 1–4094 要按小时计**（约 8 小时）。所以卡片默认档是「运营商常见
VLAN」（47 个，几分钟出结果），全量是显式选项且旁边就写着「小时级」——把"慢"和"可能被限速"
都摊开给用户看，而不是替他选一个看起来很爽、实则会把线路打哑的默认值。

全量档的列表还按**可能性排序**（1–99 → 100–299 → 300–999 → 1000–4094），不按数字升序：
答案几乎总在前一百个里，用户在答案出现时就能停，不必等整轮跑完。

### 金丝雀：把已知的失败模式变成可检测的条件

限速最要命的地方是**它不报错**，只是安静。所以扫描器一旦有命中，就把那条 VLAN 当探测器用：
**每批结束后重探一次**，如果它在上一次还能应答、现在不响了，说明 BRAS 已经不听这条线了，
立刻停扫并把原因写进 `state=stopped` + `error`，前端原样显示。

```sh
canary_vlan() {        # 第一条 PPPoE 命中（VLAN 0 不算）
	awk -F'|' '$2 == "pppoe" && $1 != "0" { print $1; exit }' "$HITS_FILE"
}
```

只在已有 PPPoE 命中时才启用：DHCP 服务本来就可能时有时无，拿它当探针会误报。没有命中之前
没有可靠的对照物，此时只能靠保守节奏兜底。

### 组播 VLAN：只能看，不能问

**主动探针永远打不到组播 VLAN**：它上面没有 BRAS（PADI 无人应答），通常也没有 DHCP
（现场那条线 VLAN 40/43 都是"有下行计数、无 DHCP"）。所以组播 VLAN 只能靠被动侦听，
而被动侦听只在**那一刻真的在推流**时才看得见——这是链路的性质，不是实现的缺陷。

三个由此而来的决定：

1. **一次抓包同时读两层标签。** 组播业务经常是 QinQ（外层业务标签 + 内层地域标签），
   只看第一层会漏掉一半。`vlan A, p 0, ethertype 802.1Q, vlan B` 解析成链 `A/B`，
   结果表按「外层 / 内层」显示；JSON 里是 `vlan` + `inner` 两个字段。
2. **按协议分类，不按组播地址段猜。** 各地 IPTV 的组地址跨度极大（239.x 只是常见，
   并不通用），任何"按 239.0.0.0/8 判断"的写法都会在别的省份失效。因此只认协议：
   `igmp`（IGMP 报文）、`mcast`（IP 组播目的地，且排除 224.0.0.0/24 这段人人都有的
   链路本地控制流量）、`pppoe`、`dhcp`、`other`。组播地址只作证据取样（每条链最多 2 个），
   不参与判断。
   > 注意 `tcpdump` 打印的是小写 `igmp`，用 `/IGMP/` 匹配会漏——第一版就是这么错的。
3. **"什么都没抓到"必须说成窗口内没流量，不能说成没有组播 VLAN。** 卡片在空结果时写的是
   「侦听期间上行没有任何下行帧……打开机顶盒或换个台，再侦听一次」。

不做的另一件事：**主动发 IGMP Membership Report 加入组去验证**。那会在 OLT 上建立组播
复制条目、可能触发运营商的 IGMP 鉴权/计费，副作用比 PADI 大一个量级，风险不对等。

### 卡片的样子：不是 form 行，也不是 `.table`

这一块一开始用 `.cbi-value` 拼（和别的表单行一致）并套 `<table class="table">` 放结果，
实际渲染出来是坏的：`depends` 之外的裸 `.cbi-value` 没有对齐关系（标签与控件各自排），
而 Argon 会把 `.table` 在小屏重排成块级行、并把 `thead` 藏起来，四列的结果表直接散架。

现在的做法：

- **行是 `.onu-scan__row` 网格**：固定 5.5rem 标签列 + 自适应内容列，说明文字
  `grid-column: 2` 缩进在内容列下。这样单选/复选/输入框永远在同一条竖线上。
- **结果列表是 `.onu-scan__hit` 网格**，不是 `<table>`；可用的表格语义用
  `role="table" / "row" / "cell"` 补回去，不为视觉去和主题打架。
- **进度条是内缩胶囊 + 右侧百分比**：`border-radius: 999px`、高 12px（6px 太细，
  在 1080p 上像条发丝线，用户第一次就否了），左右内缩、旁边固定 3.25rem 显示 `45%`。
  通栏的横条会被读成"分隔线"而不是"数值"；宽度变化用 `cubic-bezier` 过渡，
  运行中叠一层 1.8s 的扫光（`::after` + `@keyframes`），`prefers-reduced-motion` 下关掉。
  轨道色用新增的 `--pon-track`（`--pon-chip` 在暗色下等于卡片底色，当轨道看不见）。
- **上游设备单独一条**：`Upstream device` 下面是不同 BRAS 的 `Access-Concentrator` 名 +
  AC MAC（去重）。有 PPPoE 命中就只列 BRAS——DHCP 服务器不是"谁终止了业务"，只在一条
  都没拨通时才退而列出。没有命中时这一条也在，写「无应答」，因为"找不到"本身就是要给的信息。
  > OLT 的名字在用户面根本不可见：PPPoE 只能问出 BRAS。所以这一条不叫 OLT。
- **卡片的所有直属子块都要自己吃 `--section-inset`**（见下一条），所以按钮行、进度行、
  汇总行、上游条用的是同一个左边线；窄屏把计数器换成单独一行，否则它和按钮会一起顶出卡片。
- 状态色只有三档：运行中主色、正常结束主色、带原因中断（限速）转 `--warning`。

### 线路上下文：先看哪一层坏了，再决定要不要扫

扫描只回答"哪个 VLAN"，而现场真正要先回答的是"现在坏在哪一层"。报告里那台机器花了
很久才分清三件事——VLAN 错、密码错、`ppp-up` 崩溃——所以「PPPoE 拨号诊断」卡片顶部常驻一排状态胶囊，
全部来自**已有的运行时**，不碰线路：

| 胶囊 | 数据源 | 想说明什么 |
| --- | --- | --- |
| `业务` | `ubus call network.interface.wan status` 的 proto/up/pending/uptime | 现在是拨号、DHCP 还是网桥；起没起来 |
| `收发` | `/sys/class/net/ct-wanup/statistics/{tx,rx}_packets` | TX 有而 RX 为 0 时，优先检查线路和 VLAN；计数器本身不能证明 VLAN 设置错误 |
| `路由` | `ip route show default` + `/tmp/resolv.conf.d/resolv.conf.auto` | 是否有默认路由和 DNS |

严重度只染数值颜色（warn 橙 / error 红），胶囊底色保持中性，一排仍然是一条。
「PPPoE 拨号诊断」卡在胶囊下方显示 WAN 当前连接状态及最近一次可归属的失败。
后端按 netifd 的 WAN 拨号进程关联 `pppd` 日志，区分 PADO/PADS、认证拒绝、认证超时、
PPP 链路协商和明确的 `ppp-up` 脚本故障；只返回分类和记录时间，不返回原始日志。
卡片与胶囊共用 `onu-vlan-scan context`，只在**页面加载**及**手动刷新**时读取，
WAN 已连接或不是 PPPoE 时跳过日志读取。

VLAN 探测卡仅保留探测范围、协议、附加选项与结果。文案明确 PPPoE / DHCP 的适用场景，
默认推荐常用 VLAN，并说明无标签仅探测 PPPoE、默认跳过当前上网 VLAN。
尚未探测时显示开始操作提示；只有运行中或探测结束后，才显示是否收到应答，避免将未探测显示成无应答。

### 排版上踩到的坑（都是量出来的，不是看出来的）

1. **样式表缓存**：LuCI 的 `L.resource()` 只带 `?v=<luci-base 版本>`，手工替换
   `/www/luci-static/resources/view/onu/onu.css` 后 URL 不变，浏览器继续用旧样式——
   表现是"新 JS + 旧 CSS"：进度条没胶囊、按钮溢出、结果表散架。现在 `ensureStylesheet()`
   自己带 `STYLESHEET_REV`（改 `onu.css` 就 bump），等于给这个文件一个独立的缓存键。
2. **`.cbi-section` 自己没有内边距**：Argon 把 `padding: 0 var(--section-inset)`
   只挂在它认识的元素上（`> h3` 标题、首段 `> p`、`.cbi-value` 行）。手写卡片的
   `.onu-scan__row` 不是这三者，于是标题缩进 20px、行却贴着卡片边——看起来就是
   "Range / Probes / Also probe 溢出板块"。修法：`.onu-scan > *:not(h3):not(.cbi-section-descr)`
   统一吃 `var(--section-inset, 1.25rem)`，并对 `:last-child` 补 `var(--field-gap)` 下边距。
   **判断"有没有对齐"要看文字的起点，不是元素盒子的 left**——子块盒子本来就横跨整卡，
   量盒子会得出"都从 0 开始"的假结论（我第一次就这么量错了）。
3. **内边距只缩内容、不缩背景**：上游设备条（`.onu-scan__upstream`）自带底色，
   给它 `padding` 只会把字往中间推，灰条仍然顶到卡片两边 = "同样溢出"。
   这类"自己画背景"的块要从统一规则里排除，改用 `margin: 0 var(--section-inset)` 定位，
   内层再留 `0.75rem` 的字距。量下来灰条起点 20px、文字起点 32px，和其它行的文字 20px 对齐。
4. **主题给 section 里每个 `<p>` 加了上下 padding**（`.cbi-section p { padding: var(--field-gap) var(--section-inset) }`）。
   这张卡片是手写布局、纵向节奏自己管，于是"探明上行 / 跳过 466 / 无标签提示"三行小字
   每行都被撑成 51px 高的盒子（字只有 19px），相邻行之间空 36px，整卡虚胖 300px。
   修法：`#pon-vlan-scan p:not(.cbi-section-descr):not(.onu-scan__upstream)` 把上下 padding 归零，
   间距交给 margin；**描述段和上游条要排除**——前者要和别的卡片长得一样，后者要留自己的底色内边距。
5. **长串不会换行，窄屏直接被裁**：`JS-NJ-GL-vBRAS-CP-02.CTC.NMAN.V6000` 是一个没有断点的
   token，360px 手机上答案列只有 73px（`scrollWidth` 141px），尾巴被无声截掉。
   修法：答案块 `overflow-wrap: anywhere`（唯一能在 token 内部断行的值）。
   进一步，≤`32rem` 时按钮独占一行（`grid-column: 2` 右对齐）——三列布局下按钮要 ~140px，
   留给名字的只剩 73px，会折成四行；两行布局能给它 242px。
   **量法**：`scrollWidth > clientWidth` 才是被裁，`getBoundingClientRect` 恒等于列宽、看不出来。
6. **主题在 ≤600px 会把表单控件整体左移 0.2rem**（`position: relative; left: -0.2rem`，
   id 级选择器，为的是让控件的字形和正文对齐）。卡片在窄屏没有内边距，第一个单选框因此
   被卡片边缘切掉一半。用 `#pon-vlan-scan` 提高特异性关掉这个偏移，不用 `!important`。
   同一档还发现主题会把文本输入拉成 100% 宽，所以范围输入改用 `flex: 0 0 4.25rem`
   固定基宽，否则 `1` 和 `4094` 会各占一行。

### 其它实测结论

- **`-a 1` 必须写**：漏掉时 `pppoe-discovery` 自己重试，`-t 2` 实测跑满 **14s** 才退出。
- `-t` 只有整秒粒度，所以超时只能取整。
- DHCP 探针只在 **PPPoE 没有应答** 的 VLAN 上跑（现场脚本也是这么做的）：PPPoE 线路上没
  必要在四千个 VLAN 上多问一遍 DHCP，IPoE 线路则由它兜住。
- `status` 里的 `progress` 现在是**按 VLAN** 更新的（早期版本按批），因为批内也要等十几次
  探测，按批更新会让进度条长时间不动。

### 临时设备与 MAC

每个 VLAN 建一个 `vscan<vid>` 子接口，**并把它改成 `02:50:4e:00:<vid hi>:<vid lo>`**：
- 不这么改，子接口继承 `pon0` 的 MAC，BRAS 可能把探测当成在用会话，DHCP 探针更会用同一
  身份去续在用的租约；
- 命名带固定前缀，`stop`/启动前都能按前缀清残留（扫描被杀时设备会留在系统里）。

`ip link add link pon0 ... vid N` 在 **(pon0,N) 已有设备时报 EEXIST**（`ct-wanup` 就是
pon0.466）。所以扫描器先建 `(lower,vid) → 设备名` 表（`ip -d link show` 的
`vlan protocol 802.1Q id N`），命中就复用该设备——但**只跑 PPPoE 发现，不跑 DHCP**，
而且在用的 VLAN 默认直接跳过。

### 安全约束（踩过坑，写进代码）

- **停止只 `kill -TERM <pid>`，绝不按进程组杀**。早期版本 `kill -TERM -$pid`，pid 文件里
  留的是上一轮的 pid，被复用时那个组号可能属于完全无关的进程——实测把整台设备打出网络。
  现在杀之前先核对 `/proc/<pid>/cmdline` 里有没有 `onu-vlan-scan worker`，且 `pid > 1`。
- 扫描是 `setsid` 脱离 rpcd 的后台作业，`start` 只等约 1s 确认已起，真正的进度靠 `status`
  轮询（全量要几分钟，同步 exec 会先撞上 ubus 超时）。
- 前端 `poll` 每 2s 一次，`document.hidden` 时直接返回——探测本身在路由器上跑，隐藏的标签页
  只是不必重绘。

### GPON 假阴性：负结果不能写成"没有业务"

GPON 的上行 GEM 由 OLT 按 VLAN 分类，**OLT 没映射的 VLAN 本来就不会回包**，扫不到不代表
那条 VLAN 上没业务。所以卡片上常驻一句说明，且结果表为空时写的是"暂无应答"，不是"未发现
可用 VLAN"。同理，`status` 里的 `lines[]`（`pon0 (xgpon)` 之类）会显示在卡片上，让人知道
这条结论是在什么模式下得出的。

### 后端接口

`/usr/libexec/onu-vlan-scan`（shell，0755）：

    onu-vlan-scan context         # 业务/收发/路由/拨号日志的即时快照（0.1s）
    onu-vlan-scan status          # 单条 JSON：
                                  #   state / error / elapsed / eta / progress / config
                                  #   lines[]（设备+模式） / inuse_vlan / hits[] / observed[]
    onu-vlan-scan start '<spec>'  # 一个分号分隔的参数串，见下
    onu-vlan-scan stop
    onu-vlan-scan cleanup

    spec: common|full|custom;range=1-200;proto=pppoe,dhcp;untagged=1;inuse=0
          timeout=2;gap=2;batch=10;batch_gap=30;passive=8

`hits[]` 每条是 `{vlan, proto, ac, acmac, service, ip, gateway, dns, server}`；
`observed[]` 每条是 `{vlan, inner, frames, multicast, igmp, pppoe, dhcp, other, groups[]}`——
`inner` 非空即双层标签，`groups` 是最多两个组地址取样。

状态放 `/tmp/onu-vlan-scan/`：`state` 只是一个词的文件，`hits` 是 `|` 分隔的追加行，
`status` 每次现拼 JSON——不写"半截文档"，所以任何时候读都不会读到坏状态。节奏参数虽然能从
spec 覆盖，但前端不暴露：它属于「不要让人手调坏」的那一类。

`common` 档用 `2 10 11 20 30 33-48 50 60 100 101 120 200 201 210 220 230-235 240 250 300
400 466 500 600 700 800 900 1000`（47 个，按运营商实际习惯挑的，含现场实测到的 11 / 40 /
43 / 45 / 232 / 466）。

### 诊断包

「链路诊断」先显示报文抓包开关及保存并应用的生效说明，再以分隔线区分即时操作。
诊断包内容说明位于按钮上方，「导出诊断包」「重启链路」在下方靠左排列，窄屏允许换行。
说明按实际内容写为附带已有抓包文件；未启用抓包时仍可导出状态、日志和配置。
重启确认提示明确业务会短暂中断。抓包开关保留原有 LuCI 表单绑定。

`/usr/libexec/airoha-pon-debug collect` 新增 `vlan-scan/`：`status.json` 快照 + `state` /
`log` / `hits` / `observed` / `vlans`。同一轮改动把 `onu-internet` 也加进了 `config/`
（原来漏了，导致报告里最关键的那份配置不在包里）。

### ACL 与依赖

- ACL：读 `/usr/libexec/onu-vlan-scan status`，写 `start *` / `stop`（扫描要写 `/tmp` 下的
  状态文件，但走的是 root 侧脚本，不需要额外 file 写权限）。
- 依赖新增 `+pppoe-discovery +tcpdump +ip-full`。**`pppoe-discovery` 是独立小包**，
  `ppp-mod-pppoe` 并不带它，漏了就是"探测助手一启动就报 pppoe-discovery 不存在"。

## 12. 翻译（po）与审计脚本

**源语言是英文**，所有界面文字在视图里写成 `_('English text')`，`msgid` 即英文原文；中文放在
`po/zh_Hans/onu.po`。LuCI 不给英文单独建目录，切到英文时就是 msgid 本身，所以"英文页面"不存在
缺翻译的问题——要保证的是**每一处界面文字都经过 `_()`**，否则两种语言下都改不了它。

当前规模：8 个视图 + 菜单标题共 **816 条文案**，po 里 **709 条词条 + 头部**，零缺失、零空译文、
占位符（`%s` / `%d`）与原文一一对应。

`tools/po-audit.py` 维持这个状态，两种用法：

    python3 tools/po-audit.py           # 审计：缺词条 / 空译文 / 未被引用的词条
    python3 tools/po-audit.py --prune   # 顺手删掉源码里已经不存在的词条

它做三件事：把 `_()` 的实参按 JS 规则反转义（`\'`、`\n`）、把折行拼接的字面量拼回整串
（`'a' + 'b'`），然后以 `(msgctxt, msgid)` 为键与 po 比对；反过来再找 po 里有、源码里没有任何
引用的词条。解析时按引号感知地切参数，行内注释里提到的 `_()` 不算调用——这两点写错过一次，
分别导致"带逗号的句子全被判成空译文"和"status.js 多出一条空词条"。

**编译 `.lmo`：`tools/po2lmo.py`**

LuCI 不在运行时读 `.po`，读的是 `/usr/lib/lua/luci/i18n/<pkg>.<lang>.lmo`。这个二进制**由构建期
生成**，所以在真机上手工改了 po 是不会生效的——表现就是"新加的卡片整块还是英文"，而老条目正常。
（这条踩过一次：真机 `onu.zh-cn.lmo` 是 10 月 23 日的，10 月 25 日加的 VLAN 探测卡片一条都没有。）

`tools/po2lmo.py` 是 luci-base `src/po2lmo.c` 的逐行移植（哈希取自 `src/lib/lmo.c` 的
`sfh_hash`，即 Paul Hsieh 的 SuperFastHash），格式：

    [ 译文块：每条 NUL 结尾、4 字节对齐 ]
    [ 索引：key_id, val_id, offset, length，4×uint32 大端，按 key_id 升序 ]
    [ 索引起始偏移，uint32 大端 ]

    python3 tools/po2lmo.py po/zh_Hans/onu.po onu.zh-cn.lmo
    ssh root@10.10.10.1 'cat > /usr/lib/lua/luci/i18n/onu.zh-cn.lmo' < onu.zh-cn.lmo

三个必须知道的细节：

1. **译文与原文哈希相同的条目会被丢掉**（C 工具里 `if (key_id != val_id)`），所以 `PPPoE`、
   `VLAN`、`OMCI` 这类专有名词本来就不在 lmo 里，查不到属于正常。
2. **读侧会先归一化空白再哈希**（`lmo_canon_hash`：连续空白压成一个空格、去掉尾部空格），
   写侧哈希的是**原始 msgid**。两者对"首尾无空格、内部无连续空格"的 msgid 才一致——所以
   msgid 里不能有多余空格，否则译文永远命中不到。
3. lmo 里同时装着**所有包**的目录，`lmo_translate` 返回第一个命中的归档。`None` / `Note` /
   `Off` / `Active` / `Manual` / `IP address` / `Traffic` 这类通用词在 luci-base、其它 app 里也有，
   最终显示哪一个取决于归档遍历顺序——这不是我们这份目录缺失，是 LuCI 的跨包优先级。

**验证方式**（不需要 LuCI 会话）：真机上 `lua` 和 `/usr/lib/lua/luci/i18n.lua` 都在，直接用
LuCI 自己的读取器跑一遍：

    lua -e 'local i=require "luci.i18n"; i.setlanguage("zh-cn"); print(i.translate("Start scan"))'

实测：po 里 676 条非同名词条，**664 条**在真机上返回的正是 po 里的 msgstr，剩余 12 条是上一条
说的跨包通用词（`Traffic` → 收发、`Active` → 活动、`Note` → 备注 等）。

