// SPDX-License-Identifier: Apache-2.0

'use strict';
'require dom';
'require fs';
'require poll';
'require uci';
'require view';
'require view.onu.mode as ponMode';

var STYLESHEET = 'view/onu/onu.css';
var STYLESHEET_REV = '20261125n';

/*
 * The PON views follow luci-theme-argon: cards, tables, buttons and the type
 * scale all come from the theme. Only the metric grid, the metric tiles and
 * the status dots are ours, and they are loaded from a single stylesheet once
 * per document.
 */
function ensureStylesheet() {
	var href;

	if (document.querySelector('link[data-onu-stylesheet]'))
		return;

	href = (typeof L.resource == 'function') ? L.resource(STYLESHEET) : null;

	if (!href)
		href = ((L.env && L.env.base_url) || '/luci-static/resources') + '/' + STYLESHEET;

	/* Same cache key in every PON view: bump it whenever onu.css changes. */
	document.head.appendChild(E('link', {
		'rel': 'stylesheet',
		'href': href + '?v=' + STYLESHEET_REV,
		'data-onu-stylesheet': ''
	}));
}

function isEponMode(mode) {
	return (mode || '').indexOf('epon-') === 0;
}

function modeLabel(mode) {
	switch (mode) {
	case 'gpon': return _('GPON 2.5G/1.25G');
	case 'xgpon': return _('XG-PON 10G/2.5G');
	case 'xgspon': return _('XGS-PON 10G/10G');
	case 'epon-1g': return _('EPON 1G/1G');
	case 'epon-10g-1g': return _('10G-EPON 10G/1G');
	case 'epon-10g-10g': return _('10G-EPON 10G/10G');
	case 'none': return _('Not active');
	default: return mode || _('Not active');
	}
}

function getLineModes(item) {
	var line = item.line || {};
	var configured = line.configured_mode || item.section.mode || '';
	var active = line.active_mode;

	if (active === 'none')
		active = '';

	return {
		configured: configured,
		active: active,
		shown: active || configured,
		pending: line.mode_pending === true || ponMode.needsReboot(line, configured)
	};
}

function displayBoolean(value) {
	if (value === true || value === 1 || value === '1')
		return _('Yes', 'PON status boolean');
	if (value === false || value === 0 || value === '0')
		return _('No', 'PON status boolean');
	return _('Unknown');
}

/*
 * The armed row answers "what is PLOAM sending". When the credential is
 * latched, print the value itself behind the yes/no answer so the operator can
 * compare it with what the OLT expects without opening another page.
 */
function armedRegistrationId(registration) {
	var configured = registration.registration_id_configured;
	var value = registration.registration_id;

	if (configured !== true || !value)
		return displayBoolean(configured);

	return E('span', {}, [ displayBoolean(true), ' — ', value ]);
}

/*
 * A module that neither drives nor receives light reports 0 uW, which the agent
 * converts to -40 dBm: that is the bottom of the scale, not a measurement, so
 * the tile says "Not ready" instead of printing a number that would read as a
 * reading far outside the normal range.
 */
function noLightReading(field, value) {
	if (field !== 'rx_power_dbm' && field !== 'tx_power_dbm')
		return false;

	return isFinite(value) && value <= -40;
}

/*
 * A measurement is carried by its number and only qualified by its unit, so
 * the unit is rendered smaller and muted next to the reading.
 */
function frontendReading(frontend, field, unit) {
	var value;

	if (frontend.error)
		return _('Read failed');
	if (!Object.prototype.hasOwnProperty.call(frontend, field))
		return _('Not supported');

	value = Number(frontend[field]);
	if (frontend[field] == null || frontend[field] === '' || !isFinite(value))
		return _('Unknown');

	if (noLightReading(field, value))
		return _('Not ready');

	/* One LTR atom: in RTL the bidi algorithm would otherwise move the minus
	   sign and the unit around the number once the reading sits inside a
	   .onu-state flex row. */
	return E('span', { 'class': 'onu-reading' }, [
		E('span', { 'class': 'onu-num' }, value.toFixed(2)),
		E('span', { 'class': 'onu-unit' }, unit)
	]);
}

function displayLifecycle(value) {
	switch (value) {
	case 'stopped': return _('Stopped');
	case 'wait-optical-signal': return _('Waiting for optical signal');
	case 'pma-configured': return _('PMA configured');
	case 'wait-line-sync': return _('Waiting for line synchronization');
	case 'protocol-activating': return _('Protocol activation in progress');
	case 'operational': return _('Operational');
	case 'error': return _('Error');
	default: return value || _('Unknown');
	}
}

function displayMpcpState(value) {
	switch (value) {
	case 'wait': return _('Waiting for discovery');
	case 'registering': return _('Waiting for Discovery Gate');
	case 'register-request': return _('Register Request sent');
	case 'register-pending': return _('Register received; ACK pending');
	case 'registered': return _('Registered');
	case 'denied': return _('Registration denied');
	default: return value || _('Unknown');
	}
}

/*
 * The seven ONU states are ITU-T protocol identifiers, so they print verbatim
 * in every locale: the tile reads "O5 — Operation" in English and in Chinese
 * alike. They are deliberately not wrapped in _(), which is what keeps a
 * translation catalog from turning them into prose.
 */
function displayOnuState(value) {
	switch (value) {
	case 'O1': return 'O1 — Initial';
	case 'O2': return 'O2 — Standby';
	case 'O3': return 'O3 — Serial-Number';
	case 'O4': return 'O4 — Ranging';
	case 'O5': return 'O5 — Operation';
	case 'O6': return 'O6 — POPUP';
	case 'O7': return 'O7 — Emergency-Stop';
	default: return value || _('Unknown');
	}
}

function displaySync(value) {
	if (value === 'not-applicable') return _('Not applicable');
	switch (value) {
	case 'hunt': return _('Hunt');
	case 'pre-sync': return _('Pre-sync');
	case 'in-sync': return _('Synchronized');
	case 're-sync': return _('Re-synchronizing');
	default: return value || _('Unknown');
	}
}

function displayAuthentication(value) {
	switch (value) {
	case 'not-requested': return _('OLT did not request authentication');
	case 'pending': return _('Pending');
	case 'not-reported': return _('Not reported');
	case 'not-authenticated': return _('Not authenticated');
	case 'accepted': return _('Accepted');
	case 'rejected': return _('Rejected');
	case 'loid-not-found': return _('LOID does not exist');
	case 'password-mismatch': return _('LOID exists, but the password is incorrect');
	case 'loid-conflict': return _('LOID is already authenticated by another ONU');
	case 'reserved-status': return _('Reserved authentication status');
	default: return value || _('Unknown');
	}
}

function displayBackendState(value) {
	switch (value) {
	case 'inactive': return _('PON line stopped');
	case 'waiting-for-gem': return _('Waiting for GEM configuration');
	case 'waiting-for-alloc-id': return _('Waiting for PLOAM Alloc-ID assignment');
	case 'alloc-id-timeout': return _('PLOAM did not assign the Alloc-IDs in time');
	case 'kernel-mapping-present': return _('Existing kernel mapping');
	case 'applied': return _('Applied');
	case 'multiple-gems-unsupported': return _('Multiple data paths require packet classification');
	case 'apply-failed': return _('Failed to apply mapping');
	case 'clear-failed': return _('Failed to clear mapping');
	default: return value || _('Unknown');
	}
}

function displayCtcDiscovery(value) {
	switch (value) {
	case 'passive-wait': return _('Waiting for CTC discovery');
	case 'version-offered': return _('CTC version offered');
	case 'operational': return _('Operational');
	default: return value || _('Unknown');
	}
}

function displayVlanMode(value) {
	switch (value) {
	case 0: return _('Transparent');
	case 1: return _('Tag');
	case 2: return _('Translation');
	case 3: return _('N:1 aggregation');
	case 4: return _('Trunk');
	default: return _('Not provisioned');
	}
}

function displayOmciVlanIds(values) {
	if (Array.isArray(values.vlan_ids) && values.vlan_ids.length > 0)
		return values.vlan_ids.join(', ');
	if (values.data_path_all_vlans === true)
		return _('Any VLAN (transparent)');
	return _('Not provisioned');
}

function multicastDownstreamTagName(value) {
	var labels = {
		0: _('Transparent'),
		1: _('Strip outer VLAN tag'),
		2: _('Add tag'),
		3: _('Replace TCI'),
		4: _('Replace VID'),
		5: _('Add tag from service package'),
		6: _('Replace TCI from service package'),
		7: _('Replace VID from service package')
	};

	return labels[value];
}

/*
 * Class 309 attribute 16 carries a VLAN only for the add and replace codes.
 * Carriers commonly provision the stripping code instead, which describes the
 * tag action and no VLAN at all, so the row has to say that the OLT did not
 * name a VLAN rather than leaving it looking unprovisioned.
 */
function displayMulticastVlanIds(values) {
	if (Array.isArray(values.multicast_vlan_ids) && values.multicast_vlan_ids.length > 0)
		return values.multicast_vlan_ids.join(', ');
	return notedValue(_('Not carried in OMCI'), _('OLT sets the tag action only'));
}

function displayMulticastTagAction(values) {
	if (Array.isArray(values.multicast_downstream_tag_controls)) {
		var labels = values.multicast_downstream_tag_controls
			.map(multicastDownstreamTagName)
			.filter(function(label) { return !!label; });

		if (labels.length > 0)
			return labels.join(', ');
	}
	return _('Not provisioned');
}

function displayIgmpUpstreamVlanIds(values) {
	if (Array.isArray(values.igmp_upstream_vlan_ids) && values.igmp_upstream_vlan_ids.length > 0)
		return values.igmp_upstream_vlan_ids.join(', ');
	if (Array.isArray(values.igmp_upstream_tag_controls) &&
	    values.igmp_upstream_tag_controls.indexOf(0) >= 0)
		return _('Unchanged');
	return _('Not provisioned');
}

function displayIgmpTagControl(values) {
	var labels = {
		0: _('Transparent'),
		1: _('Add tag'),
		2: _('Replace TCI'),
		3: _('Replace VID')
	};

	return Array.isArray(values.igmp_upstream_tag_controls) &&
		values.igmp_upstream_tag_controls.length > 0
		? values.igmp_upstream_tag_controls.map(function(value) {
			return labels[value] || String(value);
		}).join(', ')
		: _('Not provisioned');
}

function displayBroadcastKeys(values) {
	if (!values.enhanced_security)
		return _('Enhanced security disabled');
	return Array.isArray(values.broadcast_key_indexes) && values.broadcast_key_indexes.length > 0
		? _('Key index %s').format(values.broadcast_key_indexes.join(', ')) : _('Not provisioned');
}

/*
 * Severity is a visual reinforcement only. Each tile and row still prints the
 * state as text, so the page stays readable without colour.
 */
function lifecycleSeverity(value) {
	switch (value) {
	case 'operational': return 'ok';
	case 'error': return 'error';
	case 'wait-optical-signal':
	case 'pma-configured':
	case 'wait-line-sync':
	case 'protocol-activating': return 'pending';
	default: return '';
	}
}

function booleanSeverity(value) {
	if (value === true || value === 1 || value === '1')
		return 'ok';
	if (value === false || value === 0 || value === '0')
		return 'error';
	return '';
}

/* A false readiness flag is expected while the line is starting or stopped. */
function lineBooleanSeverity(value, line) {
	var severity = booleanSeverity(value);
	if (severity !== 'error')
		return severity;
	if (line.lifecycle === 'stopped')
		return '';
	return line.lifecycle === 'operational' || line.lifecycle === 'error' ? 'error' : 'pending';
}

function syncSeverity(value) {
	if (value === 'in-sync')
		return 'ok';
	return value === 'hunt' || value === 'pre-sync' || value === 're-sync' ? 'pending' : '';
}

function onuStateSeverity(value) {
	if (value === 'O5')
		return 'ok';
	if (value === 'O7')
		return 'error';
	return /^O[1-6]$/.test(value || '') || value === 'O2_3' ? 'pending' : '';
}

function mpcpSeverity(value) {
	if (value === 'registered')
		return 'ok';
	if (value === 'denied')
		return 'error';
	return [ 'wait', 'registering', 'register-request', 'register-pending' ].indexOf(value) >= 0 ?
		'pending' : '';
}

function authenticationSeverity(value) {
	switch (value) {
	case 'accepted': return 'ok';
	case 'pending':
	case 'not-reported':
	case 'not-requested': return 'pending';
	case 'not-authenticated':
	case 'rejected':
	case 'loid-not-found':
	case 'password-mismatch':
	case 'loid-conflict':
	case 'reserved-status': return 'error';
	default: return '';
	}
}

/*
 * Optical readings get the same three-level dot as the overview card
 * (luci-app-pon-status, view/status/include/29a_pon.js powerStatus()), so the
 * two pages can never disagree about one reading:
 *
 *   RX (dBm)  > -8 overload | -27..-8 normal | -29..-27 near the limit | < -29 fault
 *   TX (dBm)  > 5 overload  | 0.5..5 good    | -5..0.5 near the limit  | < -5 fault
 *
 * A failed module read is a fault in its own right. No light, or a field the
 * module does not report, gets no dot: there is nothing to grade, and the
 * "Optical signal detected" tile already says the line is dark.
 */
function opticalSeverity(frontend, line, field, kind) {
	var value;

	if (frontend.error)
		return 'error';

	if (!Object.prototype.hasOwnProperty.call(frontend, field) ||
	    frontend[field] == null || frontend[field] === '' ||
	    line.optical_signal === false || line.optical_signal === 0 ||
	    line.optical_signal === '0')
		return '';

	value = Number(frontend[field]);

	if (!isFinite(value))
		return '';

	if (kind === 'rx') {
		if (value > -8 || value < -29)
			return 'error';
		if (value < -27)
			return 'pending';
		return 'ok';
	}

	if (value > 5 || value < -5)
		return 'error';
	if (value < 0.5)
		return 'pending';
	return 'ok';
}

/*
 * Temperature has no counterpart on the overview card. Commercial optical
 * modules are rated for 0..70 degC; ten degrees of headroom separate "near
 * the limit" from "out of range". These are conservative warning lines, not
 * a module datasheet - change them if an industrial-grade module is fitted.
 */
function temperatureSeverity(frontend) {
	var value;

	if (frontend.error)
		return 'error';
	if (!Object.prototype.hasOwnProperty.call(frontend, 'temperature_celsius'))
		return '';
	if (frontend.temperature_celsius == null || frontend.temperature_celsius === '')
		return '';

	value = Number(frontend.temperature_celsius);

	if (!isFinite(value))
		return '';
	if (value >= 80 || value <= -20)
		return 'error';
	if (value >= 70 || value <= 0)
		return 'pending';
	return 'ok';
}

/*
 * The two identity tiles are not health states: their dot only says whether
 * the value has actually been reported. The text beside it is the answer
 * itself - a vendor code, or "Not reported" - so no extra label is needed.
 */
function reportedSeverity(value) {
	return (value != null && String(value).trim() !== '') ? 'ok' : 'pending';
}

function authModeSeverity(mode) {
	return authModeName(mode) ? 'ok' : 'pending';
}

/*
 * A number does not spell out its own condition. The dot is decorative
 * (aria-hidden), so the tile also carries a short plain-language reading in
 * its title; colour is never the only carrier of meaning.
 */
function measurementHint(frontend, severity) {
	if (frontend.error)
		return _('Read failed');
	if (!severity)
		return '';

	switch (severity) {
	case 'ok': return _('Within the normal range');
	case 'pending': return _('Close to the alarm threshold');
	case 'error': return _('Outside the normal range');
	default: return '';
	}
}

/*
 * The agent resolves the mode to exactly one of the two names, including for a
 * configuration written before the option existed, so anything else is a value
 * this page does not understand rather than a third mode.
 */
function authModeName(mode) {
	switch (mode) {
	/* The same words head the authentication-result tile, in a different sense. */
	case 'loid': return _('LOID authentication', 'PON authentication mode');
	case 'password': return _('Password authentication', 'PON authentication mode');
	default: return null;
	}
}

/*
 * The protocol fold names the credential the agent actually presents, so the
 * value next to it is the one the OLT sees. A password-authenticated line has
 * no LOID to show, and its registration ID travels in PLOAM, not in the
 * protocol status - it is passed in from the line status instead.
 */
function credentialRow(values, registration) {
	var registrationId = registration ? registration.registration_id : null;
	var loid = values.loid;

	if (values.auth_mode === 'password') {
		return listRow(_('Registration-ID configured locally'),
			(registrationId && registrationId !== 'default-zero') ?
				(hexToText(registrationId) || registrationId) :
				_('Not configured'),
			credentialSeverity(values));
	}

	if (values.auth_mode === 'loid') {
		return listRow(_('LOID configured locally'),
			(loid === undefined) ? displayBoolean(values.loid_configured) :
				(loid ? loid : _('Not configured')),
			credentialSeverity(values));
	}

	/* An agent too old to report the mode: say what is known, nothing more. */
	return listRow(_('LOID configured locally'),
		displayBoolean(values.loid_configured), credentialSeverity(values));
}

function credentialSeverity(values) {
	/* Password authentication needs no LOID, however the config reads. */
	if (values.auth_mode === 'password')
		return '';

	/*
	 * The OLT was told there is a LOID to look up, so an empty one genuinely
	 * cannot be answered.
	 */
	if (values.ctc_loid_advertised)
		return values.loid_configured ? 'ok' : 'error';

	return values.loid_configured ? 'ok' : '';
}

/*
 * The result tile answers one question - did this line authenticate - and the
 * answer depends on the credential, so the tile follows the mode.
 *
 * LOID authentication is settled by the OLT: it looks the LOID up and writes
 * the outcome into the CTC LOID Authentication ME, which is what the tile
 * prints. An agent that does not offer that ME has no outcome to print, and
 * saying so beats sitting on "not reported", which reads as an authentication
 * that never completed. An agent too old to report the flag keeps the old
 * reading.
 *
 * In password mode, show PLOAM registration progress separately from the
 * advertised CTC LOID class, which carries no credentials in that mode.
 */
function loidAuthenticationAdvertised(values) {
	return values.ctc_loid_advertised !== false;
}

function passwordAuthentication(values) {
	return values.auth_mode === 'password';
}

function authenticationLabel(values) {
	return passwordAuthentication(values) ?
		_('PLOAM registration') :
		_('LOID authentication');
}

/*
 * Everything below O5 is an authentication that has not finished yet, and O7 is
 * one that came back refused: the OLT denied the serial number, so upstream
 * stays off until it enables the serial number again or the line is restarted.
 * O2_3 is kept only for older drivers, which reported O2 and O3 as that single
 * value; the current driver reports O3 and O6 separately while still sharing
 * the MAC's single ACTIVATION_ST encoding.
 */
function displayRegistrationResult(registration) {
	switch (registration ? registration.onu_state : null) {
	case 'O5': return 'O5';
	case 'O7': return _('Not authenticated');
	case 'O1':
	case 'O2':
	case 'O3':
	case 'O2_3':
	case 'O4':
	case 'O6': return _('Pending');
	default: return _('Unknown');
	}
}

function registrationResultSeverity(registration) {
	switch (registration ? registration.onu_state : null) {
	case 'O5': return 'ok';
	case 'O7': return 'error';
	case 'O1':
	case 'O2':
	case 'O3':
	case 'O2_3':
	case 'O4':
	case 'O6': return 'pending';
	default: return '';
	}
}

function displayAuthenticationResult(values, registration) {
	if (passwordAuthentication(values))
		return displayRegistrationResult(registration);

	if (loidAuthenticationAdvertised(values))
		return displayAuthentication(values.authentication_meaning);

	return _('Not applicable');
}

function authenticationResultSeverity(values, registration) {
	if (passwordAuthentication(values))
		return registrationResultSeverity(registration);

	if (loidAuthenticationAdvertised(values))
		return authenticationSeverity(values.authentication_meaning);

	return '';
}

function backendSeverity(value) {
	switch (value) {
	case 'applied': return 'ok';
	case 'inactive': return '';
	case 'alloc-id-timeout':
	case 'multiple-gems-unsupported':
	case 'apply-failed':
	case 'clear-failed': return 'error';
	default: return 'pending';
	}
}

function ctcSeverity(value) {
	if (value === 'operational')
		return 'ok';
	if (value === 'passive-wait' || value === 'version-offered')
		return 'pending';
	return '';
}

function loadProtocolStatus(section, unavailable, invalid) {
	return L.resolveDefault(
		fs.exec_direct('/usr/bin/pondctl', [ 'status', '--line', section.line ]), null
	).then(function(output) {
		if (output == null)
			return { section: section, values: {}, error: unavailable };
		try {
			return { section: section, values: JSON.parse(output), error: null };
		} catch (exception) {
			return { section: section, values: {}, error: invalid };
		}
	});
}

/* Normalize the vendor/text form and the driver's eight-byte hex serial. */
function serialToHex(value) {
	var text = String(value || '').trim();
	var vendor, serial;

	if (!text)
		return null;

	if (/^[0-9a-fA-F]{16}$/.test(text))
		return text.toUpperCase();

	if (/^[0-9a-zA-Z]{4}[0-9a-fA-F]{8}$/.test(text)) {
		vendor = text.substring(0, 4);
		serial = text.substring(4).toUpperCase();

		return Array.prototype.map.call(vendor, function(character) {
			return ('0' + character.charCodeAt(0).toString(16)).slice(-2);
		}).join('').toUpperCase() + serial;
	}

	return text;
}

/*
 * Identity fields (PON SN, Registration-ID) travel as fixed-width binary
 * and reach status as hex. Decode the valid bytes into text for the rows
 * that show a locally configured value.
 */
function hexToText(value) {
	var text = String(value || '').trim();
	var bytes = [];

	if (!text || text.length % 2 || !/^[0-9a-fA-F]+$/.test(text))
		return null;

	for (var i = 0; i < text.length; i += 2)
		bytes.push(parseInt(text.substring(i, i + 2), 16));

	/* Fixed-width fields are zero padded after their content. */
	while (bytes.length && bytes[bytes.length - 1] === 0)
		bytes.pop();

	if (!bytes.length || bytes.some(function(byte) {
		return byte < 0x20 || byte > 0x7e;
	}))
		return null;

	return String.fromCharCode.apply(null, bytes);
}

/*
 * The burned PON serial is one field of the board identity image, read on
 * demand. Every line reports the same board image, so one read serves the page;
 * the status view polls every three seconds and a failed read is retried on the
 * next poll instead of being cached.
 */
var boardSerialRequest = null;

function loadBoardSerial() {
	if (boardSerialRequest)
		return boardSerialRequest;

	boardSerialRequest = L.resolveDefault(fs.exec_direct('/usr/libexec/pon-board-identity', [ 'list' ]), null)
		.then(function(output) {
			var layout, targets;

			if (output == null)
				return null;

			try {
				layout = JSON.parse(output);
			} catch (exception) {
				return null;
			}

			targets = Object.keys((layout && layout.targets) || {});
			if (!targets.length)
				return null;

			return L.resolveDefault(fs.exec_direct('/usr/libexec/pon-board-identity',
				[ 'read', targets[0], 'pon_sn' ]), null);
		})
		.then(function(serial) {
			serial = serial ? String(serial).trim() : null;
			if (!serial)
				boardSerialRequest = null;
			return serial;
		});
}

function serialRow(item) {
	var override = item.section ? item.section.serial_number : null;
	var value = (override != null && override !== '') ? override : item.boardSerial;
	var active = String(item.activeSerial || '').trim();

	return [
		listRow(_('Configured PON SN'), value ? notedValue(value,
			(override != null && override !== '') ? _('UCI override') : _('board identity')) :
			_('Unknown')),
		listRow(_('Active PON SN (hex)'), /^[0-9a-fA-F]{16}$/.test(active) ?
			serialToHex(active) : (active === 'none' ? _('Not configured') : _('Unknown')))
	];
}

function loadStatus() {
	var lines = uci.sections('pon', 'xpon'),
		lineByName = {};

	lines.forEach(function(section) {
		lineByName[section['.name']] = section;
	});

	var lineJobs = lines.map(function(section) {
		var device = section.device || '';

		if (!device)
			return Promise.resolve({ section: section, line: {}, error: _('No device configured') });
		return Promise.all([
			L.resolveDefault(fs.exec_direct('/usr/sbin/ponctl',
				[ '--device', device, 'status', '--json' ]), null),
			/* The configured SN may be waiting for the next line start. */
			L.resolveDefault(fs.read('/sys/class/net/' + device + '/xpon/active_serial_number'), null)
		]).then(function(results) {
			var output = results[0];
			var snapshot;
			try {
				snapshot = JSON.parse(output);
				if (snapshot.schema_version !== 1 || !snapshot.line)
					throw new Error('status schema');
			} catch (error) {
				return { section: section, line: {},
					error: output == null ? _('Device unavailable') :
						_('Invalid status response') };
			}
			return {
				section: section,
				activeSerial: results[1],
				line: snapshot.line,
				frontend: snapshot.frontend,
				registration: snapshot.registration,
				datapath: snapshot.datapath,
				counters: snapshot.counters
			};
		});
	});

	return Promise.all([
		Promise.all(lineJobs),
			Promise.all(uci.sections('pon', 'omci').filter(function(section) {
				var line = lineByName[section.line], mode = line ? line.mode || '' : '';
				return mode.indexOf('epon-') !== 0;
			}).map(function(section) {
				return loadProtocolStatus(section,
					_('Unable to read OMCI status'), _('Invalid OMCI status response'));
			})),
			Promise.all(uci.sections('pon', 'oam').filter(function(section) {
				var line = lineByName[section.line], mode = line ? line.mode || '' : '';
				return mode.indexOf('epon-') === 0;
			}).map(function(section) {
				return loadProtocolStatus(section,
					_('Unable to read OAM status'), _('Invalid OAM status response'));
		})),
		loadBoardSerial()
	]).then(function(results) {
		results[0].forEach(function(item) {
			item.boardSerial = results[3];
		});

		return { lines: results[0], omci: results[1], oam: results[2] };
	});
}

function stateLabel(severity, text) {
	if (!severity)
		return E('span', { 'class': 'onu-state' }, text);

	return E('span', { 'class': 'onu-state' }, [
		E('span', { 'class': 'onu-dot', 'data-state': severity, 'aria-hidden': 'true' }),
		text
	]);
}

function badge(text) {
	return E('span', { 'class': 'ifacebadge' }, text);
}

/*
 * A value with a short qualifier behind it. The value stays the row's answer
 * and the qualifier only explains it, so the row still reads correctly when
 * the note is skipped.
 */
function notedValue(text, note) {
	if (!note)
		return text;

	return E('span', {}, [
		text,
		E('span', { 'class': 'onu-note' }, note)
	]);
}

function tileValue(value) {
	if (value == null || value === '')
		return _('Unknown');
	if (typeof value === 'object')
		return value;
	return String(value);
}

function metricTile(label, value, severity, hint) {
	var attrs = { 'class': 'onu-tile' };

	/* The tile carries the state so its edge can be tinted without a second
	   class; the dot stays decorative and the title spells the state out. */
	if (severity)
		attrs['data-state'] = severity;
	if (hint)
		attrs.title = hint;

	return E('dl', attrs, [
		E('dt', {}, label),
		E('dd', {}, stateLabel(severity, tileValue(value)))
	]);
}

function metricGrid(tiles) {
	return E('div', { 'class': 'onu-grid' }, tiles);
}

/* One label/value pair of a detail list. */
/*
 * A communication fault is not a reading. It gets its own banner above the
 * grid, so the tiles keep answering "what is the value" and never have to
 * double as an error message.
 */
function errorBanner(text) {
	return E('div', { 'class': 'onu-error-banner' }, [
		E('strong', {}, _('Read failed')),
		': ',
		text
	]);
}

/*
 * While the optical module does not answer, the power readings show a neutral
 * placeholder instead of a red "reading": the red belongs to the banner, not
 * to a number that does not exist.
 */
function readingTile(label, frontend, field, unit, severity) {
	if (frontend.error)
		return metricTile(label, '—');

	return metricTile(label, frontendReading(frontend, field, unit),
		severity, measurementHint(frontend, severity));
}

function listRow(label, value, severity) {
	return [
		E('dt', {}, label),
		E('dd', {}, stateLabel(severity, tileValue(value)))
	];
}

function listNodes(rows) {
	var nodes = [];

	rows.forEach(function(row) {
		nodes.push(row[0], row[1]);
	});

	return nodes;
}

/*
 * Line details and counters are label/value rows, not more tiles. A dozen
 * boxed tiles of short values read as a spreadsheet; rows keep the eye on the
 * values, give long strings room to wrap and let figures share a column start.
 */
function detailList(rows, flags) {
	var classes = [ 'onu-list' ];

	if (flags && flags.split)
		classes.push('onu-list--split');
	if (flags && flags.numeric)
		classes.push('onu-list--numeric');

	return E('dl', { 'class': classes.join(' ') }, listNodes(rows));
}

function detailGroup(group) {
	var list = detailList(group.rows, group);

	if (!group.title)
		return list;

	return E('div', {}, [
		E('h4', { 'class': 'onu-subhead' }, group.title),
		list
	]);
}

function detailFold(title, groups, instance) {
	var count = groups.reduce(function(total, group) {
		return total + group.rows.length;
	}, 0);

	return E('details', { 'class': 'onu-fold', 'data-onu-details': instance }, [
		E('summary', { 'data-onu-focus': instance }, [
			title,
			E('span', { 'class': 'onu-count' }, String(count))
		]),
		E('div', { 'class': 'onu-fold-body' }, groups.map(detailGroup))
	]);
}

function cardHeader(title, tags, icon) {
	return E('h3', icon ? { 'data-onu-icon': icon } : {}, [
		title,
		/* Argon floats .pull-right, so the tags stay on the header row. */
		E('span', { 'class': 'pull-right onu-tags' }, tags)
	]);
}

function modeRows(mode) {
	return [
		listRow(_('Current line mode'), modeLabel(mode.active)),
		listRow(_('Configured line mode'), modeLabel(mode.configured)),
		listRow(_('Configuration state'), mode.pending ? _('System reboot required') :
			(!mode.active ? _('Line stopped') : _('Applied')),
			mode.pending ? 'pending' : '')
	];
}

/*
 * The module's supply rail and the laser bias current are read from the same
 * optical-module page and answer one question together — whether the module is
 * powered and driven within spec — so they share a row instead of taking two.
 * They share the optical-module detail group rather than occupying tiles.
 */
function moduleSupplyRow(frontend) {
	var label = _('Module supply voltage / bias current');
	var readings = [];

	if (frontend.error)
		return listRow(label, _('Read failed'), 'error');

	[ [ 'voltage_volts', 'V' ], [ 'tx_bias_ma', 'mA' ] ].forEach(function(reading) {
		if (frontend[reading[0]] != null && frontend[reading[0]] !== '' &&
		    isFinite(Number(frontend[reading[0]])))
			readings.push(Number(frontend[reading[0]]).toFixed(2) + ' ' + reading[1]);
	});

	/* One LTR atom for the whole pair: under RTL the bidi algorithm otherwise
	   turns "3.30 V / 12.40 mA" into "V / 12.40 mA 3.30". */
	return listRow(label, readings.length
		? [ E('span', { 'class': 'onu-reading' }, readings.join(' / ')) ]
		: _('Not supported'));
}

/* Hardware readings and calibration share one group in both PON families. */
function frontendRows(frontend, line) {
	var rows = [
		listRow(_('Optical frontend temperature'),
			frontendReading(frontend, 'temperature_celsius', '°C'), temperatureSeverity(frontend)),
		moduleSupplyRow(frontend),
		listRow(_('Calibration state'), ({
			ready: _('Loaded'), missing: _('Missing'), invalid: _('Invalid format'),
			'not-required': _('Not required'), unknown: _('Unknown')
		})[frontend.calibration] || _('Unknown'),
			frontend.calibration === 'ready' ? 'ok' :
			(frontend.calibration === 'missing' || frontend.calibration === 'invalid' ?
				'error' : '')),
		listRow(_('Frontend TX gate enabled'), frontend.error ?
			_('Read failed') : displayBoolean(frontend.tx_gate_enabled),
			frontend.error ? 'error' : lineBooleanSeverity(frontend.tx_gate_enabled, line))
	];
	if (frontend.error)
		rows.push(listRow(_('Optical module read error'), frontend.error, 'error'));
	return rows;
}

function serviceState(line, registration, datapath, epon) {
	var severity = booleanSeverity(datapath.service_ready);
	var registered = epon ? registration.mpcp_state === 'registered' : registration.onu_state === 'O5';
	var registrationSeverity = epon ? mpcpSeverity(registration.mpcp_state) :
		onuStateSeverity(registration.onu_state);
	if (severity === 'ok')
		return [ 'ok', _('Ready') ];
	if (!severity)
		return [ '', _('Unknown') ];
	if (line.lifecycle === 'stopped')
		return [ '', _('Line stopped') ];
	if (line.lifecycle === 'error' || registrationSeverity === 'error')
		return [ 'error', _('Not ready') ];
	return [ 'pending', registered ? _('Waiting for service configuration') :
		(registrationSeverity ? _('Waiting for registration') : _('Not ready')) ];
}

function assignedIdentifier(valid, value) {
	if (valid === false)
		return _('Not assigned');
	return valid === true && value != null ? E('var', {}, String(value)) : _('Unknown');
}

function renderLine(item) {
	var line = item.line || {};
	var frontend = item.frontend || {};
	var registration = item.registration || {};
	var counters = item.counters || {};
	var datapath = item.datapath || {};
	var mode = getLineModes(item);
	var epon = isEponMode(mode.shown);
	var title = _('PON');
	var tags, tiles, rows, groups, identity, service;
	var rxSeverity, txSeverity, upstreamSeverity;

	if (item.error)
		return { mode: mode.shown, nodes: [ E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'data-onu-icon': 'radio-tower' }, title),
			errorBanner(item.error)
		]) ] };

	rxSeverity = opticalSeverity(frontend, line, 'rx_power_dbm', 'rx');
	txSeverity = opticalSeverity(frontend, line, 'tx_power_dbm', 'tx');
	upstreamSeverity = booleanSeverity(registration.upstream_tx_armed);
	service = serviceState(line, registration, datapath, epon);

	tags = [
		badge(modeLabel(mode.shown)),
		stateLabel(lifecycleSeverity(line.lifecycle), displayLifecycle(line.lifecycle))
	];

	tiles = [
		metricTile(_('Optical signal detected'), displayBoolean(line.optical_signal),
			lineBooleanSeverity(line.optical_signal, line)),
		metricTile(epon ? _('MPCP state') : _('ONU state'), epon ?
			displayMpcpState(registration.mpcp_state) : displayOnuState(registration.onu_state),
			line.lifecycle === 'stopped' ? '' : (epon ?
				mpcpSeverity(registration.mpcp_state) : onuStateSeverity(registration.onu_state))),
		metricTile(_('Service state'), service[1], service[0]),
		readingTile(_('Receive optical power'), frontend,
			'rx_power_dbm', 'dBm', rxSeverity),
		readingTile(_('Transmit optical power'), frontend,
			'tx_power_dbm', 'dBm', txSeverity),
		metricTile(_('Upstream transmitter'), upstreamSeverity ?
			(upstreamSeverity === 'ok' ? _('Ready') : _('Not ready')) : _('Unknown'),
			lineBooleanSeverity(registration.upstream_tx_armed, line))
	];

	rows = modeRows(mode).concat([
		listRow(_('Line state'), displayLifecycle(line.lifecycle), lifecycleSeverity(line.lifecycle)),
		listRow(_('PCS profile'), line.pcs_profile_valid === true ?
			modeLabel(line.pcs_profile) : (line.pcs_profile_valid === false ?
				_('Not configured') : _('Unknown')))
	]);
	groups = [ { title: _('Line configuration'), rows: rows, split: true } ];
	rows = [
		listRow(_('Receiver active'), displayBoolean(line.rx_active),
			lineBooleanSeverity(line.rx_active, line))
	];

	if (epon) {
		rows.push(listRow(_('PCS synchronized'), displayBoolean(line.pcs_sync),
			lineBooleanSeverity(line.pcs_sync, line)));
	} else {
		rows = rows.concat([
			listRow(_('PHY ready'), displayBoolean(line.phy_ready),
				lineBooleanSeverity(line.phy_ready, line)),
			listRow(mode.shown === 'gpon' ? _('GTC state') : _('XGTC state'),
				displaySync(line.xgtc_sync), line.lifecycle === 'stopped' ? '' : syncSeverity(line.xgtc_sync))
		]);
	}
	rows.push(listRow(epon ? _('LLID0 data path configured') : _('Kernel data path configured'),
		displayBoolean(datapath.data_path_configured),
		line.lifecycle !== 'error' && booleanSeverity(datapath.service_ready) === 'error' &&
			booleanSeverity(datapath.data_path_configured) === 'error' ? service[0] :
			lineBooleanSeverity(datapath.data_path_configured, line)));
	groups.push({ title: _('Link readiness'), rows: rows, split: true });

	identity = [ listRow(epon ? _('LLID0') : _('ONU-ID'), epon ?
		assignedIdentifier(registration.llid_valid, registration.llid) :
		assignedIdentifier(registration.onu_id_valid, registration.onu_id)) ]
		.concat(serialRow(item));
	identity.push(listRow(_('SN armed'), displayBoolean(registration.serial_configured),
		registration.serial_configured === true ? 'ok' : ''));
	if (Object.prototype.hasOwnProperty.call(registration, 'serial_pending_configured'))
		identity.push(listRow(_('SN configured for next start'),
			displayBoolean(registration.serial_pending_configured)));
	if (Object.prototype.hasOwnProperty.call(registration, 'serial_pending_reload'))
		identity.push(listRow(_('SN pending reload'), displayBoolean(registration.serial_pending_reload),
			registration.serial_pending_reload === true ? 'pending' : ''));
	if (!epon) {
		identity.push(listRow(_('Registration-ID armed'),
			armedRegistrationId(registration),
			registration.registration_id_configured === true ? 'ok' :
				(registration.registration_id_pending_configured === true ?
					'pending' : '')));
		if (Object.prototype.hasOwnProperty.call(registration, 'registration_id_pending_configured'))
			identity.push(listRow(_('Registration-ID configured for next start'),
				displayBoolean(registration.registration_id_pending_configured)));
		if (Object.prototype.hasOwnProperty.call(registration,
			'registration_id_pending_reload')) {
			identity.push(listRow(_('Registration-ID pending reload'),
				displayBoolean(registration.registration_id_pending_reload),
				registration.registration_id_pending_reload === true ?
					'pending' : ''));
		}
	}
	groups.push({ title: _('Registration identity'), rows: identity, split: true });
	groups.push({ title: _('Link events'), rows: [
		listRow(_('Last start error'), line.last_start_error === 0 ? _('None') : line.last_start_error,
			line.last_start_error ? 'error' : ''),
		listRow(_('Receiver activation count'), counters.rx_start_count),
		listRow(epon ? _('PCS synchronization losses') : _('Line synchronization losses'), counters.sync_losses),
		listRow(epon ? _('PCS recovery attempts') : _('Receiver recovery attempts'), counters.recoveries),
		listRow(_('Full PMA reinitializations'), counters.full_reinitializations)
	], numeric: true, split: true });
	groups.push(epon ?
		{ title: _('Registration handshake'), rows: [
			listRow(_('Discovery Gates received'), counters.discovery_gates),
			listRow(_('Register Request commands submitted'), counters.register_requests),
			listRow(_('Register messages received'), counters.register_messages),
			listRow(_('Register ACKs transmitted'), counters.register_acks),
			listRow(_('Register NACKs'), counters.register_nacks),
			listRow(_('MPCP timeouts'), counters.mpcp_timeouts),
			listRow(_('MAC error conditions'), counters.mac_errors)
		], numeric: true, split: true } :
		{ title: _('Frame counters'), rows: [
			listRow(_('Downstream transport frames'), counters.xgtc_rx),
			listRow(_('Downstream PLOAMd received'), counters.ploamd_rx),
			listRow(_('Downstream GEM frames'), counters.xgem_rx),
			listRow(_('Upstream bursts transmitted'), counters.upstream_bursts_tx),
			listRow(_('Upstream PLOAMu transmitted'), counters.ploamu_tx),
			listRow(_('Upstream GEM frames'), counters.xgem_tx)
		], numeric: true, split: true });
	groups.push({ title: _('Optical frontend'), rows: frontendRows(frontend, line), split: true });

	return { mode: mode.shown, nodes: [
		E('div', { 'class': 'cbi-section' }, [
			cardHeader(title, tags, 'radio-tower'),
			frontend.error ? errorBanner(
				_('The optical module did not answer. Power and temperature readings are unavailable.')) : '',
			metricGrid(tiles),
			detailFold(_('Line details'), groups,
				item.section['.name'] + '-counters')
		])
	] };
}

function renderOmci(item, registration) {
	var values = item.values;
	var title = _('OMCI');

	if (item.error)
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'data-onu-icon': 'settings-2' }, title),
			errorBanner(item.error)
		]);

	/*
	 * Everything on this card is what the line reported: the OMCI MIB or the
	 * PON line itself. Values the operator sets locally belong to the page that
	 * owns them, so nothing is read back from the configuration here.
	 */
	return E('div', { 'class': 'cbi-section' }, [
		cardHeader(title, [
			badge(_('OMCI')),
			stateLabel(booleanSeverity(values.channel_available),
				displayBoolean(values.channel_available))
		], 'settings-2'),
		metricGrid([
			metricTile(_('OMCI channel online'), displayBoolean(values.channel_available),
				booleanSeverity(values.channel_available)),
			metricTile(authenticationLabel(values),
				displayAuthenticationResult(values, registration),
				authenticationResultSeverity(values, registration)),
			metricTile(_('Data path state'), displayBackendState(values.backend_state),
				backendSeverity(values.backend_state)),
			/*
			 * What the line is configured against (authentication mode) and
			 * what the OLT reports about itself (vendor ID, version) stay on
			 * the headline row: an unanswered identity is worth seeing without
			 * opening the fold. The Alloc-ID / GEM-ID the OLT hands out only
			 * exist while the line is up, so they sit in the fold with the
			 * other line-derived values.
			 */
			metricTile(_('Authentication mode'),
				authModeName(values.auth_mode) || _('Not reported'),
				authModeSeverity(values.auth_mode)),
			metricTile(_('OLT vendor ID'), values.olt_vendor_id,
				reportedSeverity(values.olt_vendor_id)),
			metricTile(_('OLT version'), values.olt_version,
				reportedSeverity(values.olt_version))
		]),
		detailFold(_('Protocol details'), [ { title: null, rows: [
			listRow(_('Active Alloc-ID'), values.active_alloc_id),
			listRow(_('Active GEM-ID'), values.active_gem_id),
			credentialRow(values, registration),
			listRow(_('OLT equipment ID'), values.olt_equipment_id),
			/* The OLT version is a headline tile now, not a folded row. */
			listRow(_('OMCI VLAN IDs'), displayOmciVlanIds(values)),
			/*
			 * The multicast rows stay OMCI-only: the OLT's own tag action, and
			 * the VLAN it names when it names one. What it does not name is
			 * said out loud instead of being filled in from local config.
			 */
			listRow(_('Multicast downstream VLAN IDs'), displayMulticastVlanIds(values)),
			listRow(_('Multicast downstream tag action'), displayMulticastTagAction(values)),
			listRow(_('IGMP upstream tag action'), displayIgmpTagControl(values)),
			listRow(_('IGMP upstream VLAN IDs'), displayIgmpUpstreamVlanIds(values)),
			listRow(_('OLT broadcast keys'), displayBroadcastKeys(values)),
			listRow(_('Received OMCI messages'), values.rx_messages),
			listRow(_('OMCI parse errors'), values.parse_errors)
		], split: true } ], item.section['.name'] + '-omci')
	]);
}

function oamStage(values) {
	var carrier = booleanSeverity(values.channel_available);
	var ieee = booleanSeverity(values.ieee_discovery_completed);

	if (carrier !== 'ok')
		return carrier ? [ 'pending', _('Waiting for line readiness') ] : [ '', _('Unknown') ];
	if (ieee !== 'ok')
		return ieee ? [ 'pending', _('Waiting for IEEE OAM discovery') ] : [ '', _('Unknown') ];
	if (values.operator !== 'ctc')
		return [ 'ok', _('Operational') ];
	if (values.ctc_discovery_state !== 'operational')
		return [ ctcSeverity(values.ctc_discovery_state), displayCtcDiscovery(values.ctc_discovery_state) ];
	return [ authenticationSeverity(values.authentication_status),
		displayAuthentication(values.authentication_status) ];
}

function displayVlanIds(values) {
	if (Array.isArray(values.vlan_ids) && values.vlan_ids.length)
		return values.vlan_ids.join(', ');
	return values.vlan_mode == null ? _('Not provisioned') : _('No explicit VLAN IDs');
}

function renderOam(item) {
	var values = item.values;
	var title = _('EPON OAM');
	var ctc = values.operator === 'ctc';
	var tiles, rows, tags, stage;
	var instance = item.section['.name'] + '-oam';
	var carrier = booleanSeverity(values.channel_available);
	var ieee = booleanSeverity(values.ieee_discovery_completed);

	if (item.error)
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'data-onu-icon': 'settings-2' }, title),
			errorBanner(item.error)
		]);

	stage = oamStage(values);
	tags = [ badge(ctc ? _('CTC (China Telecom)') : _('IEEE 802.3ah')),
		stateLabel(stage[0], stage[1]) ];

	tiles = [
		metricTile(_('OAM carrier state'), carrier === 'ok' ? _('Ready') :
			(carrier ? _('Not ready') : _('Unknown')), carrier ?
			(carrier === 'ok' ? 'ok' : 'pending') : ''),
		metricTile(_('IEEE OAM discovery'), ieee === 'ok' ? _('Completed') :
			(ieee ? (carrier === 'ok' ? _('Waiting for discovery') :
				_('Waiting for line readiness')) : _('Unknown')),
			ieee ? (ieee === 'ok' ? 'ok' : 'pending') : ''),
		metricTile(_('CTC discovery'), ctc ?
			displayCtcDiscovery(values.ctc_discovery_state) : _('Not applicable'),
			ctc ? ctcSeverity(values.ctc_discovery_state) : ''),
		metricTile(_('LOID authentication'), ctc ?
			displayAuthentication(values.authentication_status) : _('Not applicable'),
			ctc ? authenticationSeverity(values.authentication_status) : ''),
		metricTile(_('Negotiated CTC version'), ctc ? (values.ctc_version == null ?
			_('Not negotiated') : '0x' + Number(values.ctc_version).toString(16)) :
			_('Not applicable'), ctc ? (values.ctc_version == null ? 'pending' : 'ok') : ''),
		metricTile(_('OAM messages RX / TX'), _('%s / %s').format(
			values.rx_messages == null ? '—' : values.rx_messages,
			values.tx_messages == null ? '—' : values.tx_messages))
	];

	rows = [
		listRow(_('Configured OAM profile'), ctc ?
			_('CTC (China Telecom)') : _('IEEE 802.3ah')),
		/* This is the credential actually presented by the OAM agent. */
		listRow(_('LOID configured locally'),
			(values.loid === undefined) ? displayBoolean(values.loid_configured) :
				(values.loid ? values.loid : _('Not configured')),
			values.loid_configured ? 'ok' : ''),
		listRow(_('Last CTC VLAN object'), ctc ? (values.vlan_object == null ?
			_('Not provisioned') : values.vlan_object) : _('Not applicable')),
		listRow(_('Last CTC VLAN mode'), ctc ? displayVlanMode(values.vlan_mode) : _('Not applicable')),
		listRow(_('CTC VLAN IDs'), ctc ? displayVlanIds(values) : _('Not applicable')),
		listRow(_('OAM parse errors'), values.parse_errors)
	];
	if (ctc && values.authentication_status === 'rejected')
		rows.push(listRow(_('Authentication failure code'), values.authentication_failure == null ?
			_('Not reported') : '0x' + Number(values.authentication_failure).toString(16), 'error'));
	return E('div', { 'class': 'cbi-section' }, [
		cardHeader(title, tags, 'settings-2'),
		metricGrid(tiles),
		detailFold(_('Protocol details'), [ { title: null, rows: rows, split: true } ], instance)
	]);
}

function renderStatus(data) {
	var nodes = [];
	var warning = ponMode.banner(data.lines);
	var activeModes = {};
	var registrations = {};
	if (warning)
		nodes.push(warning);

	data.lines.forEach(function(item) {
		var rendered = renderLine(item);

		activeModes[item.section['.name']] = rendered.mode;
		/* Where a registration-ID authentication ends up, read by the OMCI card. */
		registrations[item.section['.name']] = item.registration || {};
		rendered.nodes.forEach(function(node) { nodes.push(node); });
	});
	data.omci.forEach(function(item) {
		if (!isEponMode(activeModes[item.section.line || '']))
			nodes.push(renderOmci(item, registrations[item.section.line || '']));
	});
	data.oam.forEach(function(item) {
		if (isEponMode(activeModes[item.section.line || '']))
			nodes.push(renderOam(item));
	});

	if (nodes.length === 0)
		nodes.push(E('p', {}, _('No PON instances are configured.')));
	return nodes;
}

return view.extend({
	load: function() {
		return uci.load('pon').then(loadStatus);
	},

	render: function(data) {
		var container = E('div', { 'id': 'pon-status' }, renderStatus(data));
		/* Kept outside the rebuilt container: the screen reader hears a fault
		 * only when the fault changes, not once every three seconds. */
		var live = E('div', {
			'class': 'visually-hidden', 'role': 'status', 'aria-live': 'polite'
		}, '');
		var lastFault = '';
		var root = E('div', { 'class': 'cbi-map' }, [
			E('h2', { 'data-onu-icon': 'activity' }, _('Status overview')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Live PON line status, optical readings and registration details reported by the ONU.')),
			live,
			container
		]);

		ensureStylesheet();

		poll.add(function() {
			/* This LuCI keeps polling a hidden tab; skip the round entirely. */
			if (document.hidden)
				return Promise.resolve();

			return loadStatus().then(function(status) {
				var opened = Object.create(null);
				var active = document.activeElement;
				var focusKey = (active && container.contains(active))
					? active.getAttribute('data-onu-focus') : null;
				var scrollX = window.scrollX;
				var scrollY = window.scrollY;
				var fault = [];

				/* Polling rebuilds the cards, so keep expanded groups open,
				 * the focus on its summary and the page where it was. */
				container.querySelectorAll('details[data-onu-details]').forEach(function(node) {
					if (node.open)
						opened[node.getAttribute('data-onu-details')] = true;
				});
				dom.content(container, renderStatus(status));
				container.querySelectorAll('details[data-onu-details]').forEach(function(node) {
					node.open = opened[node.getAttribute('data-onu-details')] === true;
				});

				if (focusKey) {
					var target = container.querySelector('summary[data-onu-focus="' + focusKey + '"]');
					if (target) {
						try { target.focus({ preventScroll: true }); }
						catch (e) { target.focus(); }
					}
				}
				window.scrollTo(scrollX, scrollY);

				status.lines.forEach(function(item) {
					if (item.error)
						fault.push(String(item.error));
					else if (item.frontend && item.frontend.error)
						fault.push(_('The optical module did not answer. Power and temperature readings are unavailable.'));
				});
				status.omci.concat(status.oam).forEach(function(item) {
					if (item.error)
						fault.push(String(item.error));
				});

				var summary = fault.join(' / ');
				if (summary !== lastFault) {
					live.textContent = summary;
					lastFault = summary;
				}
			});
		}, 3);
		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
