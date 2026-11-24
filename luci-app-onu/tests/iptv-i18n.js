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

console.log('IPTV Chinese UI: ' + count + ' translation uses passed');
