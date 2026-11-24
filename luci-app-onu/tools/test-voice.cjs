// SPDX-License-Identifier: Apache-2.0
'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const source = readFileSync(join(__dirname, '../htdocs/luci-static/resources/view/onu/voice.js'), 'utf8');
const onuFields = new Function('baseclass', readFileSync(join(__dirname,
	'../htdocs/luci-static/resources/view/onu/fields.js'), 'utf8'))({ extend: v => v });

function setup() {
	const options = new Map();
	const node = { querySelector: () => null, classList: { add() {} } };
	class FormMap {
		section(type, name) {
			const section = {
				tab() {},
				option(type, key) {
					const option = { value() {}, depends() {}, formvalue() { return this.default; } };
					options.set(name + '.' + key, option);
					return option;
				},
				taboption(tab, type, key) { return this.option(type, key); }
			};
			return section;
		}
		render() { return Promise.resolve(node); }
	}
	const context = vm.createContext({
		_: s => s,
		onuFields,
		form: { Map: FormMap },
		view: { extend: v => v },
		L: { hasViewPermission: () => true },
		document: { querySelector: () => ({}) },
		uci: { get: () => undefined }
	});
	vm.runInContext('String.prototype.format = function(value) { return this.replace(/%d/g, value); };', context);
	const api = vm.runInContext('(function() {\n' + source
		.replace('return view.extend({', 'return { sectionCard, toggleProtocolSections, view: view.extend({')
		.replace(/\}\);\s*$/, '}) };') + '\n})()', context);
	return { api, options };
}

function card() {
	const classes = new Set();
	return { classList: { add: c => classes.add(c), remove: c => classes.delete(c) }, classes };
}

test('protocol changes hide complete cards when LuCI puts the id on the inner node', () => {
	const { api } = setup();
	const cards = Object.fromEntries(['h248', 'sip', 'config', 'digitmap', 'codec'].map(name => [name, card()]));
	const root = {
		querySelector(selector) {
			const name = selector.replace('#cbi-onu-voice-', '');
			return cards[name] ? { closest: () => cards[name] } : null;
		}
	};
	let protocol = 'h248', mode = 'route';
	const protocolOption = { formvalue: () => protocol };
	const modeOption = { formvalue: () => mode };
	api.toggleProtocolSections(root, protocolOption, modeOption);
	assert.equal(cards.h248.classes.has('hidden'), false);
	assert.equal(cards.sip.classes.has('hidden'), true);
	protocol = 'ims_sip';
	protocolOption.onchange();
	assert.equal(cards.h248.classes.has('hidden'), true);
	assert.equal(cards.sip.classes.has('hidden'), false);
	mode = 'bridge';
	modeOption.onchange();
	for (const section of Object.values(cards))
		assert.equal(section.classes.has('hidden'), true);
});

test('voice form defaults match the packaged configuration without inventing ISP values', async () => {
	const { api, options } = setup();
	await api.view.render([]);
	const config = readFileSync(join(__dirname, '../root/etc/config/onu-voice'), 'utf8');
	let section;
	for (const line of config.split('\n')) {
		const heading = line.match(/^config \S+ '([^']+)'/);
		if (heading) section = heading[1];
		const entry = line.match(/^\s+option (\S+) '([^']*)'/);
		if (!entry) continue;
		const key = section + '.' + entry[1];
		const option = options.get(key);
		if (option && option.default !== undefined)
			assert.equal(option.default, entry[2], key);
	}
	for (const key of ['vlan_id', 'ipaddr', 'netmask', 'gateway', 'dns'])
		assert.equal(options.get('network.' + key).default, undefined, key);
	assert.equal(options.get('network.vlan_id').placeholder, '1–4094');
	assert.equal(options.get('h248.primary_port').default, '2944');
	assert.equal(options.get('sip.register_port').default, '5060');
	for (const name of ['h248.domain', 'h248.rtp_prefix']) {
		assert.equal(options.get(name).maxlength, 64);
		assert.equal(options.get(name).datatype, 'maxlength(64)');
		assert.equal(options.get(name).description, 'Up to 64 characters.');
	}
});
