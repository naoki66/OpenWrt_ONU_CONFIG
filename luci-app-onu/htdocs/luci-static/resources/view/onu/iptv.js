// SPDX-License-Identifier: Apache-2.0

'use strict';
'require fs';
'require form';
'require network';
'require poll';
'require uci';
'require ui';
'require view';

var STYLESHEET = 'view/onu/onu.css';
var STYLESHEET_REV = '20261124b';

/*
 * The PON views follow luci-theme-argon: cards, form rows and buttons all come
 * from the theme. Only the small helper stylesheet is ours.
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

function markPageTitle(node, icon) {
	var h2 = node && node.querySelector(':scope > h2[name="content"]');

	if (h2)
		h2.setAttribute('data-onu-icon', icon);
}

function markSectionIcon(node, icon) {
	var section = node && node.closest('.cbi-section');
	var h3 = section && section.querySelector(':scope > h3');

	if (h3)
		h3.setAttribute('data-onu-icon', icon);
}

function listPonDevices() {
	return uci.sections('pon', 'xpon').map(function(line) {
		return line.device || line['.name'];
	}).join(', ') || '-';
}

/*
 * One PON VLAN belongs to one service. The voice page owns a single VLAN, so
 * every field here that can carry a PON VLAN has to stay off it; iptv-apply
 * enforces the same rule in check_voice_vlan().
 */
function voiceVlan() {
	if (uci.get('onu-voice', 'network', 'enabled') !== '1')
		return null;

	var vlan = uci.get('onu-voice', 'network', 'vlan_id');
	return vlan ? String(vlan) : null;
}

function validateNotVoiceVlan(sectionId, value) {
	var vlan = voiceVlan();

	/* Mirror check_voice_vlan(): an idle IPTV service may keep stale values. */
	if (this.section.formvalue(sectionId, 'enabled') !== '1')
		return true;

	if (value && vlan && Number(value) === Number(vlan))
		return _('This VLAN already carries the voice service; pick a different one.');

	return true;
}

/*
 * IPTV link health. The helper returns one JSON document; the page only maps
 * its stable check ids to titles and formats the numbers.
 */
var HEALTH_POLL_INTERVAL = 10;

function healthTitle(id) {
	switch (id) {
	case 'config': return _('Configuration');
	case 'mux-up1': return _('Uplink VLAN device');
	case 'br-mux-1': return _('Service bridge');
	case 'mux-dn1': return _('Downstream port');
	case 'filter': return _('Multicast filter');
	case 'mux-mc1': return _('Multicast input');
	case 'relay-zone': return _('Relay firewall zone');
	case 'fdb': return _('Downstream devices');
	}

	return id;
}

function healthStateText(state) {
	switch (state) {
	case 'ok': return _('Ready');
	case 'pending': return _('Needs attention');
	case 'error': return _('Failed');
	case 'off': return _('Disabled');
	}

	return _('Detail');
}

function linkStateText(state) {
	switch (state) {
	case 'up': return _('Link up');
	case 'down': return _('Link down');
	case 'lowerlayerdown': return _('Lower-layer link down');
	case 'dormant': return _('Waiting for link');
	case 'notpresent': return _('Device absent');
	case 'testing': return _('Link testing');
	default: return _('Unknown');
	}
}

function healthDetail(check) {
	var args = Array.isArray(check.args) ? check.args : [];
	var messages = {
		'disabled': _('IPTV hand-over is disabled'),
		'invalid-service-vlan': _('The service VLAN is missing or out of range'),
		'invalid-mode': _('The hand-over mode is invalid'),
		'invalid-multicast-vlan': _('The multicast VLAN must be valid and different from the service VLAN'),
		'missing-trunk-port': _('Single cable mode has no trunk port'),
		'missing-stb-port': _('Dedicated-port mode has no set-top box port'),
		'uplink-missing': _('%s is missing on uplink %s'),
		'bridge-missing': _('Bridge %s is missing'),
		'downstream-unbridged': _('%s is not bridged into %s'),
		'filter-unneeded': _('No split multicast filter is needed for this topology'),
		'nft-missing': _('The nft command is not available'),
		'filter-loaded': _('The bridge multicast filter is loaded'),
		'filter-missing': _('The bridge multicast filter is missing'),
		'multicast-dedicated': _('Dedicated-port mode carries multicast on br-iptv'),
		'multicast-unconfigured': _('No separate multicast VLAN is configured'),
		'multicast': _('mux-mc1 receives multicast on VLAN %s'),
		'multicast-pending': _('The multicast input mux-mc1 is not attached yet'),
		'relay': _('The iptv_relay firewall zone covers: %s'),
		'relay-missing': _('The iptv_relay firewall zone is missing'),
		'fdb': _('Learned %s downstream MAC address(es)'),
		'fdb-empty': _('No downstream MAC learned yet')
	};

	switch (check.code) {
	case 'config':
		return _('Mode: %s; service VLAN: %s; multicast VLAN: %s').format(
			args[0] === 'trunk' ? _('Single cable') : _('Dedicated port'),
			args[1], args[2] || _('Same as service VLAN'));
	case 'uplink':
		return _('%s on uplink %s (%s)').format(args[0], args[1], linkStateText(args[2]));
	case 'bridge':
		return _('%s (%s)').format(args[0], linkStateText(args[1]));
	case 'downstream':
		return _('%s (%s); multicast flooding: %s; multicast router: %s').format(
			args[0], linkStateText(args[1]),
			args[2] === '1' ? _('Enabled') : (args[2] === '0' ? _('Disabled') : _('Unknown')),
			args[3]);
	}

	return Object.prototype.hasOwnProperty.call(messages, check.code)
		? messages[check.code].format.apply(messages[check.code], args)
		: (check.detail || '');
}

function formatRate(bytesPerSecond) {
	if (bytesPerSecond == null)
		return [ '—', '' ];

	if (bytesPerSecond >= 1000000)
		return [ (bytesPerSecond / 1000000).toFixed(2), _('MB/s') ];

	if (bytesPerSecond >= 1000)
		return [ (bytesPerSecond / 1000).toFixed(1), _('KB/s') ];

	return [ String(Math.round(bytesPerSecond)), _('B/s') ];
}

function reading(num, unit) {
	var nodes = [ E('span', { 'class': 'onu-num' }, num) ];

	if (unit)
		nodes.push(E('span', { 'class': 'onu-unit' }, unit));

	return E('span', { 'class': 'onu-reading' }, nodes);
}

/*
 * getUIElement() returns a widget on current LuCI builds and a DOM node on
 * older ones. Resolve the real input either way, so a native change event can
 * be dispatched: that is what re-evaluates depends().
 */
function optionControl(option, sectionId, root) {
	var widget = (option && option.getUIElement) ? option.getUIElement(sectionId) : null;
	var cbid = (option && typeof option.cbid == 'function') ? option.cbid(sectionId) : null;
	var scope = root || document;
	var frame = cbid ? scope.querySelector('[id="' + cbid + '"]') : null;
	var input = null;

	if (widget && widget.nodeType === 1)
		input = widget;
	else if (frame && frame.tagName === 'INPUT')
		input = frame;
	else if (frame)
		input = frame.querySelector('input, select');
	else if (cbid)
		input = scope.querySelector('[id="widget.' + cbid + '"]');

	return { widget: widget, input: input };
}

function optionChecked(option, sectionId, root) {
	var control = optionControl(option, sectionId, root);

	if (control.widget && typeof control.widget.getValue == 'function') {
		var value = control.widget.getValue();
		return value === true || value === 1 || value === '1';
	}

	return !!(control.input && control.input.checked);
}

function createHealthCard() {
	var tiles = E('div', { 'class': 'onu-grid' });
	var checks = E('dl', { 'class': 'onu-list' });
	var note = E('div', { 'class': 'cbi-value-description' });
	var refreshButton = E('button', {
		'class': 'btn cbi-button cbi-button-action',
		'type': 'button'
	}, _('Refresh'));
	var fixButton = E('button', {
		'class': 'btn cbi-button cbi-button-apply',
		'type': 'button',
		'disabled': ''
	}, _('Re-apply hand-off'));
	var lastRx = null;
	var lastTime = null;

	function metricTile(label, value, severity) {
		return E('dl', { 'class': 'onu-tile', 'data-state': severity || 'info' }, [
			E('dt', {}, label),
			E('dd', {}, value)
		]);
	}

	function renderError(text) {
		tiles.innerHTML = '';
		checks.innerHTML = '';
		note.style.display = '';
		note.textContent = _('Cannot read the IPTV link: %s').format(text);
		fixButton.disabled = true;
	}

	function render(data) {
		var metrics = data.metrics || {};
		var rate = null;
		var pair;

		if (metrics.tx_bytes != null) {
			var rx = Number(metrics.tx_bytes);
			var now = Date.now();

			if (lastRx != null && now > lastTime)
				rate = Math.max(0, (rx - lastRx) * 1000 / (now - lastTime));

			lastRx = rx;
			lastTime = now;
		}

		pair = formatRate(rate);

		tiles.innerHTML = '';
		tiles.appendChild(metricTile(_('Hand-over'), healthStateText(data.state),
			(data.state === 'ok' || data.state === 'pending' || data.state === 'error')
				? data.state : 'info'));
		tiles.appendChild(metricTile(_('Downstream rate'), reading(pair[0], pair[1]),
			(rate == null) ? 'info' : ((rate > 0) ? 'ok' : 'pending')));
		tiles.appendChild(metricTile(_('Filter hits'),
			String(Number(metrics.filter_packets || 0).toLocaleString()), 'info'));

		checks.innerHTML = '';
		(data.checks || []).forEach(function(check) {
			checks.appendChild(E('dt', {}, [
				E('span', { 'class': 'onu-dot', 'data-state': check.state || 'info', 'aria-hidden': 'true' }),
				' ',
				healthTitle(check.id)
			]));
			checks.appendChild(E('dd', {}, healthDetail(check)));
		});

		var lines = [];

		if (metrics.address)
			lines.push(_('Bridge address: %s').format(metrics.address));
		if (metrics.stb_mac)
			lines.push(_('First downstream MAC: %s').format(metrics.stb_mac));

		note.style.display = lines.length ? '' : 'none';
		note.textContent = lines.join('  ');

		fixButton.disabled = !(data.fix && data.fix.available);
	}

	function update() {
		if (document.hidden)
			return;

		return fs.exec_direct('/usr/libexec/iptv-status', [ 'status' ]).then(function(res) {
			var data;

			try {
				data = JSON.parse(res);
			}
			catch (e) {
				throw new Error(_('The status helper returned unreadable output.'));
			}

			render(data);
		}).catch(function(err) {
			renderError(err.message || String(err));
		});
	}

	refreshButton.addEventListener('click', function(ev) {
		ev.preventDefault();
		update();
	});

	fixButton.addEventListener('click', function(ev) {
		ev.preventDefault();

		if (!window.confirm(_('Re-run the multicast hand-off setup now?')))
			return;

		fs.exec_direct('/usr/libexec/iptv-status', [ 'fix' ]).then(function(res) {
			var data = {};

			try {
				data = JSON.parse(res);
			}
			catch (e) { /* reported as a generic failure below */ }

			if (data.ok)
				ui.addNotification(_('IPTV link'), E('p', {}, _('The multicast hand-off was re-applied.')), 'info');
			else
				ui.addNotification(_('IPTV link'), E('p', {},
					data.error_code === 'helper-missing' ? _('The multicast helper is missing') :
					_('The repair failed.') + (data.error ? ' ' + _('Technical details: %s').format(data.error) : '')), 'danger');

			update();
		}).catch(function(err) {
			ui.addNotification(_('IPTV link'), E('p', {}, _('The repair failed.') + ' ' +
				_('Technical details: %s').format(err.message || String(err))), 'danger');
		});
	});

	return {
		node: E('div', { 'class': 'cbi-section onu-scan' }, [
			E('h3', {}, _('IPTV link health')),
			E('div', { 'class': 'cbi-section-node' }, [
				tiles,
				checks,
				note,
				E('div', { 'class': 'cbi-page-actions' }, [ refreshButton, ' ', fixButton ])
			])
		]),
		update: update
	};
}

/*
 * Port ownership across the three PON service pages, mirroring
 * check_internet_port() and check_voice_port() in iptv-apply.
 *
 * A dedicated bridge port (internet bridge, IPTV set-top box port, voice
 * bridge port) leaves br-lan and belongs to exactly one service bridge, so no
 * other page may pick it. A trunk port stays in br-lan and only carries tagged
 * 8021q subinterfaces, so the IPTV trunk and the voice trunk may share one
 * port on purpose - but a dedicated port must never become a trunk port
 * either, or it would carry foreign tagged VLANs while its own service expects
 * it untagged.
 */
function portsOf(value) {
	return L.toArray(value).filter(function(port) {
		return !!port;
	});
}

/* The internet page owns ports in bridge mode only, and they are dedicated. */
function internetPorts() {
	if (uci.get('onu-internet', 'config', 'enabled') !== '1')
		return [];

	if (uci.get('onu-internet', 'config', 'mode') !== 'bridge')
		return [];

	return portsOf(uci.get('onu-internet', 'config', 'ports'));
}

function voicePorts() {
	if (uci.get('onu-voice', 'network', 'enabled') !== '1')
		return [];

	switch (uci.get('onu-voice', 'network', 'mode')) {
	case 'bridge':
		return portsOf(uci.get('onu-voice', 'network', 'lan_port'));

	case 'trunk':
		return portsOf(uci.get('onu-voice', 'network', 'trunk_port'));
	}

	return [];
}

/*
 * Ports this page must not offer. The set-top box port is dedicated, so even
 * the voice trunk is off-limits to it; the IPTV trunk may in turn share the
 * voice trunk, so that one is only foreign to the dedicated port.
 */
function foreignPorts(dedicated) {
	var ports = internetPorts();

	if (uci.get('onu-voice', 'network', 'enabled') === '1') {
		if (uci.get('onu-voice', 'network', 'mode') === 'bridge')
			ports = ports.concat(portsOf(uci.get('onu-voice', 'network', 'lan_port')));
		else if (dedicated)
			ports = ports.concat(portsOf(uci.get('onu-voice', 'network', 'trunk_port')));
	}

	return ports;
}

function validateIptvLanPort(sectionId, value) {
	if (!value)
		return true;

	if (internetPorts().indexOf(value) >= 0)
		return _('This port is used by the internet bridge; free it on the internet page first.');

	if (voicePorts().indexOf(value) >= 0)
		return _('This port is already bound by the voice page; free it there first.');

	return true;
}

function validateIptvTrunkPort(sectionId, value) {
	if (!value)
		return true;

	if (internetPorts().indexOf(value) >= 0)
		return _('This port is used by the internet bridge; free it on the internet page first.');

	if (uci.get('onu-voice', 'network', 'enabled') === '1' &&
		uci.get('onu-voice', 'network', 'mode') === 'bridge' &&
		value === uci.get('onu-voice', 'network', 'lan_port'))
		return _('This port is dedicated to the voice bridge; free it on the voice page first.');

	return true;
}

/*
 * True when either multicast proxy is enabled. The proxies terminate the
 * multicast VLAN themselves and deliver the groups to the LAN untagged, which
 * is what makes VID 0 the meaningful whitelist entry in that topology.
 */
return view.extend({
	load: function() {
		return Promise.all([
			network.getDevices(),
			uci.load('pon'),
			uci.load('onu-iptv'),
			uci.load('onu-internet'),
			uci.load('onu-voice')
		]).then(function(results) {
			return results[0];
		});
	},

	render: function(devices) {
		var m, s, o, currentPort, currentTrunkPort, lanPorts, trunkPorts;
		var dedicatedTaken, trunkTaken, enabledOption;
		var modeOption, querierOption, snoopOption, multicastVlanOption, advancedOptions;

		ensureStylesheet();

		/*
		 * The map title is the page heading and the section carries the
		 * fields, so the section must not repeat it: two IPTV headings one
		 * below the other read as two different things. One description at the
		 * top says what the page does.
		 */
		m = new form.Map('onu-iptv', _('IPTV'),
			_('The IPTV VLANs are carried by the PON uplink and handed over to a set-top box or to a downstream router. Do not power the set-top box before the PON link is up; the line may need up to about five minutes to re-authenticate.'));
		m.readonly = !L.hasViewPermission();

		/*
		 * Two cards, no tabs. The first card is the hand-over topology and its
		 * VLANs; the second starts at the IPv4/IPv6 multicast rows and holds
		 * every switch that rides on top of the bridge the first card builds.
		 * A tab would hide the fact that the IGMP and MLD switches act on the
		 * very bridge configured above, and one long card made the multicast
		 * half look like more VLAN fields; two cards keep "where does the
		 * traffic go" and "which groups are forwarded" apart without hiding
		 * either of them.
		 *
		 * The multicast VLAN is deliberately not a field of its own: it is the
		 * counterpart of the service VLAN - leave it empty and the service
		 * VLAN carries multicast too - so it stays right below the service
		 * VLAN. Upstream keeps the two in a flat list as well.
		 */
		s = m.section(form.NamedSection, 'config', 'iptv', _('Hand-over and VLANs'));
		s.anonymous = true;
		s.addremove = false;

		/*
		 * Read-only: the PON line device comes from the driver, not from this
		 * page. Showing it here answers "what is this bridge built on" without
		 * making the value look editable.
		 */
		o = s.option(form.DummyValue, '_uplink', _('PON uplink'),
			_('Read-only. The PON line device reported by the driver; the IPTV VLANs are built on top of it.'));
		o.cfgvalue = function() {
			return listPonDevices();
		};

		/*
		 * Presets only choose a topology; VLAN numbers stay manual because they
		 * differ by carrier and region. Custom leaves every field untouched.
		 */
		o = s.option(form.DummyValue, '_quick_setup', _('Quick setup'),
			_('Pick a topology to fill the matching mode and switches. VLAN numbers stay manual and are never preset.'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			return E('select', {
				'class': 'cbi-input-select',
				'change': function(ev) {
					var value = ev.target.value;
					var mode, control;

					if (!value)
						return;

					mode = (value === 'bridge') ? 'bridge' : 'trunk';
					control = optionControl(modeOption, 'config');

					if (control.widget && typeof control.widget.setValue == 'function')
						control.widget.setValue(mode, true);

					if (control.input) {
						control.input.value = mode;
						control.input.dispatchEvent(new Event('change', { bubbles: true }));
					}

					if (value === 'trunk_mc') {
						control = optionControl(querierOption, 'config');

						if (control.widget && typeof control.widget.setValue == 'function')
							control.widget.setValue(true, true);

						if (control.input) {
							control.input.checked = true;
							control.input.dispatchEvent(new Event('change', { bubbles: true }));
						}

						control = optionControl(multicastVlanOption, 'config');
						if (control.input && control.input.focus)
							control.input.focus();
					}

					ev.target.value = '';
				}
			}, [
				E('option', { 'value': '' }, _('Custom')),
				E('option', { 'value': 'bridge' }, _('Set-top box on a dedicated port')),
				E('option', { 'value': 'trunk' }, _('Single cable without a separate multicast VLAN')),
				E('option', { 'value': 'trunk_mc' }, _('Single cable with a separate multicast VLAN'))
			]);
		};

		o = s.option(form.Flag, 'enabled', _('Enable'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('In set-top box mode the selected LAN port stays out of br-lan for as long as the bridge is enabled.');
		enabledOption = o;

		o = modeOption = s.option(form.ListValue, 'mode', _('Hand-over mode'));
		o.default = 'bridge';
		o.rmempty = false;
		o.value('bridge', _('Set-top box on a dedicated port'));
		o.value('trunk', _('Single cable: tagged IPTV service VLAN'));
		o.description = _('Set-top box mode uses a dedicated LAN port. Single cable mode sends IPTV on the tagged service VLAN while keeping the port in br-lan.');
		o.depends('enabled', '1');

		currentPort = uci.get('onu-iptv', 'config', 'lan_port');

		/*
		 * Ports the internet or voice page already bound are not offered: one
		 * port cannot serve two services. The saved value is registered even
		 * when it is foreign, so a hand-edited configuration stays visible and
		 * the validator below reports it instead of silently dropping it.
		 */
		lanPorts = (devices || []).map(function(device) {
			return device.getName();
		}).filter(function(name) {
			return /^lan[0-9]+$/.test(name);
		}).sort();

		dedicatedTaken = foreignPorts(true);
		trunkTaken = foreignPorts(false);

		o = s.option(form.ListValue, 'lan_port', _('IPTV LAN port'),
			_('The selected port is dedicated to the set-top box.'));
		o.rmempty = false;
		lanPorts.filter(function(name) {
			return dedicatedTaken.indexOf(name) < 0;
		}).forEach(function(name) {
			o.value(name);
		});
		if (currentPort && lanPorts.indexOf(currentPort) < 0)
			o.value(currentPort);
		o.validate = validateIptvLanPort;
		o.depends({ enabled: '1', mode: 'bridge' });

		trunkPorts = (devices || []).map(function(device) {
			return device.getName();
		}).filter(function(name) {
			/* On DSA boards eth0 can be the CPU conduit, not a user port. */
			return lanPorts.length ? /^lan[0-9]+$/.test(name) : /^(wan|eth)[0-9]+$/.test(name);
		}).sort();

		currentTrunkPort = uci.get('onu-iptv', 'config', 'trunk_port');

		o = s.option(form.ListValue, 'trunk_port', _('Trunk port'),
			_('The port stays in br-lan. Tag the IPTV service VLAN on the switch uplink; on the set-top box port, untag the same VLAN and set it as the PVID. The switch does not need the ONU multicast VLAN.'));
		o.rmempty = false;
		trunkPorts.filter(function(name) {
			return trunkTaken.indexOf(name) < 0;
		}).forEach(function(name) {
			o.value(name);
		});
		if (currentTrunkPort && trunkPorts.indexOf(currentTrunkPort) < 0)
			o.value(currentTrunkPort);
		o.validate = validateIptvTrunkPort;
		o.depends({ enabled: '1', mode: 'trunk' });

		o = s.option(form.Value, 'service_vlan', _('IPTV service VLAN'),
			_('Required. The IPTV service VLAN for this line. In single cable mode, IPTV traffic and upstream IGMP use this VLAN on the switch uplink. There is no default value.'));
		o.datatype = 'range(1,4094)';
		o.rmempty = false;
		o.depends('enabled', '1');
		o.validate = validateNotVoiceVlan;

		/*
		 * The multicast VLAN belongs next to the service VLAN: leaving it
		 * empty is what makes the service VLAN carry multicast too, and the
		 * validator below rejects setting both to the same value.
		 */
		o = multicastVlanOption = s.option(form.Value, 'multicast_vlan', _('ONU multicast VLAN'),
			_('Optional. The separate PON multicast VLAN for this line. In single cable mode it only receives IPv4 UDP multicast, and the ONU forwards the subscribed streams on the IPTV service VLAN. Leave empty when the line carries multicast inside the service VLAN.'));
		o.datatype = 'range(1,4094)';
		o.rmempty = true;
		o.depends('enabled', '1');
		o.validate = function(sectionId, value) {
			var result = validateNotVoiceVlan.call(this, sectionId, value);
			var serviceVlan = this.section.formvalue(sectionId, 'service_vlan');

			if (result !== true)
				return result;

			if (value && serviceVlan && Number(value) === Number(serviceVlan))
				return _('Leave the multicast VLAN empty when both services use the same VLAN.');

			return true;
		};

		o = s.option(form.Value, 'igmp_vlan', _('IGMP upstream VLAN'),
			_('Optional. Leave empty to use the multicast VLAN, or the service VLAN when no separate multicast VLAN is configured.'));
		o.placeholder = _('Same as multicast traffic');
		o.datatype = 'range(1,4094)';
		o.rmempty = true;
		o.depends({ enabled: '1', mode: 'bridge' });
		o.validate = validateNotVoiceVlan;

		/*
		 * Second card: the multicast rows. They start where they used to act
		 * as a caption inside the first card, and they now answer their own
		 * question — which groups are forwarded, and on which VLAN — instead
		 * of trailing the VLAN list as if they were more of it.
		 */
		s = m.section(form.NamedSection, 'config', 'iptv', _('IPv4 / IPv6 multicast'),
			_('IGMP handles the IPv4 side, MLD the IPv6 side; both act on the bridge configured above.'));
		s.anonymous = true;
		s.addremove = false;

		o = snoopOption = s.option(form.Flag, 'igmp_snooping', _('Enable bridge IGMP snooping'),
			_('The bridge learns which ports joined a group. This is always enabled when single cable mode uses a separate ONU multicast VLAN.'));
		o.default = '1';
		o.rmempty = false;
		o.depends('enabled', '1');

		/*
		 * Snooping keeps unknown multicast off the downstream port. Some lines
		 * stop the stream about four minutes in when the OLT expects flooding.
		 */
		o = s.option(form.Flag, 'mcast_flood', _('Flood unknown multicast to the set-top box'),
			_('Single cable mode with a separate ONU multicast VLAN only. Enable it when live TV stops after about four minutes: the ONU then floods multicast to the downstream port instead of relying on snooping.'));
		o.default = '0';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'trunk' });

		advancedOptions = [];

		o = s.option(form.Flag, 'igmp_proxy', _('Enable IGMP proxy'),
			_('The ONU joins the groups on behalf of the set-top box instead of bridging the reports. Set-top box mode only: a proxy has to terminate the VLAN, which single cable mode does not do.'));
		o.default = '0';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'bridge' });
		advancedOptions.push(o);

		o = querierOption = s.option(form.Flag, 'multicast_querier', _('Enable multicast querier'),
			_('Recommended together with snooping: the bridge sends its own general queries so group memberships do not time out and interrupt the stream.'));
		o.default = '0';
		o.rmempty = false;
		o.depends('enabled', '1');

		/* IPv6 side, same card */
		o = s.option(form.Flag, 'mld_snooping', _('Enable MLD snooping'),
			_('Same kernel switch as IGMP snooping: the Linux bridge enables IGMP and MLD snooping together, so turning on either one turns on both.'));
		o.default = '0';
		o.rmempty = false;
		o.depends('enabled', '1');
		advancedOptions.push(o);

		o = s.option(form.Flag, 'mld_proxy', _('Enable MLD proxy'),
			_('The ONU joins the IPv6 groups on behalf of the set-top box. omcproxy proxies IGMP and MLD as one instance, so either switch starts the proxy and both must be off to stop it.'));
		o.default = '0';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'bridge' });
		advancedOptions.push(o);

		/* Disabling IPTV or switching modes must keep the hidden settings.
		 * Otherwise even Save on a disabled page stages deletion of the
		 * previous mode and multicast flags. */
		m.children.forEach(function(section) {
			section.children.forEach(function(option) {
				option.retain = true;
			});
		});

		/*
		 * Both cards edit the same UCI section, so LuCI stamps the same
		 * cbi-section-node id twice. Nothing looks that node up by id, but a
		 * duplicate id is invalid HTML: drop it from the second card.
		 *
		 * Every row of the multicast card depends on `enabled`, so turning the
		 * service off would leave a titled but empty card behind. Hide the card
		 * as a whole, drifting with the same switch as its rows: the anchor is
		 * the first row's option id, which exists whether or not it is shown.
		 */
		/* LuCI save/reset call renderContents(), bypassing render(). */
		var renderMap = m.renderContents.bind(m);
		var health = createHealthCard();
		function decorateMap(node) {
			markPageTitle(node, 'tv');
			var nodes = node.querySelectorAll('.cbi-section-node[data-section-id="config"]');
			var anchor = node.querySelector('#cbi-onu-iptv-config-igmp_snooping');
			var card = anchor ? anchor.closest('.cbi-section') : null;
			var i;

			for (i = 1; i < nodes.length; i++)
				nodes[i].removeAttribute('id');

			/* Two cards share the cbi id: the DOM order from render() is the
			 * hand-over card first, the multicast card second. */
			markSectionIcon(nodes[0], 'route');
			markSectionIcon(nodes[1], 'tag');

			/*
			 * Health first: it answers "is the hand-over working" before the
			 * configuration below explains what it should be doing.
			 */
			var firstSection = node.querySelector('.cbi-section');

			if (firstSection && firstSection.parentNode)
				firstSection.parentNode.insertBefore(health.node, firstSection);

			health.update();

			/*
			 * Snooping without a querier is the one combination the backend only
			 * logs about; say it here, next to the switch that causes it.
			 */
			var querierAnchor = node.querySelector('#cbi-onu-iptv-config-multicast_querier');
			var querierRow = querierAnchor ? querierAnchor.closest('.cbi-value') : null;
			var querierField = querierRow ? querierRow.querySelector('.cbi-value-field') : null;
			var querierNote = E('div', { 'class': 'cbi-value-description' },
				_('Snooping without a querier: group memberships time out and the stream may stop.'));
			var snoopEl = optionControl(snoopOption, 'config', node).input;
			var querierEl = optionControl(querierOption, 'config', node).input;

			function syncQuerierNote() {
				var snooping = optionChecked(snoopOption, 'config', node);
				var querier = optionChecked(querierOption, 'config', node);

				querierNote.style.display = (snooping && !querier) ? '' : 'none';
			}

			if (querierField) {
				querierField.appendChild(querierNote);
				[ snoopEl, querierEl ].forEach(function(el) {
					if (el)
						el.addEventListener('change', function() {
							window.setTimeout(syncQuerierNote, 0);
						});
				});
			}

			syncQuerierNote();

			/*
			 * Three switches change how groups are proxied rather than how the
			 * link is built; hide them behind one toggle unless a value is set.
			 */
			var advancedRows = advancedOptions.map(function(opt) {
				var input = optionControl(opt, 'config', node).input;
				return input ? input.closest('.cbi-value') : null;
			}).filter(function(row) {
				return !!row;
			});
			var advancedDefault = [ 'igmp_proxy', 'mld_snooping', 'mld_proxy' ].some(function(name) {
				return uci.get('onu-iptv', 'config', name) === '1';
			});
			var advancedCheckbox = E('input', {
				'type': 'checkbox',
				'change': function(ev) {
					advancedRows.forEach(function(row) {
						row.classList.toggle('onu-advanced-hidden', !ev.target.checked);
					});
				}
			});
			var advancedToggle = E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Advanced multicast')),
				E('div', { 'class': 'cbi-value-field' }, [
					E('label', {}, [
						advancedCheckbox,
						' ',
						_('Show IGMP/MLD proxy and MLD snooping')
					])
				])
			]);

			advancedCheckbox.checked = advancedDefault;

			if (advancedRows.length) {
				advancedRows[0].parentNode.insertBefore(advancedToggle, advancedRows[0]);

				if (!advancedDefault) {
					advancedRows.forEach(function(row) {
						row.classList.add('onu-advanced-hidden');
					});
				}
			}

			function syncMulticastCard(value) {
				if (card)
					card.classList.toggle('hidden', value !== '1');
			}

			if (card) {
				enabledOption.onchange = function(ev, section_id, value) {
					syncMulticastCard(value);
				};
				syncMulticastCard(enabledOption.formvalue('config'));
			}

			return node;
		}
		m.renderContents = function() {
			return renderMap().then(decorateMap);
		};
		poll.add(health.update, HEALTH_POLL_INTERVAL);
		return m.render();
	}
});
