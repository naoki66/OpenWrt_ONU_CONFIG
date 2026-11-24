// SPDX-License-Identifier: Apache-2.0
// Run with Node.js; no router or third-party modules are required.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'htdocs/luci-static/resources/view/onu/iptv.js'), 'utf8');
const po = fs.readFileSync(path.join(root, 'po/zh_Hans/onu.po'), 'utf8');
const translations = new Map();

for (const entry of po.split(/\n\s*\n/)) {
	// IPTV uses uncontextual translations; other ONU pages also have contexts.
	if (/^msgctxt /m.test(entry)) continue;
	let id = '', translated = '', field = null;
	for (const line of entry.split('\n')) {
		const match = line.match(/^(msgid|msgstr) (".*")$/);
		if (match) {
			field = match[1];
			if (field === 'msgid') id = JSON.parse(match[2]);
			else translated = JSON.parse(match[2]);
		}
		else if (line.startsWith('"')) {
			if (field === 'msgid') id += JSON.parse(line);
			else if (field === 'msgstr') translated += JSON.parse(line);
		}
	}
	assert(!translations.has(id), 'Duplicate translation: ' + id);
	translations.set(id, translated);
}

let count = 0;
for (const match of source.matchAll(/\b_\(\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")\s*\)/g)) {
	const id = vm.runInNewContext(match[1]);
	const translated = translations.get(id);
	assert(translated, 'Missing Chinese translation: ' + id);
	assert.deepEqual(translated.match(/%[sd]/g) || [], id.match(/%[sd]/g) || [], 'Format mismatch: ' + id);
	count++;
}

// Evaluate the view without rendering LuCI; only exercise its message formatting.
const context = vm.createContext({ _: id => translations.get(id) || id });
vm.runInContext('String.prototype.format = function() { var args = arguments, i = 0; return this.replace(/%s/g, function() { return String(args[i++]); }); };', context);
const helpers = vm.runInContext('(function() {\n' + source.replace('return view.extend({',
	'return { healthDetail: healthDetail, healthStateText: healthStateText, linkStateText: linkStateText };\nreturn view.extend({') + '\n})()', context);
const detail = (code, args = []) => helpers.healthDetail({ code, args, detail: 'untranslated fallback' });
const cases = [
	['disabled', [], 'IPTV 交接尚未启用'],
	['invalid-service-vlan', [], '业务 VLAN 未填写或超出有效范围（1–4094）'],
	['invalid-mode', [], '交接方式无效'],
	['invalid-multicast-vlan', [], '组播 VLAN 必须在 1–4094 范围内，且不能与业务 VLAN 相同'],
	['missing-trunk-port', [], '单线复用模式尚未选择复用端口'],
	['missing-stb-port', [], '专用端口模式尚未选择机顶盒端口'],
	['config', ['trunk', '85', '51'], '交接方式：单线复用；业务 VLAN：85；组播 VLAN：51'],
	['config', ['bridge', '85', ''], '交接方式：专用端口；业务 VLAN：85；组播 VLAN：与业务 VLAN 相同'],
	['uplink', ['mux-up1', 'pon0', 'lowerlayerdown'], 'mux-up1 位于上联 pon0（底层链路未连接）'],
	['uplink-missing', ['mux-up1', 'pon0'], 'mux-up1 不存在（上联：pon0）'],
	['bridge', ['br-mux-1', 'up'], 'br-mux-1（链路已连接）'],
	['bridge-missing', ['br-mux-1'], '业务网桥 br-mux-1 不存在'],
	['downstream', ['mux-dn1', 'down', '1', '1'], 'mux-dn1（链路未连接）；组播泛洪：已启用；组播路由端口标志：1'],
	['downstream-unbridged', ['mux-dn1', 'br-mux-1'], 'mux-dn1 尚未加入网桥 br-mux-1'],
	['filter-unneeded', [], '此拓扑无需独立组播分流过滤器'],
	['nft-missing', [], 'nft 命令不可用，无法检查组播过滤规则'],
	['filter-loaded', [], '网桥组播过滤规则已加载'],
	['filter-missing', [], '网桥组播过滤规则尚未加载'],
	['multicast-dedicated', [], '专用端口模式通过 br-iptv 承载组播'],
	['multicast-unconfigured', [], '未配置独立组播 VLAN，组播与业务共用 VLAN'],
	['multicast', ['51'], 'mux-mc1 通过 VLAN 51 接收组播'],
	['multicast-pending', [], '组播输入 mux-mc1 尚未接入'],
	['relay', ['quoted"network\\name'], 'iptv_relay 防火墙区域已关联：quoted"network\\name'],
	['relay-missing', [], 'iptv_relay 防火墙区域尚未创建'],
	['fdb', ['2'], '已学习到 2 个下联 MAC 地址'],
	['fdb-empty', [], '尚未学习到下联 MAC 地址，请检查机顶盒或下游设备连接']
];
for (const [code, args, expected] of cases) assert.equal(detail(code, args), expected, code);
assert.equal(helpers.healthDetail({ detail: 'legacy detail' }), 'legacy detail');
assert.equal(helpers.healthDetail({ code: 'new-code', detail: 'future detail' }), 'future detail');
assert.equal(helpers.healthDetail({ code: 'toString', detail: 'unknown code' }), 'unknown code');
for (const state of ['ok', 'pending', 'error', 'off']) assert.match(helpers.healthStateText(state), /[\u4e00-\u9fff]/);
for (const state of ['up', 'down', 'lowerlayerdown', 'dormant', 'notpresent', 'testing', 'unknown'])
	assert.match(helpers.linkStateText(state), /[\u4e00-\u9fff]/);
console.log('IPTV Chinese UI: ' + count + ' translation uses and ' + cases.length + ' diagnostic messages passed');
