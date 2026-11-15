// SPDX-License-Identifier: Apache-2.0
//

'use strict';
'require baseclass';
'require fs';
'require rpc';
'require uci';

/*
 * PON status card for the status overview page.
 *
 * view/status/index.js scans view/status/include/ and renders every *.js file
 * it finds there, ordered by file name. This file is named 29a_pon.js so that
 * it sorts between 29_ports.js (port status) and 30_network.js (network),
 * which is where the card belongs. No patch to luci-mod-status is required.
 *
 * Data sources (Airoha PON userspace stack):
 *   uci pon                 xpon sections name the PON netdev of each line
 *   ponctl --json           line state and optical frontend readings
 *   ubus network.device     byte counters for the port rates (sysfs fallback)
 *
 * When no xpon section carries a device, the pon config is missing, or
 * ponctl is unavailable on every line, load() rejects and the overview page
 * hides the whole card - that is what keeps non-PON devices free of an empty
 * section.
 */

var PONCTL = '/usr/sbin/ponctl';

var prevRates = Object.create(null);
var useSysfs = Object.create(null);

var callDeviceStatus = rpc.declare({
	object: 'network.device',
	method: 'status',
	params: [ 'name' ]
});

document.addEventListener('visibilitychange', function() {
	// Do not average traffic across a pause or reuse an in-flight sample.
	if (document.hidden)
		prevRates = Object.create(null);
});

function canSample(rates) {
	return !document.hidden && rates === prevRates;
}

/*
 * Colors are never hardcoded on text: every value inherits the theme text
 * color (Argon: --text-color, light #525f7f / dark #ccc) and the heads use
 * the ifacebox-head pair (--iface-head-bg / --iface-head-text), exactly like
 * the network port cards in 29_ports.js. Secondary text is muted with
 * opacity instead of a fixed grey so it follows light/dark themes.
 */

var LIFECYCLE_LABEL = {
	'operational': _('Online'),
	'wait-optical-signal': _('No optical signal'),
	'wait-line-sync': _('Synchronizing'),
	'protocol-activating': _('Registering'),
	'pma-configured': _('PMA ready'),
	'stopped': _('Stopped'),
	'error': _('Fault')
};

var ONU_STATES = {
	'O1': { label: _('Initial state'), severity: 'muted' },
	'O2': { label: _('Standby state'), severity: 'muted' },
	'O3': { label: _('Serial number state'), severity: 'warning' },
	'O4': { label: _('Ranging state'), severity: 'warning' },
	'O5': { label: _('Operation state'), severity: 'success' },
	'O6': { label: _('POPUP state'), severity: 'warning' },
	'O7': { label: _('Emergency stop state'), severity: 'error' }
};

var BADGE_BG = {
	error: '#d9534f',
	warning: '#f0ad4e',
	success: '#5cb85c',
	muted: '#8a8a8a'
};

var WAVELENGTHS = {
	'gpon': [ '1310', '1490' ],
	'xgpon': [ '1270', '1577' ],
	'xgspon': [ '1270', '1577' ],
	'epon-1g': [ '1310', '1310' ],
	'epon-10g-1g': [ '1270', '1577' ],
	'epon-10g-10g': [ '1270', '1577' ]
};

function readFrontend(device) {
	return L.resolveDefault(fs.exec_direct(PONCTL,
		[ '--device', device, 'status', '--json' ]), null).then(function(output) {
		if (!output)
			return null;

		try {
			var snapshot = JSON.parse(output);

			if (snapshot.schema_version !== 1)
				throw new Error('unsupported schema');

			return {
				line: L.isObject(snapshot.line) ? snapshot.line : {},
				frontend: L.isObject(snapshot.frontend) ? snapshot.frontend : {},
				registration: L.isObject(snapshot.registration) ? snapshot.registration : {}
			};
		}
		catch (e) {
			return null;
		}
	});
}

function sampleSysfs(device) {
	var base = '/sys/class/net/' + device + '/statistics';

	return Promise.all([
		L.resolveDefault(fs.trimmed(base + '/rx_bytes'), null),
		L.resolveDefault(fs.trimmed(base + '/tx_bytes'), null)
	]).then(function(v) {
		var rx = parseInt(v[0]), tx = parseInt(v[1]);

		if (isNaN(rx) || isNaN(tx))
			return null;

		return { rx: rx, tx: tx, t: Date.now() };
	});
}

function sampleUbus(device) {
	return L.resolveDefault(callDeviceStatus(device), null).then(function(res) {
		var st = (L.isObject(res) && L.isObject(res.statistics)) ? res.statistics : null;
		var rx = (st != null) ? parseInt(st.rx_bytes) : NaN;
		var tx = (st != null) ? parseInt(st.tx_bytes) : NaN;

		if (isNaN(rx) || isNaN(tx))
			return null;

		return { rx: rx, tx: tx, t: Date.now() };
	});
}

function sampleNet(device, rates) {
	if (!canSample(rates))
		return Promise.resolve(null);

	if (useSysfs[device])
		return sampleSysfs(device);

	return sampleUbus(device).then(function(cur) {
		if (cur != null || !canSample(rates))
			return cur;

		return sampleSysfs(device).then(function(cur2) {
			if (cur2 != null)
				useSysfs[device] = true;

			return cur2;
		});
	});
}

function netRate(from, to) {
	var dt = (to.t - from.t) / 1000.0;

	if (dt <= 0 || to.rx < from.rx || to.tx < from.tx)
		return null;

	return {
		rx: (to.rx - from.rx) * 8 / 1048576 / dt,
		tx: (to.tx - from.tx) * 8 / 1048576 / dt
	};
}

function readRate(device, rates) {
	return sampleNet(device, rates).then(function(cur) {
		if (!canSample(rates))
			return null;

		if (cur == null) {
			delete rates[device];
			return { error: true };
		}

		var prev = rates[device];
		rates[device] = cur;

		if (prev != null) {
			var r = netRate(prev, cur);

			if (r != null)
				return r;
		}

		return new Promise(function(resolve) {
			window.setTimeout(resolve, 500);
		}).then(function() {
			return sampleNet(device, rates);
		}).then(function(cur2) {
			if (cur2 == null) {
				delete rates[device];
				return { error: true };
			}

			rates[device] = cur2;
			return netRate(cur, cur2);
		});
	});
}

function lineState(line) {
	var mode = (line && line.active_mode) || '';
	var lifecycle = (line && line.lifecycle) || '';
	var parts = [], fault = false, progress = false;

	if (lifecycle == 'operational' && mode && mode != 'none') {
		parts.push(LIFECYCLE_LABEL['operational']);
	}
	else {
		if (lifecycle == 'wait-optical-signal' || (line && line.optical_signal === false)) {
			parts.push(LIFECYCLE_LABEL['wait-optical-signal']);
			fault = true;
		}

		if (!mode || mode == 'none') {
			parts.push(_('Disconnected'));
			fault = true;
		}

		if (lifecycle == 'wait-line-sync' || lifecycle == 'protocol-activating' ||
		    lifecycle == 'pma-configured') {
			parts.push(LIFECYCLE_LABEL[lifecycle]);
			progress = true;
		}

		if (lifecycle == 'error') {
			parts.push(LIFECYCLE_LABEL['error']);
			fault = true;
		}

		if (lifecycle == 'stopped') {
			parts.push(LIFECYCLE_LABEL['stopped']);
		}

		if (!parts.length)
			parts.push(lifecycle || _('Unknown'));
	}

	return {
		text: parts.join(' / '),
		severity: fault ? 'error' : (progress ? 'warning' :
			(parts.length == 1 && parts[0] == LIFECYCLE_LABEL['operational']) ? 'success' : 'muted')
	};
}

/*
 * Port rate block: grey ifacebox-head strip, two rows for the upstream
 * and downstream rates. The ifacebox classes come from the theme
 * (luci-theme-argon cascade.css), so the block follows the light/dark
 * theme like the port status cards do.
 */
function ratePanel(rate) {
	var ok = (rate != null && !rate.error && rate.rx != null && rate.tx != null);

	function row(dir, arrow, value) {
		return E('div', { 'style': 'display: flex; align-items: baseline; gap: 6px; flex-wrap: nowrap; white-space: nowrap' }, [
			E('span', { 'style': 'font-size: 13px; opacity: 0.6' }, arrow),
			E('span', { 'style': 'font-size: 12px; opacity: 0.6' }, dir),
			E('strong', {
				'style': 'font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums'
			}, (value != null) ? value.toFixed(2) : '—'),
			E('span', { 'style': 'font-size: 10px; opacity: 0.6' }, 'Mibit/s')
		]);
	}

	return E('div', { 'class': 'ifacebox', 'style': 'flex: 0 0 auto; margin: 0' }, [
		E('div', {
			'class': 'ifacebox-head',
			'style': 'padding: 3px 10px; font-size: 12px; font-weight: 600'
		}, _('PON traffic')),
		E('div', {
			'class': 'ifacebox-body',
			'style': 'display: flex; flex-direction: column; gap: 6px; padding: 6px 10px'
		}, [
			row(_('Upstream'), '↑', ok ? rate.tx : null),
			row(_('Downstream'), '↓', ok ? rate.rx : null)
		])
	]);
}

/*
 * Optical power diagnostic panel, drawn after the reference design: the
 * live reading with a severity pill above a zone scale carrying a marker
 * at the current value. Zone boundaries follow the ONU power budget:
 *   RX (dBm): < -29 fault | -29..-27 warning | -27..-8 normal
 *             (-22..-12 is the ideal band) | > -8 overload
 *   TX (dBm): < +0.5 below the window | +0.5 to < +6 good
 *             | +6..+7 slightly high | > +7 overload
 */
var PWR_ZONE = {
	fault: '#f2b3b3',
	warn: '#f6d9a6',
	ok: '#bcd9a8',
	ideal: '#4e9a06',
	over: '#f2b3b3',
	good: '#79c47f'
};

var RX_ZONES = [
	{ from: -30, to: -29, color: PWR_ZONE.fault },
	{ from: -29, to: -27, color: PWR_ZONE.warn },
	{ from: -27, to: -22, color: PWR_ZONE.ok },
	{ from: -22, to: -12, color: PWR_ZONE.ideal },
	{ from: -12, to: -8, color: PWR_ZONE.ok },
	{ from: -8, to: -6, color: PWR_ZONE.over }
];
var RX_RANGE = { min: -30, max: -6 };
var RX_TICKS = [
	{ at: -30, label: '-30' },
	{ at: -25, label: '-25' },
	{ at: -12, label: '-12' },
	{ at: -8, label: '-8' }
];

var TX_HIGH = 6;
var TX_OVERLOAD = 7;
var TX_ZONES = [
	{ from: 0, to: 0.5, color: PWR_ZONE.warn },
	{ from: 0.5, to: TX_HIGH, color: PWR_ZONE.good },
	{ from: TX_HIGH, to: TX_OVERLOAD, color: PWR_ZONE.warn },
	{ from: TX_OVERLOAD, to: 8, color: PWR_ZONE.over }
];
var TX_RANGE = { min: 0, max: 8 };
var TX_TICKS = [
	{ at: 0, label: '0' },
	{ at: 0.5, label: '+0.5' },
	{ at: TX_HIGH, label: '+' + TX_HIGH },
	{ at: TX_OVERLOAD, label: '+' + TX_OVERLOAD },
	{ at: 8, label: '+8' }
];

function powerStatus(kind, value, hasSignal) {
	if (!hasSignal)
		return { text: _('No optical signal'), severity: 'muted' };

	if (value == null)
		return { text: _('Read failed'), severity: 'muted' };

	if (kind == 'rx') {
		if (value > -8)
			return { text: _('Saturation / overload'), severity: 'error' };
		if (value >= -12)
			return { text: _('Normal'), severity: 'success' };
		if (value >= -22)
			return { text: _('Ideal'), severity: 'success' };
		if (value >= -27)
			return { text: _('Normal'), severity: 'success' };
		if (value >= -29)
			return { text: _('Near threshold'), severity: 'warning' };
		return { text: _('Poor / fault'), severity: 'error' };
	}

	if (value > TX_OVERLOAD)
		return { text: _('Overload'), severity: 'error' };
	if (value >= TX_HIGH)
		return { text: _('Slightly high'), severity: 'warning' };
	if (value >= 0.5)
		return { text: _('Good'), severity: 'success' };
	if (value >= -5)
		return { text: _('Near threshold'), severity: 'warning' };
	return { text: _('Poor / fault'), severity: 'error' };
}

function powerPanel(kind, title, frontend, field, zones, range, ticks, hasSignal) {
	var value = null;

	if (frontend != null && !frontend.error && Object.prototype.hasOwnProperty.call(frontend, field))
		value = Number(frontend[field]);

	var status = powerStatus(kind, value, hasSignal);
	var showMarker = (value != null && hasSignal);
	var pct = showMarker
		? Math.max(0, Math.min(100, (value - range.min) / (range.max - range.min) * 100))
		: null;

	function tickNode(t) {
		var p = (t.at - range.min) / (range.max - range.min) * 100;
		var shift = 'translateX(-50%)';

		if (p < 10)
			shift = 'translateX(0)';
		else if (p > 90)
			shift = 'translateX(-100%)';

		return E('span', {
			'style': 'position: absolute; bottom: 0; left: ' + p.toFixed(2) + '%; transform: ' + shift + '; font-size: 9px; line-height: 1; opacity: 0.65; white-space: nowrap'
		}, t.label);
	}

	/*
	 * The bar must override the theme rule
	 * .network-status-table .ifacebox-body > div { gap: .5rem;
	 * flex-wrap: wrap }, otherwise the zone segments come apart.
	 */
	var bar = E('div', { 'style': 'position: relative; height: 9px; border-radius: 4px; overflow: hidden; display: flex; flex-wrap: nowrap; gap: 0' },
		zones.map(function(z) {
			return E('div', { 'style': 'flex: ' + (z.to - z.from) + ' 1 0; background: ' + z.color });
		}));

	var marks = ticks.map(tickNode);

	if (pct != null)
		marks.push(E('span', {
			'style': 'position: absolute; bottom: 6px; left: ' + pct.toFixed(2) + '%; transform: translateX(-50%); font-size: 13px; line-height: 1; color: #3465a4',
			'title': value.toFixed(2) + ' dBm'
		}, '▲'));

	return E('div', { 'class': 'ifacebox', 'style': 'flex: 1 1 220px; min-width: 200px; margin: 0' }, [
		E('div', {
			'class': 'ifacebox-head',
			'style': 'padding: 3px 10px; font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis'
		}, title),
		E('div', {
			'class': 'ifacebox-body',
			'style': 'display: flex; flex-direction: column; gap: 5px; padding: 6px 10px'
		}, [
			E('div', { 'style': 'display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; min-width: 0' }, [
				E('strong', {
					'style': 'font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap'
				}, (value != null) ? value.toFixed(2) + ' dBm' : '—'),
				E('span', {
					'style': 'flex: 0 0 auto; padding: 1px 9px; border-radius: 10px; font-size: 11px; white-space: nowrap; color: #ffffff; background: ' + BADGE_BG[status.severity]
				}, status.text)
			]),
			bar,
			E('div', { 'style': 'position: relative; height: 14px; flex-wrap: nowrap; gap: 0' }, marks)
		])
	]);
}
/*
 * Module supply voltage and TX bias current as one block, laid out like
 * the rate panel: voltage on the upper row, bias current on the lower row.
 */
function voltAmpPanel(frontend) {
	function row(label, field, unit, digits) {
		var value;

		if (frontend == null || frontend.error)
			value = _('Read failed');
		else if (!Object.prototype.hasOwnProperty.call(frontend, field))
			value = _('Not supported');
		else
			value = Number(frontend[field]).toFixed(digits) + ' ' + unit;

		return E('div', { 'style': 'display: flex; align-items: baseline; gap: 6px; flex-wrap: nowrap; white-space: nowrap' }, [
			E('span', { 'style': 'width: 7px; height: 7px; border-radius: 50%; background: currentColor; opacity: 0.45; flex: 0 0 auto; align-self: center' }),
			E('span', { 'style': 'font-size: 12px; opacity: 0.6' }, label),
			E('strong', {
				'style': 'font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums'
			}, value)
		]);
	}

	return E('div', { 'class': 'ifacebox', 'style': 'flex: 0 0 auto; margin: 0' }, [
		E('div', {
			'class': 'ifacebox-head',
			'style': 'display: flex; align-items: center; gap: 5px; padding: 3px 10px; font-size: 12px; font-weight: 600'
		}, [
			E('span', { 'style': 'width: 7px; height: 7px; border-radius: 50%; background: currentColor; opacity: 0.45; flex: 0 0 auto' }),
			_('Module voltage / current')
		]),
		E('div', {
			'class': 'ifacebox-body',
			'style': 'display: flex; flex-direction: column; gap: 6px; padding: 6px 10px'
		}, [
			row(_('Voltage'), 'voltage_volts', 'V', 4),
			row(_('Current'), 'tx_bias_ma', 'mA', 2)
		])
	]);
}

/*
 * Optical frontend temperature and the OMCI ONU lifecycle state as one
 * block: the temperature reading on the upper row, the colored O1-O7
 * badge (full state table as tooltip) on the lower row.
 */
function tempStatePanel(frontend, onu) {
	var value;

	if (frontend == null || frontend.error)
		value = _('Read failed');
	else if (!Object.prototype.hasOwnProperty.call(frontend, 'temperature_celsius'))
		value = _('Not supported');
	else
		value = Number(frontend.temperature_celsius).toFixed(2) + ' °C';

	return E('div', { 'class': 'ifacebox', 'style': 'flex: 0 0 auto; margin: 0' }, [
		E('div', {
			'class': 'ifacebox-head',
			'style': 'display: flex; align-items: center; gap: 5px; padding: 3px 10px; font-size: 12px; font-weight: 600'
		}, [
			E('span', { 'style': 'width: 7px; height: 7px; border-radius: 50%; background: currentColor; opacity: 0.45; flex: 0 0 auto' }),
			_('Temperature / status')
		]),
		E('div', {
			'class': 'ifacebox-body',
			'style': 'display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 6px 10px'
		}, [
			E('div', { 'style': 'font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap' }, value),
			onu ? onu : E('span', { 'style': 'font-size: 12px; opacity: 0.6' }, _('Unknown state'))
		])
	]);
}

/*
 * PON optical module icon with a UPC SC connector, drawn in the same
 * visual language as the luci-mod-status Ethernet port icons
 * (icons/port_up.svg / port_down.svg): 48x48 viewBox rendered at a 40px
 * footprint, metallic cage gradients, #888a85 outlines, round linecaps.
 * UPC (Ultra Physical Contact) is the flat-polish, blue-coded ferrule
 * used by PON SC ports, so the connector carries the UPC blue; XPON is
 * bidirectional over one fiber, so the green TX and blue RX beams both
 * leave that one port. Up: link LED plus both beams. Down: dimmed
 * module, dark port and amber LOS ticks like port_down. Inlined as a
 * data URI so the view stays a single file.
 */
var PON_ICON_SVG_UP =
	'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 48 48">' +
	'<defs>' +
	'<linearGradient id="mg" x1="0" y1="0" x2="0" y2="1">' +
	'<stop stop-color="#ffffff"/><stop offset="1" stop-color="#d3d7cf"/>' +
	'</linearGradient>' +
	'<linearGradient id="cg" x1="0" y1="0" x2="0" y2="1">' +
	'<stop stop-color="#d3d7cf"/><stop offset="1" stop-color="#babdb6"/>' +
	'</linearGradient>' +
	'</defs>' +
	'<rect x="6" y="27" width="36" height="14" rx="2.5" fill="url(#cg)" stroke="#888a85" stroke-width="1.4"/>' +
	'<rect x="10" y="34" width="28" height="3.5" rx="1.75" fill="#888a85" opacity="0.3"/>' +
	'<rect x="12" y="7" width="24" height="22" rx="2" fill="url(#mg)" stroke="#888a85" stroke-width="1.4"/>' +
	'<path d="M16 7.5V5a8 8 0 0 1 16 0v2.5" fill="none" stroke="#888a85" stroke-width="1.6" stroke-linecap="round"/>' +
	'<rect x="15.5" y="11.5" width="17" height="12" rx="2.5" fill="none" stroke="#0d76e0" stroke-width="1.6"/>' +
	'<rect x="17" y="13" width="13" height="9" rx="1.5" fill="#ffffff" stroke="#888a85" stroke-width="1.2"/>' +
	'<rect x="20" y="15.5" width="7" height="4" rx="1" fill="#0d76e0"/>' +
	'<circle cx="23.5" cy="17.5" r="0.9" fill="#cfe4f7"/>' +
	'<circle cx="33" cy="11" r="1.3" fill="#4e9a06"/>' +
	'<path d="M21 23 17.5 41" stroke="#4e9a06" stroke-width="2.8" stroke-linecap="round" fill="none"/>' +
	'<path d="M26 23 30.5 41" stroke="#3465a4" stroke-width="2.8" stroke-linecap="round" fill="none"/>' +
	'</svg>';

var PON_ICON_SVG_DOWN =
	'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 48 48">' +
	'<defs>' +
	'<linearGradient id="mg" x1="0" y1="0" x2="0" y2="1">' +
	'<stop stop-color="#ffffff"/><stop offset="1" stop-color="#d3d7cf"/>' +
	'</linearGradient>' +
	'<linearGradient id="cg" x1="0" y1="0" x2="0" y2="1">' +
	'<stop stop-color="#d3d7cf"/><stop offset="1" stop-color="#babdb6"/>' +
	'</linearGradient>' +
	'</defs>' +
	'<g opacity="0.72">' +
	'<rect x="6" y="27" width="36" height="14" rx="2.5" fill="url(#cg)" stroke="#888a85" stroke-width="1.4"/>' +
	'<rect x="10" y="34" width="28" height="3.5" rx="1.75" fill="#888a85" opacity="0.45"/>' +
	'<rect x="12" y="7" width="24" height="22" rx="2" fill="url(#mg)" stroke="#888a85" stroke-width="1.4"/>' +
	'<path d="M16 7.5V5a8 8 0 0 1 16 0v2.5" fill="none" stroke="#888a85" stroke-width="1.6" stroke-linecap="round"/>' +
	'<rect x="15.5" y="11.5" width="17" height="12" rx="2.5" fill="none" stroke="#8a8a8a" stroke-width="1.4"/>' +
	'<rect x="17" y="13" width="13" height="9" rx="1.5" fill="#888a85" stroke="#555753" stroke-width="1.2"/>' +
	'<rect x="20" y="15.5" width="7" height="4" rx="1" fill="#2e3436" opacity="0.6"/>' +
	'<circle cx="33" cy="11" r="1.3" fill="#8a8a8a"/>' +
	'</g>' +
	'<path d="M18 42v3M24 42v3M30 42v3" stroke="#edd400" stroke-width="1.8" stroke-linecap="round" fill="none"/>' +
	'</svg>';

function ponIcon(up) {
	return E('img', {
		'src': 'data:image/svg+xml,' + encodeURIComponent(up ? PON_ICON_SVG_UP : PON_ICON_SVG_DOWN),
		'style': 'flex: 0 0 auto'
	});
}

/*
 * The port status card (luci-mod-status 29_ports.js) draws every builtin
 * netdev with the generic Ethernet jack icon, so pon0 shows a copper port
 * even though it is an optical line. Swap that image for the optical module
 * icon at the same 40px footprint used in the PON card above, keeping the
 * solid/faded variant tied to carrier. The card is rebuilt on every overview
 * poll, so a document observer re-applies the swap instead of patching
 * luci-mod-status.
 */
function patchPortIcons() {
	var boxes = document.querySelectorAll('.ifacebox');

	for (var i = 0; i < boxes.length; i++) {
		var head = boxes[i].querySelector('.ifacebox-head');

		if (head == null || !/^pon\d+$/i.test(head.textContent.trim()))
			continue;

		var img = boxes[i].querySelector('.ifacebox-body img');
		var match = img ? /icons\/port_(up|down)\.svg/.exec(img.getAttribute('src') || '') : null;

		if (match == null)
			continue;

		img.setAttribute('src', 'data:image/svg+xml,' +
			encodeURIComponent(match[1] == 'up' ? PON_ICON_SVG_UP : PON_ICON_SVG_DOWN));
		img.setAttribute('width', '40');
		img.setAttribute('height', '40');
	}
}

if (typeof(document) != 'undefined' && typeof(MutationObserver) != 'undefined') {
	var portIconSweep = null;

	var portIconObserver = new MutationObserver(function() {
		if (portIconSweep != null)
			return;

		portIconSweep = window.requestAnimationFrame(function() {
			portIconSweep = null;
			patchPortIcons();
		});
	});

	portIconObserver.observe(document.body || document.documentElement, {
		'childList': true,
		'subtree': true
	});
}

/*
 * The optics figure: the PON module icon with the lifecycle badge
 * underneath it. The wavelengths live in the power panel titles, so no
 * separate chips are drawn here.
 */
function fiberGraphic(up, state) {
	return E('div', { 'style': 'flex: 0 0 auto; display: flex; flex-direction: column; align-items: center; gap: 6px' }, [
		ponIcon(up),
		E('span', {
			'style': 'flex: 0 0 auto; padding: 1px 9px; border-radius: 10px; font-size: 12px; white-space: nowrap; color: #ffffff; background: ' + BADGE_BG[state.severity]
		}, state.text)
	]);
}

function onuBadge(registration) {
	var code = (registration && typeof(registration.onu_state) == 'string')
		? registration.onu_state.toUpperCase() : '';
	var info = ONU_STATES[code];

	if (!info)
		return null;

	var tip = _('ONU state (ITU-T G.984.3 / G.987.3)');

	for (var k in ONU_STATES) {
		if (Object.prototype.hasOwnProperty.call(ONU_STATES, k))
			tip += '\n' + k + ' ' + ONU_STATES[k].label;
	}

	return E('span', {
		'style': 'flex: 0 0 auto; padding: 1px 9px; border-radius: 10px; font-size: 12px; white-space: nowrap; color: #ffffff; background: ' + BADGE_BG[info.severity],
		'title': tip
	}, code + ' ' + info.label);
}

/*
 * The card carries no head strip: the device name and the colored title
 * bar were dropped, so the body row starts directly with the optics
 * figure. The ifacebox wrapper still provides the panel background and
 * border from the theme.
 */
function renderBox(item) {
	var state = lineState(item.line);
	var onu = onuBadge(item.registration);
	var w = WAVELENGTHS[(item.line && item.line.active_mode) || ''] || WAVELENGTHS['gpon'];
	var hasSignal = !(item.line && item.line.optical_signal === false);

	return E('div', { 'class': 'ifacebox' }, [
		E('div', { 'class': 'ifacebox-body left', 'style': 'display: flex; flex-direction: column; gap: 10px' }, [
			E('div', { 'style': 'display: flex; align-items: stretch; gap: 14px; flex-wrap: wrap' }, [
				fiberGraphic(state.severity == 'success', state),
				tempStatePanel(item.frontend, onu),
				voltAmpPanel(item.frontend),
				powerPanel('rx', _('Rx optical power · %s nm').format(w[1]), item.frontend, 'rx_power_dbm', RX_ZONES, RX_RANGE, RX_TICKS, hasSignal),
				powerPanel('tx', _('Tx optical power · %s nm').format(w[0]), item.frontend, 'tx_power_dbm', TX_ZONES, TX_RANGE, TX_TICKS, hasSignal),
				ratePanel(item.rate)
			])
		])
	]);
}

return baseclass.extend({
	title: _('PON optical module'),

	load: function() {
		var rates = prevRates;

		if (!canSample(rates))
			return Promise.resolve(null);

		return uci.load('pon').then(function() {
			if (!canSample(rates))
				return null;

			var sections = uci.sections('pon', 'xpon').filter(function(section) {
				return section.device;
			});

			if (!sections.length)
				return Promise.reject();

			return Promise.all(sections.map(function(section) {
				return Promise.all([
					readFrontend(section.device),
					readRate(section.device, rates)
				]).then(function(res) {
					return {
						device: section.device,
						line: res[0] ? res[0].line : {},
						frontend: res[0] ? res[0].frontend : null,
						registration: res[0] ? res[0].registration : {},
						rate: res[1]
					};
				});
			})).then(function(items) {
				if (!canSample(rates))
					return null;

				if (!items.some(function(item) { return item.frontend != null }))
					return Promise.reject();

				return items;
			});
		});
	},

	render: function(data) {
		if (!data || !data.length)
			return null;

		return E('div', { 'class': 'network-status-table' }, data.map(renderBox));
	}
});
