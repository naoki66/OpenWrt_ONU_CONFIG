# PON 模式更改与系统重启

当前驱动首次启动 PON 后锁定硬件模式。在线 `ponctl mode set` 只更改请求的
模式；之后停启 `pon0` 不能切换 PHY，跨模式启动返回 `EBUSY`（`-16`）。
持久化 `/etc/config/pon` 的模式后，需要重启系统才能采用新模式。

认证和硬件身份两页的模式说明均明确要求系统重启。保存并应用后，如果 UCI
模式与运行的硬件模式不同，页面顶部显示“需要重启系统”和“重启以应用模式”
按钮。点击按钮后显示确认框，可选“稍后重启”或“立即重启”。保存不会自动重启。
状态页同样显示待重启提示；即使跨模式启动被拒绝、线路已停止且驱动的
`mode_pending` 返回 false，也通过有效的 PCS 档位判断模式仍待重启。

重启前检查当前页面尚未提交的 LuCI 控件，以及所有 UCI 包的暂存更改。
有未应用更改时提示先保存并应用；确认框打开后、发出重启 RPC 前再检查一次。
只读用户不能发出重启请求。RPC 失败显示错误，成功后等待设备重新上线。
不会替用户应用其他页面的暂存更改，也不会把仅运行时修改的模式当作下一次
启动配置。空 UCI 模式沿用当前实现的默认 `xgpon`。

## 验证

```sh
cd luci-app-onu
node --test tools/test-mode-reboot.cjs
python3 tools/po-audit.py
```

17 项测试覆盖两页共用的六模式选择器、模式比较、停止状态保留的 PCS 档位、
只读权限、取消、未提交/未应用更改、确认后新增更改、RPC 错误和状态读取失败。
按钮测试模拟 HTML 布尔属性：`disabled="false"` 仍禁止点击，只有省略属性才启用。
有写权限时必须能从提示按钮进入确认框，确认后只发送一次重启请求；只读时禁止点击。
可设置 `PON_MODE_SOURCE=/path/to/packaged-mode.js`，对实际打包并安装的压缩
JS 执行同一组测试。

2026-11-24 在 XG2010G 的 XPON r81 镜像上，对 XG-PON、GPON 和 1G EPON
三个运行模式分别请求其余五种模式，15 组跨模式停启均返回 `EBUSY`，没有
卡死或意外重启。回设原运行模式后可启动，PCS 匹配、启动错误归零、校准就绪、
LOS、TX 关闭、管理网络检查通过。这是模式切换保护验证，不能据此声称支持
无重启硬件热切换或真实 OLT 注册。

新版 LuCI 包在 `10.10.30.6` 编译并安装到 `192.168.1.1`。浏览器仍显示旧资源，
后续 Windows 浏览器控制因无法可靠确认窗口 URL 而停止，本轮未完成新页面
按钮的端到端实点验证。源文件和安装包中的 JS 逻辑、中文词条及 ACL 单独检查。
设备未接光纤，OMCI/OAM 认证及业务交互仍需接 OLT 验证。

最终安装的是 `luci-app-onu 0.1.0-r54`（源码 `dd20346`）和中文包
`26.328.01789~0115e7c`。15 项测试对源码和实际安装的压缩 `mode.js` 均通过，
已安装 ACL 中 `system.reboot` 仅位于写权限。通过 SSH 调用同名后端 RPC
返回成功，用于恢复默认 XG-PON；该检查不能代替页面按钮的实点验证。

## r56 按钮禁用修复

用户反馈“重启以应用模式”无法点击后，检查 LuCI `dom.attr()` 确认布尔值 false
会传给 `setAttribute()`，生成 `disabled="false"`。旧测试仅比较原始布尔值，
没有模拟浏览器对布尔属性存在性的判断。补上模拟后，旧代码在两个用例中失败。
按钮改为有写权限时使用 null，从 DOM 省略 disabled；只读权限仍保留 disabled。
修复后 17 项测试通过。此验证覆盖模拟点击逻辑，不等于已完成浏览器实点测试。

## Branch policy, 2026-11-24

`keep-gpon-epon` has been merged into `main`, including the unified identity
editor, IPTV features and confirmed system reboot flow. GPON 2.5G/1.25G and
EPON 1G/1G are temporarily commented out only in the `mode.js` dropdown list.
The backend still supports all six modes and recognizes existing low-speed
profiles. These two modes remain experimental: the
XG2010G GPON receive tests have not achieved frame sync or O2/O3/O5.

`main` temporarily offers XG-PON, XGS-PON, 10G-EPON 10G/1G and 10G-EPON
10G/10G only. It retains the reboot warning, confirmation dialog, pending
form/UCI protections and permission checks. Hiding the two experimental
choices must not reset existing authentication or service configuration.

The firmware repository's `docs/xg2010g-gpon-handoff-20261124.md` records
the driver/build revisions, completed hardware comparisons and private
evidence locations for the next analysis session. The same-device XG-PON
control reached O5; the device was then restored to its original GPON
configuration and left at O1 with TX closed.

Main commit `eae6593` backported the confirmed reboot UI with four selectable
modes (LuCI r57). Merge commit `7ba8fb9` brings the remaining branch features
into main; the mode/reboot tests retain coverage for all six hardware profiles.
