// Run with: node --test tools/test-identity.cjs
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const base = join(__dirname, '../htdocs/luci-static/resources/view/onu');
const source = readFileSync(join(base, 'identity.js'), 'utf8');
const onuFields = new Function('baseclass', readFileSync(join(base, 'fields.js'), 'utf8'))({ extend: v => v });

String.prototype.format = function(...args) {
	let i = 0;
	return this.replace(/%[sd]/g, () => args[i++]);
};

function setup(mode = 'xgpon', permission = true) {
	const state = { mode, notices: [], writes: [], saves: 0, applies: 0,
		data: { line0: { mode, serial_number: 'HWTC12345678' },
			omci0: { line: 'line0', auth_mode: 'password', registration_id: 'secret' },
			oam0: { line: 'line0', operator: 'ctc', loid: 'EPON-LOID' } } };
	const uci = {
		get: (config, sid, key) => state.data[sid]?.[key],
		load: async () => {},
		set: (config, sid, key, value) => { state.data[sid][key] = value; },
		unset: (config, sid, key) => { delete state.data[sid][key]; },
		sections: () => [{ '.name': 'line0', ...state.data.line0 }],
		changes: async () => state.changes || {}
	};
	const cards = Object.fromEntries(['omci', 'oam'].map(name => {
		const hidden = new Set();
		const card = { hidden, classList: { add: value => hidden.add(value),
			remove: value => hidden.delete(value), contains: value => hidden.has(value) },
			querySelector: () => null };
		return [name, { ...card, closest: () => card }];
	}));
	const root = {
		querySelectorAll: () => [],
		querySelector: selector => cards[selector.replace('#cbi-pon-', '')] || null
	};
	const option = (section, tab, name, title) => {
		const o = { section, tab, option: name, title, deps: [], values: [],
			value(value) { this.values.push(value); },
			depends(key, value) { this.deps.push(typeof key === 'object' ? key : { [key]: value }); },
			formvalue: sid => name === 'mode' ? state.mode : uci.get('pon', sid, name),
			checkDepends(sid) {
				return !this.deps.length || this.deps.some(dependency =>
					Object.entries(dependency).every(([key, value]) => uci.get('pon', sid, key) === value));
			},
			renderWidget(sectionId, index, value) {
				const input = { value, attrs: {}, setAttribute(key, value) { this.attrs[key] = value; } };
				return { input, querySelector: () => input };
			},
			getUIElement: () => null,
			cbid: () => 'test-input' };
		section.children.push(o);
		return o;
	};
	class Map {
		constructor(config, title) { this.config = config; this.title = title;
			this.children = []; state.map = this; }
		section(type, name) {
			const section = { name, children: [], tabs: [], tab: name => section.tabs.push(name),
				option: (type, name, title) => option(section, null, name, title),
				taboption: (tab, type, name, title) => option(section, tab, name, title),
				formvalue: (sid, key) => uci.get('pon', sid, key) };
			this.children.push(section);
			return section;
		}
		async renderContents() { return root; }
		async render() { return this.renderContents(); }
	}
	const form = { Map };
	const document = { querySelector: selector => selector === '.cbi-map' ? root : {},
		getElementById: () => null };
	const dom = { callClassMethod: async () => { state.saves++; } };
	const fs = { exec: async (path, args) => {
		state.writes.push({ path, args });
		return { code: 0, stdout: '' };
	} };
	const E = (tag, attrs, children) => ({ tag, attrs, children });
	const ui = { addNotification: (title, node) => state.notices.push(node),
		createHandlerFn: () => () => {} };
	const L = { hasViewPermission: () => permission, toArray: value => value || [],
		ui: { changes: { apply: async () => { state.applies++; } } } };
	const ponMode = { configureModeOption() {}, attach: async node => node };
	const api = new Function('dom', 'form', 'fs', 'uci', 'ui', 'view', 'ponMode', 'onuFields',
		'L', 'E', '_', 'document', source)(dom, form, fs, uci, ui,
		{ extend: value => value }, ponMode, onuFields, L, E, value => value, document);
	return { api, state, cards, get: (section, name) => state.map.children
		.find(s => s.name === section)?.children.find(o => o.option === name) };
}

test('one editor contains line identity, credentials, compatibility and board storage', async () => {
	const { api, state, get } = setup();
	await api.render({ boardSerial: 'ZTEG12345678' });
	assert.equal(state.map.title, 'Identity settings');
	assert.equal(get('xpon', 'serial_number').placeholder, 'ZTEG12345678');
	assert.equal(get('omci', 'registration_id').cfgvalue('omci0'), 'secret');
	assert.equal(get('omci', 'auth_mode').tab, 'authentication');
	assert.equal(get('omci', 'equipment_id').tab, 'identity');
	assert.equal(get('omci', 'omcc_version').tab, 'compatibility');
	assert.equal(get('oam', 'loid_padding').tab, 'compatibility');
	assert.equal(get('oam', 'chipset_id').tab, 'identity');
	for (const name of ['ctc_identity_38', 'vendor_id', 'model', 'hardware_version', 'software_version'])
		assert.equal(get('oam', name).tab, 'compatibility');
	assert.equal(get('oam', 'equipment_id'), undefined);
	assert.equal(get('oam', 'firmware_version').tab, 'identity');
	assert.equal(get('oam', 'firmware_version').title, 'Software version');
	assert.equal(get('oam', 'ge_ports'), undefined);
	assert.ok(get('pon_identity', '_file_action'));
	assert.equal(state.map.children.flatMap(s => s.children)
		.filter(o => o.option === 'mode').length, 1);
});

test('38-byte compatibility fields require explicit CTC opt-in and retain stored values', async () => {
	const { api, state, get } = setup('epon-10g-1g');
	await api.render({});
	const toggle = get('oam', 'ctc_identity_38');
	assert.equal(toggle.default, '0');
	assert.equal(toggle.rmempty, false);
	assert.equal(toggle.checkDepends('oam0'), true);
	for (const name of ['vendor_id', 'model', 'hardware_version', 'software_version']) {
		const option = get('oam', name);
		state.data.oam0[name] = 'ABCD';
		for (const value of [undefined, '0', '1']) {
			state.data.oam0.ctc_identity_38 = value;
			assert.equal(option.checkDepends('oam0'), value === '1', name);
		}
		state.data.oam0.operator = 'ieee';
		assert.equal(option.checkDepends('oam0'), false);
		state.data.oam0.operator = 'ctc';
		state.mode = 'xgpon';
		assert.equal(option.checkDepends('oam0'), false);
		state.mode = 'epon-10g-1g';
		state.data.oam0.ctc_identity_38 = '0';
		assert.equal(option.retain, true);
		assert.equal(option.formvalue('oam0'), 'ABCD');
	}
	assert.equal(get('oam', 'firmware_version').checkDepends('oam0'), true);
	assert.equal(get('oam', 'chipset_id').checkDepends('oam0'), true);
	state.data.oam0.ctc_identity_38 = '1';
	assert.equal(get('oam', 'chipset_id').checkDepends('oam0'), true);
	state.data.oam0.operator = 'ieee';
	assert.equal(toggle.checkDepends('oam0'), false);
	assert.equal(get('oam', 'chipset_id').checkDepends('oam0'), false);
});

test('mode changes reveal populated protocol forms without validating inactive credentials', async () => {
	const { api, state, get, cards } = setup();
	await api.render({});
	assert.equal(cards.oam.hidden.has('hidden'), true);
	assert.equal(get('omci', 'auth_mode').checkDepends('omci0'), true);
	assert.equal(get('oam', 'loid').checkDepends('oam0'), false);
	state.mode = 'epon-10g-10g';
	get('xpon', 'mode').onchange({}, 'line0', state.mode);
	assert.equal(cards.omci.hidden.has('hidden'), true);
	assert.equal(cards.oam.hidden.has('hidden'), false);
	assert.equal(get('omci', 'auth_mode').checkDepends('omci0'), false);
	assert.equal(get('oam', 'loid').checkDepends('oam0'), true);
	assert.equal(get('oam', 'loid').formvalue('oam0'), 'EPON-LOID');
	for (const name of ['omci', 'oam'])
		assert.ok(state.map.children.find(s => s.name === name).children.every(o => o.retain));
	state.data.line0.mode = state.mode;
	await state.map.renderContents();
	assert.equal(cards.omci.hidden.has('hidden'), true);
	assert.equal(get('xpon', 'serial_number').validate('line0', 'HWTC12345678'), true);
});

test('SN and Registration-ID retain their wire-format validation', async () => {
	const { api, get } = setup();
	await api.render({});
	const sn = get('xpon', 'serial_number');
	for (const value of ['', 'HWTC12345678', '4857544312345678'])
		assert.equal(sn.validate('line0', value), true);
	assert.notEqual(sn.validate('line0', 'HWTC123'), true);
	const registration = get('omci', 'registration_id');
	for (const value of ['none', 'text:123456', 'a'.repeat(72), 'hex:' + 'a'.repeat(72)])
		assert.equal(registration.validate('omci0', value), true);
	for (const value of ['hex:1234', 'a'.repeat(37), '中文'])
		assert.notEqual(registration.validate('omci0', value), true);
});

test('identity limits accept wire boundaries and reject overlong and non-ASCII values', async () => {
	const { api, get } = setup();
	await api.render({});
	for (const [section, name, maximum, minimum] of [
		['omci', 'vendor_id', 4, 4], ['omci', 'equipment_id', 20, 1],
		['omci', 'hardware_version', 14, 1], ['omci', 'software_version', 14, 1],
		['omci', 'loid', 24, 1], ['omci', 'loid_password', 12, 1],
		['oam', 'vendor_id', 4, 4], ['oam', 'model', 4, 4],
		['oam', 'software_version', 16, 1], ['oam', 'hardware_version', 8, 1],
		['oam', 'firmware_version', 127, 1],
		['oam', 'loid', 24, 1], ['oam', 'loid_password', 12, 1]
	]) {
		const option = get(section, name);
		assert.equal(option.validate(section + '0', 'A'.repeat(maximum)), true, section + '.' + name);
		assert.equal(option.validate(section + '0', 'A'.repeat(minimum)), true);
		assert.notEqual(option.validate(section + '0', 'A'.repeat(maximum + 1)), true);
		assert.notEqual(option.validate(section + '0', '中文'), true);
		if (minimum > 1) assert.notEqual(option.validate(section + '0', 'A'), true);
		assert.equal(option.maxlength, maximum);
		const node = await option.renderWidget(section + '0', 0, 'A'.repeat(maximum + 1));
		assert.equal(node.input.attrs.maxlength, maximum);
		assert.equal(node.input.value.length, maximum + 1, 'saved values must never be silently truncated');
	}
	assert.equal(get('xpon', 'serial_number').maxlength, 16);
	assert.equal(get('omci', 'registration_id').maxlength, 76);
	assert.equal(get('omci', 'registration_id').validate('omci0', 'text:' + 'A'.repeat(36)), true);
	assert.equal(get('omci', 'registration_id').validate('omci0', 'hex:' + 'A'.repeat(72)), true);
});

test('flash serial limits follow the board layout without confusing encoded sizes', async () => {
	const { api, get } = setup();
	await api.render({ identity: { layout: { targets: { factory: { fields: {
		device_sn: { encoding: 'serial-text', size: 32 },
		pon_sn: { kind: 'pon-sn', encoding: 'pon-binary8', size: 8 },
		pon_mac: { kind: 'mac', encoding: 'mac-binary6', size: 6 }
	} } } } } });
	const serial = get('pon_identity', '_identity_factory_device_sn');
	assert.equal(serial.maxlength, 32);
	assert.equal(serial.validate('board', 'A'.repeat(32)), true);
	assert.notEqual(serial.validate('board', 'A'.repeat(33)), true);
	const pon = get('pon_identity', '_identity_factory_pon_sn');
	assert.equal(pon.maxlength, 16);
	assert.equal(pon.validate('board', 'HWTC12345678'), true);
	assert.equal(pon.validate('board', '4857544312345678'), true);
	const mac = get('pon_identity', '_identity_factory_pon_mac');
	assert.equal(mac.maxlength, 17);
	assert.equal(mac.validate('board', '00:11:22:33:44:55'), true);
	assert.equal(mac.validate('board', '001122334455'), true);
});

test('switching EPON to driver default activates OMCI validation before saving', async () => {
	const { api, state, get, cards } = setup('epon-1g');
	await api.render({});
	state.mode = '';
	get('xpon', 'mode').onchange({}, 'line0', '');
	assert.equal(cards.omci.hidden.has('hidden'), false);
	assert.equal(cards.oam.hidden.has('hidden'), true);
	assert.equal(get('omci', 'auth_mode').checkDepends('omci0'), true);
	assert.equal(get('oam', 'loid').checkDepends('oam0'), false);
	await state.map.renderContents();
	assert.equal(cards.omci.hidden.has('hidden'), false);
	assert.equal(cards.oam.hidden.has('hidden'), true);
});

test('synthetic board fields never write fake UCI sections', async () => {
	const { api, get } = setup();
	await api.render({ identity: { layout: { targets: { factory: {
		fields: { pon_sn: { kind: 'pon-sn' } } } } },
		data: { factory: { pon_sn: 'HWTC12345678' } } } });
	const field = get('pon_identity', '_identity_factory_pon_sn');
	assert.equal(field.write('board', 'ZTEG12345678'), undefined);
	assert.equal(field.remove('board'), undefined);
	assert.equal(field.cfgvalue(), 'HWTC12345678');
});

test('invalid flash fields block UCI save; flash-only save avoids empty UCI apply', async () => {
	const { api, state } = setup();
	await api.render({});
	api.collectIdentityChanges = () => ({ failure: 'Invalid serial' });
	await api.savePage(true);
	assert.equal(state.saves, 0);
	api.collectIdentityChanges = () => ({ pending: [] });
	api.writeIdentityChanges = async () => true;
	api.refreshIdentityInputs = async () => {};
	await api.savePage(true);
	assert.equal(state.saves, 1);
	assert.equal(state.applies, 0);
	state.changes = { pon: [['set', 'line0', 'serial_number', 'ZTEG12345678']] };
	await api.savePage(true);
	assert.equal(state.applies, 1);
});

test('read-only users can view both identity sources', async () => {
	const { api, state } = setup('epon-1g', false);
	await api.render({});
	assert.equal(state.map.readonly, true);
	assert.equal(api.readonly, true);
	assert.equal(state.writes.length, 0);
});

test('legacy modules resolve to the same editor', () => {
	const identity = {};
	for (const name of ['hardware', 'config']) {
		const alias = readFileSync(join(base, name + '.js'), 'utf8');
		assert.equal(new Function('identity', alias)(identity), identity);
	}
	const menu = JSON.parse(readFileSync(join(__dirname,
		'../root/usr/share/luci/menu.d/luci-app-onu.json'), 'utf8'));
	assert.equal(menu['admin/onu/identity'].title, 'Identity settings');
	for (const name of ['hardware', 'config']) {
		assert.equal(menu['admin/onu/' + name].title, undefined);
		assert.equal(menu['admin/onu/' + name].action.path, 'admin/onu/identity');
	}
});

test('restored pre-auth_mode credentials and ONU type keep their original meaning', async () => {
	const { api, state, get } = setup('');
	delete state.data.omci0.auth_mode;
	delete state.data.omci0.registration_id;
	state.data.line0.registration_id = 'legacy-registration';
	state.data.line0.onu_capa = '0';
	await api.render({});
	assert.equal(get('xpon', 'mode').default, '');
	assert.equal(get('xpon', 'mode').rmempty, true);
	assert.ok(get('xpon', 'mode').values.includes(''));
	assert.equal(get('xpon', 'onu_type').cfgvalue('line0'), '0');
	assert.equal(get('omci', 'auth_mode').cfgvalue('omci0'), 'password');
	assert.equal(get('omci', 'registration_id').cfgvalue('omci0'), 'legacy-registration');
	state.data.omci0.loid = 'legacy-loid';
	assert.equal(get('omci', 'auth_mode').cfgvalue('omci0'), 'loid');
	state.data.omci0.auth_mode = 'password';
	state.data.omci0.registration_id = 'none';
	state.data.line0.onu_type = '2';
	assert.equal(get('omci', 'auth_mode').cfgvalue('omci0'), 'password');
	assert.equal(get('omci', 'registration_id').cfgvalue('omci0'), 'none');
	assert.equal(get('xpon', 'onu_type').cfgvalue('line0'), '2');
	get('omci', 'registration_id').remove('omci0');
	assert.equal(state.data.line0.registration_id, undefined);
	assert.equal(get('omci', 'registration_id').cfgvalue('omci0'), '');
	state.data.line0.registration_id = 'stale';
	get('omci', 'registration_id').write('omci0', 'new-password');
	assert.equal(state.data.line0.registration_id, undefined);
	assert.equal(state.data.omci0.registration_id, 'new-password');
});
