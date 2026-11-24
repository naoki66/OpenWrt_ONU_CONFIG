// SPDX-License-Identifier: Apache-2.0

'use strict';
'require baseclass';
'require fs';
'require rpc';
'require uci';
'require ui';

var callReboot = rpc.declare({
	object: 'system',
	method: 'reboot',
	expect: { result: 0 }
});

var LINE_MODES = [
	// [ 'gpon', 'GPON 2.5G/1.25G' ],
	[ 'xgpon', 'XG-PON 10G/2.5G' ],
	[ 'xgspon', 'XGS-PON 10G/10G' ],
	// [ 'epon-1g', 'EPON 1G/1G' ],
	[ 'epon-10g-1g', '10G-EPON 10G/1G' ],
	[ 'epon-10g-10g', '10G-EPON 10G/10G' ]
];

function configureModeOption(option) {
	option.default = 'xgpon';
	option.rmempty = false;
	LINE_MODES.forEach(function(mode) {
		option.value(mode[0], _(mode[1]));
	});
	option.description = _('Choose the mode according to the carrier\'s requirements. Changing it requires a system reboot; restarting the PON interface is insufficient.');
}

function validMode(mode) {
	/* Retain existing low-speed profiles while their selector entries are disabled. */
	if (mode === 'gpon' || mode === 'epon-1g')
		return true;

	return LINE_MODES.some(function(entry) { return entry[0] === mode; });
}

function hardwareMode(line) {
	if (validMode(line.active_mode))
		return line.active_mode;

	/* A rejected cross-mode start clears active_mode and mode_pending, but
	 * the PCS still retains its original profile until the system reboots. */
	return line.pcs_profile_valid === true && validMode(line.pcs_profile) ? line.pcs_profile : null;
}

function needsReboot(line, desired) {
	var active = hardwareMode(line || {});

	return !!(active && validMode(desired) && active !== desired);
}

function hasChanges(changes) {
	return Object.keys(changes || {}).some(function(config) {
		return L.toArray(changes[config]).length > 0;
	});
}

function checkSaved() {
	/* Unsubmitted widgets do not appear in uci.changes() yet. */
	if (document.querySelector('.cbi-map [data-changed="true"]'))
		return Promise.reject(new Error(_('Save and apply all pending changes before rebooting. Saving alone does not apply the selected PON mode.')));

	return uci.changes().then(function(changes) {
		if (hasChanges(changes))
			throw new Error(_('Save and apply all pending changes before rebooting. Saving alone does not apply the selected PON mode.'));
	});
}

function reboot() {
	/* Check again after confirmation: another tab may have staged changes. */
	return checkSaved().then(function() {
		return callReboot();
	}).then(function(result) {
		if (result !== 0)
			throw new Error(_('The reboot command failed with code %d').format(result));

		ui.showModal(_('Rebooting…'), [
			E('p', { 'class': 'spinning' }, _('Waiting for device...'))
		]);
		ui.awaitReconnect();
	}).catch(function(error) {
		ui.addNotification(null, E('p', {}, error.message), 'danger');
	});
}

function confirmReboot() {
	if (!L.hasViewPermission())
		return Promise.resolve();

	return checkSaved().then(function() {
		ui.showModal(_('Reboot to apply PON mode?'), [
			E('p', {}, _('The device will reboot and temporarily disconnect management and network services. The saved PON mode will be used after startup.')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Reboot later')),
				' ',
				E('button', {
					'class': 'btn cbi-button-action important',
					'click': ui.createHandlerFn(null, reboot)
				}, _('Reboot now'))
			])
		]);
	}).catch(function(error) {
		ui.addNotification(null, E('p', {}, error.message), 'danger');
	});
}

function loadLines() {
	return Promise.all(uci.sections('pon', 'xpon').map(function(section) {
		if (!section.device)
			return { section: section, line: {} };

		return L.resolveDefault(fs.exec_direct('/usr/sbin/ponctl',
			[ '--device', section.device, 'status', '--json' ]), null).then(function(output) {
			try {
				var snapshot = JSON.parse(output);
				return { section: section, line: snapshot.schema_version === 1 ? snapshot.line || {} : {} };
			} catch (error) {
				return { section: section, line: {} };
			}
		});
	}));
}

function banner(items) {
	/* UCI is authoritative for what the next boot actually selects. A runtime
	 * ponctl request alone must not offer a reboot into an unsaved mode. */
	var pending = items.some(function(item) {
		return needsReboot(item.line, item.section.mode || 'xgpon');
	});

	if (!pending)
		return null;

	return E('div', { 'class': 'alert-message warning', 'role': 'status' }, [
		E('strong', {}, _('System reboot required')),
		E('p', {}, _('The selected PON mode differs from the current hardware mode. Save and apply the configuration, then reboot the device. Restarting the PON interface cannot change the line mode.')),
		E('button', {
			'class': 'btn cbi-button-action',
			'disabled': !L.hasViewPermission() || null,
			'click': ui.createHandlerFn(null, confirmReboot)
		}, _('Reboot to apply mode'))
	]);
}

return baseclass.extend({
	configureModeOption: configureModeOption,
	needsReboot: needsReboot,
	banner: banner,
	confirmReboot: confirmReboot,
	attach: function(node) {
		return loadLines().then(function(items) {
			var warning = banner(items);
			if (warning)
				node.insertBefore(warning, node.children[1] || null);
			return node;
		});
	}
});
