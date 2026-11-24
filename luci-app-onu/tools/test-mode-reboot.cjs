// Run with: node --test tools/test-mode-reboot.cjs
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const source = readFileSync(process.env.PON_MODE_SOURCE ||
	join(__dirname, '../htdocs/luci-static/resources/view/onu/mode.js'), 'utf8');

if (!String.prototype.format)
	Object.defineProperty(String.prototype, 'format', {
		value: function(value) { return this.replace('%d', value); }
	});

function setup() {
	const state = { changes: {}, modals: [], notices: [], rebootCalls: 0, reconnects: 0,
		permission: true, result: 0, hidden: 0, sections: [], snapshot: null };
	const E = (tag, attrs, children) => {
		const node = { tag, attrs: attrs || {}, children: children || [] };
		/* LuCI uses setAttribute(): even disabled="false" disables a button.
		 * Only null/undefined omit the attribute. Native clicks ignore it. */
		node.disabled = node.attrs.disabled != null;
		node.click = () => node.disabled ? undefined : node.attrs.click?.({ currentTarget: node });
		return node;
	};
	const ui = {
		showModal: (title, children) => state.modals.push({ title, children }),
		hideModal: () => state.hidden++,
		awaitReconnect: () => state.reconnects++,
		addNotification: (title, body) => state.notices.push(body.children),
		createHandlerFn: (context, fn) => fn.bind(context)
	};
	const rpc = { declare: spec => {
		assert.equal(spec.object, 'system');
		assert.equal(spec.method, 'reboot');
		return async () => {
			state.rebootCalls++;
			if (state.failure) throw state.failure;
			return state.result;
		};
	} };
	const uci = { changes: async () => {
		if (state.changesFailure) throw state.changesFailure;
		return state.changes;
	}, sections: () => state.sections };
	const L = { hasViewPermission: () => state.permission, toArray: value => value || [],
		resolveDefault: (promise, fallback) => Promise.resolve(promise).catch(() => fallback) };
	const fs = { exec_direct: async () => {
		if (state.statusFailure) throw new Error('status unavailable');
		return JSON.stringify(state.snapshot);
	} };
	const document = { querySelector: selector => {
		assert.equal(selector, '.cbi-map [data-changed="true"]');
		return state.dirty ? {} : null;
	} };
	const api = new Function('baseclass', 'fs', 'rpc', 'uci', 'ui', 'L', 'E', '_', 'document', source)(
		{ extend: value => value }, fs, rpc, uci, ui, L, E, text => text, document);
	return { state, api };
}

function button(state, text) {
	const modal = state.modals.at(-1);
	const find = nodes => {
		for (const node of nodes) {
			if (node && node.tag === 'button' && node.children === text) return node;
			if (node && Array.isArray(node.children)) {
				const found = find(node.children);
				if (found) return found;
			}
		}
	};
	return find(modal.children);
}

test('both settings views use the shared six-mode selector', () => {
	const { api } = setup();
	const values = [];
	const option = { value: (name, label) => values.push([name, label]) };
	api.configureModeOption(option);
	assert.deepEqual(values.map(entry => entry[0]),
		[ 'gpon', 'xgpon', 'xgspon', 'epon-1g', 'epon-10g-1g', 'epon-10g-10g' ]);
	assert.equal(option.default, 'xgpon');
	assert.equal(option.rmempty, false);
	assert.match(option.description, /system reboot/);
	for (const name of [ 'config', 'hardware' ]) {
		const viewSource = readFileSync(join(__dirname,
			'../htdocs/luci-static/resources/view/onu/' + name + '.js'), 'utf8');
		assert.match(viewSource, /ponMode\.configureModeOption\(o\)/);
	}
});

test('all six families require reboot only for a different hardware profile', () => {
	const { api } = setup();
	const modes = [ 'gpon', 'xgpon', 'xgspon', 'epon-1g', 'epon-10g-1g', 'epon-10g-10g' ];
	for (const active of modes)
		for (const desired of modes)
			assert.equal(api.needsReboot({ active_mode: active }, desired), active !== desired);
});

test('stopped EBUSY line retains a pending change through its PCS profile', () => {
	const { api } = setup();
	assert.equal(api.needsReboot({ active_mode: 'none', mode_pending: false,
		pcs_profile_valid: true, pcs_profile: 'xgpon', last_start_error: -16 }, 'gpon'), true);
});

test('unknown or invalid hardware status does not claim reboot is required', () => {
	const { api } = setup();
	assert.equal(api.needsReboot({}, 'gpon'), false);
	assert.equal(api.needsReboot({ active_mode: 'none', pcs_profile: 'xgpon' }, 'gpon'), false);
	assert.equal(api.needsReboot({ active_mode: 'gpon' }, 'invalid'), false);
});

test('runtime-only mode request does not offer a reboot into an unsaved mode', () => {
	const { api } = setup();
	assert.equal(api.banner([{ section: { mode: '' }, line: {
		active_mode: 'xgpon', configured_mode: 'gpon', mode_pending: true } }]), null);
});

test('saved pending mode shows warning without rebooting', () => {
	const { api, state } = setup();
	const banner = api.banner([{ section: { mode: 'epon-1g' }, line: { active_mode: 'gpon' } }]);
	assert.equal(banner.attrs.role, 'status');
	assert.equal(banner.children.at(-1).disabled, false);
	assert.equal(state.rebootCalls, 0);
});

test('writable reboot button accepts a DOM-simulated click and opens confirmation', async () => {
	const { api, state } = setup();
	const banner = api.banner([{ section: { mode: 'gpon' }, line: { active_mode: 'xgpon' } }]);
	await banner.children.at(-1).click();
	assert.equal(state.modals.length, 1);
	assert.match(state.modals[0].title, /Reboot to apply/);
	assert.equal(state.rebootCalls, 0);
	await button(state, 'Reboot now').click();
	assert.equal(state.rebootCalls, 1);
	assert.equal(state.reconnects, 1);
});

test('read-only view disables reboot and cannot open confirmation', async () => {
	const { api, state } = setup();
	state.permission = false;
	const banner = api.banner([{ section: { mode: 'gpon' }, line: { active_mode: 'xgpon' } }]);
	assert.equal(banner.children.at(-1).disabled, true);
	await banner.children.at(-1).click();
	await api.confirmReboot();
	assert.equal(state.modals.length, 0);
	assert.equal(state.rebootCalls, 0);
});

test('staged changes in any UCI package block confirmation', async () => {
	const { api, state } = setup();
	state.changes = { network: [ [ 'set', 'lan', 'ipaddr', '192.168.2.1' ] ] };
	await api.confirmReboot();
	assert.equal(state.modals.length, 0);
	assert.equal(state.rebootCalls, 0);
	assert.match(state.notices[0], /Save and apply/);
});

test('failed pending-change check blocks reboot', async () => {
	const { api, state } = setup();
	state.changesFailure = new Error('UCI unavailable');
	await api.confirmReboot();
	assert.equal(state.rebootCalls, 0);
	assert.equal(state.modals.length, 0);
	assert.equal(state.notices[0], 'UCI unavailable');
});

test('unsubmitted form edits block confirmation before UCI has any changes', async () => {
	const { api, state } = setup();
	state.dirty = true;
	await api.confirmReboot();
	assert.equal(state.modals.length, 0);
	assert.equal(state.rebootCalls, 0);
	assert.match(state.notices[0], /Save and apply/);
});

test('reboot later closes confirmation without issuing RPC', async () => {
	const { api, state } = setup();
	await api.confirmReboot();
	assert.match(state.modals[0].title, /Reboot to apply/);
	button(state, 'Reboot later').attrs.click();
	assert.equal(state.hidden, 1);
	assert.equal(state.rebootCalls, 0);
});

test('confirmed reboot issues one RPC and waits for device reconnection', async () => {
	const { api, state } = setup();
	await api.confirmReboot();
	await button(state, 'Reboot now').attrs.click();
	assert.equal(state.rebootCalls, 1);
	assert.equal(state.reconnects, 1);
	assert.equal(state.modals.at(-1).title, 'Rebooting…');
});

test('changes staged after opening confirmation also block reboot', async () => {
	const { api, state } = setup();
	await api.confirmReboot();
	state.changes = { pon: [ [ 'set', 'line0', 'mode', 'gpon' ] ] };
	await button(state, 'Reboot now').attrs.click();
	assert.equal(state.rebootCalls, 0);
	assert.equal(state.reconnects, 0);
});

test('form edits made after opening confirmation also block reboot', async () => {
	const { api, state } = setup();
	await api.confirmReboot();
	state.dirty = true;
	await button(state, 'Reboot now').attrs.click();
	assert.equal(state.rebootCalls, 0);
	assert.equal(state.reconnects, 0);
});

test('RPC failure is reported without claiming reboot or waiting for reconnection', async () => {
	for (const failure of [ false, true ]) {
		const { api, state } = setup();
		if (failure) state.failure = new Error('RPC denied');
		else state.result = 1;
		await api.confirmReboot();
		await button(state, 'Reboot now').attrs.click();
		assert.equal(state.rebootCalls, 1);
		assert.equal(state.reconnects, 0);
		assert.equal(state.notices.length, 1);
		assert.equal(state.modals.length, 1);
	}
});

test('unavailable status leaves the form usable', async () => {
	const { api, state } = setup();
	state.sections = [ { device: 'pon0', mode: 'gpon' } ];
	state.statusFailure = true;
	const node = { children: [], insertBefore: () => assert.fail('unexpected warning') };
	assert.equal(await api.attach(node), node);
});
