// SPDX-License-Identifier: Apache-2.0

'use strict';
'require form';
'require network';
'require uci';
'require view';

var STYLESHEET = 'view/onu/onu.css';
var STYLESHEET_REV = '20261125h';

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
	if (node && node.classList)
		node.classList.add('onu-settings');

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
		m = new form.Map('onu-iptv', _('IPTV settings'),
			_('Configure IPTV delivery and multicast. Power on the set-top box after PON registration completes.'));
		m.readonly = !L.hasViewPermission();

		s = m.section(form.NamedSection, 'config', 'iptv', _('Service settings'));
		s.anonymous = true;
		s.addremove = false;
		o = enabledOption = s.option(form.Flag, 'enabled', _('Enable IPTV'));
		o.default = '0';
		o.rmempty = false;

		/*
		 * Read-only: the PON line device comes from the driver, not from this
		 * page. Showing it here answers "what is this bridge built on" without
		 * making the value look editable.
		 */
		o = s.option(form.DummyValue, '_uplink', _('PON uplink'));
		o.cfgvalue = function() {
			return listPonDevices();
		};

		/*
		 * Presets only choose a topology; VLAN numbers stay manual because they
		 * differ by carrier and region. Custom leaves every field untouched.
		 */
		o = s.option(form.DummyValue, '_quick_setup', _('Quick setup'),
			_('Apply a preset, then enter the VLANs supplied by your ISP.'));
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
				E('option', { 'value': 'bridge' }, _('Dedicated port')),
				E('option', { 'value': 'trunk' }, _('Single cable (shared VLAN)')),
				E('option', { 'value': 'trunk_mc' }, _('Single cable (separate multicast VLAN)'))
			]);
		};

		o = modeOption = s.option(form.ListValue, 'mode', _('Delivery mode'));
		o.default = 'bridge';
		o.rmempty = false;
		o.value('bridge', _('Dedicated port'));
		o.value('trunk', _('Single cable (VLAN tagged)'));
		o.description = _('Single cable mode carries IPTV and LAN traffic on one port.');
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
			_('Connect the set-top box here. Device management is unavailable on this port.'));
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
			_('Switch uplink: tagged service VLAN. Set-top box port: untagged, with the same PVID.'));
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
			_('Enter the IPTV VLAN supplied by your ISP.'));
		o.placeholder = '1–4094';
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
			_('Leave empty when multicast uses the service VLAN.'));
		o.placeholder = '1–4094';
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
			_('Leave empty to follow the multicast VLAN, or the service VLAN if none is set.'));
		o.placeholder = _('Same as multicast traffic');
		o.placeholder = '1–4094';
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
		s = m.section(form.NamedSection, 'config', 'iptv', _('Multicast settings'));
		s.anonymous = true;
		s.addremove = false;

		o = snoopOption = s.option(form.Flag, 'igmp_snooping', _('IGMP snooping'),
			_('Forward multicast to subscribed ports; required for a separate multicast VLAN.'));
		o.default = '1';
		o.rmempty = false;
		o.depends('enabled', '1');

		/*
		 * Snooping keeps unknown multicast off the downstream port. Some lines
		 * stop the stream about four minutes in when the OLT expects flooding.
		 */
		o = s.option(form.Flag, 'mcast_flood', _('Multicast flooding'),
			_('Use if live TV stops after a few minutes with a separate multicast VLAN.'));
		o.default = '0';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'trunk' });

		advancedOptions = [];

		o = s.option(form.Flag, 'igmp_proxy', _('IGMP proxy'),
			_('Join IPv4 multicast groups for the set-top box. Dedicated-port mode only.'));
		o.default = '0';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'bridge' });
		advancedOptions.push(o);

		o = querierOption = s.option(form.Flag, 'multicast_querier', _('Multicast querier'),
			_('Enable when no upstream querier is available to maintain subscriptions.'));
		o.default = '0';
		o.rmempty = false;
		o.depends('enabled', '1');

		/* IPv6 side, same card */
		o = s.option(form.Flag, 'mld_snooping', _('MLD snooping'),
			_('Shares the bridge snooping switch with IGMP.'));
		o.default = '0';
		o.rmempty = false;
		o.depends('enabled', '1');
		advancedOptions.push(o);

		o = s.option(form.Flag, 'mld_proxy', _('MLD proxy'),
			_('Join IPv6 multicast groups; shares the proxy service with IGMP.'));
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
		 * The cards edit one UCI section. Keep its generated DOM id only on
		 * the first card to avoid duplicate ids.
		 *
		 * Every row of the multicast card depends on `enabled`, so turning the
		 * service off would leave a titled but empty card behind. Hide the card
		 * as a whole, drifting with the same switch as its rows: the anchor is
		 * the first row's option id, which exists whether or not it is shown.
		 */
		/* LuCI save/reset call renderContents(), bypassing render(). */
		var renderMap = m.renderContents.bind(m);
		function decorateMap(node) {
			markPageTitle(node, 'tv');
			var nodes = node.querySelectorAll('.cbi-section-node[data-section-id="config"]');
			var anchor = node.querySelector('#cbi-onu-iptv-config-igmp_snooping');
			var card = anchor ? anchor.closest('.cbi-section') : null;
			var i;

			for (i = 1; i < nodes.length; i++)
				nodes[i].removeAttribute('id');

			markSectionIcon(nodes[0], 'route');
			markSectionIcon(nodes[1], 'tag');

			var enabledInput = optionControl(enabledOption, 'config', node).input;
			var enabledRow = enabledInput ? enabledInput.closest('.cbi-value') : null;
			var enabledLabel = enabledInput && enabledInput.parentNode.querySelector('label');
			if (enabledRow)
				enabledRow.classList.add('onu-service-toggle');
			function syncServiceState() {
				if (enabledLabel)
					enabledLabel.textContent = enabledInput.checked ? _('Enabled') : _('Service disabled');
			}
			if (enabledInput) {
				enabledInput.setAttribute('aria-label', _('Enable IPTV'));
				enabledInput.addEventListener('change', syncServiceState);
				syncServiceState();
			}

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
		return m.render();
	}
});
