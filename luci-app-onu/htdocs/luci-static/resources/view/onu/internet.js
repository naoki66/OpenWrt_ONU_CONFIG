// SPDX-License-Identifier: Apache-2.0

'use strict';
'require form';
'require network';
'require uci';
'require ui';
'require view';

var STYLESHEET = 'view/onu/onu.css';
var STYLESHEET_REV = '20261118e';

/*
 * The names internet-apply derives from this page. Keeping them here mirrors
 * what the apply script writes: the same principle as the upstream device on
 * the IPTV page, which has to follow iptv-apply branch by branch.
 */
var VLAN_DEVICE = 'ct-wanup';
var BRIDGE_DEVICE = 'br-wanup';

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
	var card = node.querySelector('[id^="cbi-onu-internet"]');
	var section = card && (card.classList.contains('cbi-section') ? card : card.closest('.cbi-section'));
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
 * Port ownership across the three PON service pages, mirroring
 * port_owned_elsewhere() in internet-apply.
 *
 * A dedicated bridge port (internet bridge, IPTV set-top box port, voice
 * bridge port) leaves br-lan and belongs to exactly one service bridge, so no
 * other page may pick it. A trunk port stays in br-lan and only carries tagged
 * 8021q subinterfaces, so the IPTV and voice trunks may share one port on
 * purpose - but a dedicated port must never become a trunk port either, or it
 * would carry foreign tagged VLANs while its own service expects it untagged.
 *
 * The internet page owns ports in bridge mode only, and a bridged port is a
 * dedicated port. So both the IPTV and the voice port are off-limits here in
 * either of their delivery modes.
 */
function portsOf(value) {
	return L.toArray(value).filter(function(port) {
		return !!port;
	});
}

function iptvPorts() {
	if (uci.get('onu-iptv', 'config', 'enabled') !== '1')
		return [];

	switch (uci.get('onu-iptv', 'config', 'mode')) {
	case 'bridge':
		return portsOf(uci.get('onu-iptv', 'config', 'lan_port'));

	case 'trunk':
		return portsOf(uci.get('onu-iptv', 'config', 'trunk_port'));
	}

	return [];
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

/* Every port another page already bound, so it can be left out of the picker. */
function foreignPorts() {
	return iptvPorts().concat(voicePorts());
}

/* Who owns the port, for the validation message. */
function portOwner(port) {
	if (iptvPorts().indexOf(port) >= 0)
		return _('IPTV');

	if (voicePorts().indexOf(port) >= 0)
		return _('voice');

	return null;
}

function selectedPorts(sectionId) {
	return L.toArray(uci.get('onu-internet', 'config', 'ports'));
}

function validatePorts(sectionId, value) {
	var ports = L.toArray(value);
	var owner, i;

	if (!ports.length)
		return _('Pick at least one LAN port for the internet bridge.');

	for (i = 0; i < ports.length; i++) {
		owner = portOwner(ports[i]);

		if (owner)
			return _('This port is already bound by the %s page; free it there first.').format(owner);
	}

	return true;
}

/*
 * Mirror of want_ipv6() in internet-apply. It has to agree with the script,
 * otherwise this page and the config it writes drift apart.
 */
function wantsIPv6() {
	switch (uci.get('onu-internet', 'config', 'ip_version')) {
	case 'ipv6':
	case 'ipv4_ipv6':
	case 'dual':
		return true;
	}

	return false;
}

/*
 * What the apply script builds from the current settings. Layer two devices are
 * not invented by the user, they are derived - showing them keeps this page and
 * internet-apply readable against each other.
 *
 * In UNTAG transparent mode there is no 8021q subinterface: the uplink itself
 * carries the service, so the ".vlan" part is dropped from every line.
 */
function derivedDevices() {
	var uplink = uci.get('onu-internet', 'config', 'uplink') || 'pon0';
	var vlan = uci.get('onu-internet', 'config', 'vlan');
	var tmode = uci.get('onu-internet', 'config', 'transparent_mode') || 'tag';
	var handoff = uci.get('onu-internet', 'config', 'handoff') || 'dedicated';
	var ports = selectedPorts();
	var handoffVlan = (tmode === 'tag') ? vlan : uci.get('onu-internet', 'config', 'trunk_vlan');

	if (uci.get('onu-internet', 'config', 'enabled') !== '1')
		return '-';

	var iface = (tmode === 'untag') ? uplink : '%s.%s'.format(uplink, vlan || '?');

	switch (uci.get('onu-internet', 'config', 'mode')) {
	case 'pppoe':
		return '%s (%s) -> pppoe-wan'.format(iface, VLAN_DEVICE);

	case 'dhcp':
		/* Only the dual-stack case gets a second interface: that is the one
		 * place a real DHCPv6 client is written. */
		return '%s (%s) -> wan%s'.format(iface, VLAN_DEVICE,
			wantsIPv6() ? ' + wan6' : '');

	default:
		if (handoff === 'shared')
			return '%s (%s) + %s -> br-lan'.format(iface, VLAN_DEVICE, ports.join(', ') || '?');
		if (handoff === 'trunk') {
			var downlinks = ports.map(function(port, index) {
				return '%s.%s (ct-wanup-d%s)'.format(port, handoffVlan || '?', index + 1);
			}).join(' + ');
			return '%s (%s) + %s -> %s; untagged LAN traffic stays on br-lan'.format(
				iface, VLAN_DEVICE, downlinks || '?', BRIDGE_DEVICE);
		}
		/* UNTAG bridge inlines the raw uplink into br-wanup: the Airoha kernel
		 * rejects a bridge nested in a bridge, so ct-wanup is not created there
		 * and the uplink itself is the bridge member. Show it directly. */
		if (tmode === 'untag')
			return '%s + LAN ports -> %s'.format(uplink, BRIDGE_DEVICE);
		return '%s (%s) + LAN ports -> %s'.format(iface, VLAN_DEVICE, BRIDGE_DEVICE);
	}
}

/*
 * The VLAN detection page on the diagnostics view hands a hit over as a query
 * argument. This page opens with that value already in the field, so the
 * operator only has to confirm it together with the mode, the credentials and
 * the LAN ports - and nothing is written to UCI before Save, exactly as if it
 * had been typed by hand.
 *
 * The value is a hint, not a fact: the scan can only prove that something
 * answered on that VLAN.
 */
function requestArgs() {
	var args = {};
	var search = (window.location.search || '').replace(/^\?/, '');

	if (!search)
		return args;

	search.split('&').forEach(function(pair) {
		var index, key, value;

		if (!pair)
			return;

		index = pair.indexOf('=');
		key = (index < 0) ? pair : pair.slice(0, index);
		value = (index < 0) ? '' : pair.slice(index + 1);

		try {
			args[decodeURIComponent(key)] = decodeURIComponent(value);
		}
		catch (e) {
			args[key] = value;
		}
	});

	return args;
}

function fireChange(element) {
	if (element)
		element.dispatchEvent(new Event('change', { bubbles: true }));
}

function syncBridgeHandoff(select, tmode) {
	var shared = select.querySelector('option[value="shared"]');
	var placeholder = select.querySelector('option[value=""]');
	var current = select.value;
	var tagged = tmode === 'tag';

	shared.hidden = shared.disabled = !tagged;
	if (!tagged && current === 'shared') {
		/* Never silently fall back to a dedicated port and lose LuCI access. */
		if (!placeholder) {
			placeholder = E('option', { value: '', disabled: '' }, _('Choose a LAN bridge mode'));
			select.insertBefore(placeholder, select.firstChild);
		}
		select.value = '';
	}
	else if (tagged && placeholder) {
		if (current === '')
			select.value = 'shared';
		placeholder.remove();
	}

	return select.value !== current;
}

/*
 * depends() removes and rebuilds rows on every change, so a field that was
 * hidden can appear a tick later. Retry instead of guessing a delay.
 */
function whenElement(id, callback, tries) {
	var element = document.getElementById(id);

	if (element)
		return callback(element);

	if ((tries || 0) <= 0)
		return;

	window.setTimeout(function() {
		whenElement(id, callback, tries - 1);
	}, 50);
}

function applyDetectedVlan() {
	var args = requestArgs();
	var untag = (args.untag === '1');
	var vlan = (args.vlan || '').replace(/[^0-9]/g, '');
	var id = parseInt(vlan, 10);

	if (!untag && !(id >= 1 && id <= 4094))
		return;

	/* The VLAN row only exists while the service is enabled. */
	whenElement('cbid.onu-internet.config.enabled', function(frame) {
		var enabled = frame.querySelector('input[type="checkbox"]');
		if (!enabled)
			return;

		if (!enabled.checked) {
			enabled.checked = true;
			fireChange(enabled);
		}

		whenElement('widget.cbid.onu-internet.config.transparent_mode', function(modeField) {
			modeField.value = untag ? 'untag' : 'tag';
			fireChange(modeField);

			if (args.mode === 'pppoe' || args.mode === 'dhcp') {
				whenElement('widget.cbid.onu-internet.config.mode', function(modeSelect) {
					modeSelect.value = args.mode;
					fireChange(modeSelect);
				}, 20);
			}

			if (untag) {
				ui.addNotification(null, E('p', {},
					_('The line answered without a VLAN tag, so transparent mode is set to UNTAG. Check the remaining fields and save.')), 'info');
				return;
			}

			whenElement('widget.cbid.onu-internet.config.vlan', function(field) {
				field.value = vlan;
				fireChange(field);
				field.focus();

				if (field.select)
					field.select();

				ui.addNotification(null, E('p', {},
					_('VLAN %s was filled in from the VLAN detection result. Check the remaining fields and save.').format(vlan)), 'info');
			}, 40);
		}, 20);
	}, 20);
}

return view.extend({
	load: function() {
		return Promise.all([
			network.getDevices(),
			uci.load('onu-internet'),
			uci.load('onu-iptv'),
			uci.load('onu-voice')
		]).then(function(results) {
			return results[0];
		});
	},

	render: function(devices) {
		var m, s, o, transparentMode, handoff, allLanPorts, lanPorts, current, taken;

		ensureStylesheet();

		/*
		 * One card. The map title is the page heading, so the section must not
		 * repeat it, and there is no tab here: the mode switch already hides
		 * half of the fields, and a second grouping on top of it would only
		 * hide where the fields actually live.
		 */
		m = new form.Map('onu-internet', _('ONU Internet'),
			_('The internet service carried by the PON uplink: either handed over as a bridge so a downstream router dials, or dialled by the ONT itself.'));
		m.readonly = !L.hasViewPermission();

		s = m.section(form.NamedSection, 'config', 'internet', _('Internet service'));
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', _('Enable'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('With the service off, no VLAN subinterface and no dialling interface is written, and the stock WAN interfaces of the network page are put back.');

		/*
		 * Transparent mode sits above the VLAN field because it governs whether
		 * the VLAN field is usable at all: TAG carries the service on an 8021q
		 * subinterface and needs a VLAN ID; UNTAG hands the raw uplink through
		 * and the VLAN field below is disabled.
		 *
		 * UNTAG is not "no VLAN ever": in bridged mode the tag is simply made by
		 * the router downstream, so its PPPoE/IPoE frames arrive tagged and
		 * internet-apply lets those 8021Q frames through the uplink.
		 */
		o = transparentMode = s.option(form.ListValue, 'transparent_mode', _('PON uplink VLAN'),
			_('Choose TAG when the operator specifies an Internet VLAN. UNTAG uses the raw PON uplink: a dedicated bridge can pass VLAN tags set by the downstream router, while DHCP and PPPoE on the ONU use untagged traffic.'));
		o.default = 'tag';
		o.rmempty = false;
		o.value('tag', _('TAG (operator VLAN)'));
		o.value('untag', _('UNTAG (raw uplink)'));
		o.depends('enabled', '1');

		o = s.option(form.Value, 'vlan', _('Internet VLAN'),
			_('The operator VLAN carrying the internet service. It becomes an 8021q subinterface of the uplink, never a member of br-lan.'));
		o.placeholder = '1-4094';
		o.datatype = 'range(1,4094)';
		o.rmempty = false;

		/*
		 * Hidden outright in UNTAG instead of greyed out. A disabled input
		 * still counts as an empty required field, so the page rejected the
		 * save with "must not be empty" even though UNTAG has no VLAN at all.
		 * depends() drops the whole row from the DOM in UNTAG, so there is
		 * nothing left to validate.
		 */
		o.depends({ enabled: '1', transparent_mode: 'tag' });

		/*
		 * In UNTAG mode the VLAN has no meaning. The row is hidden by
		 * depends(), and if the field is ever parsed anyway, the stored VLAN
		 * is dropped so internet-apply never sees one in UNTAG.
		 */
		o.cfgvalue = function(section_id) {
			if (uci.get('onu-internet', 'config', 'transparent_mode') === 'untag')
				return '';
			return uci.get('onu-internet', 'config', 'vlan') || '';
		};

		(function() {
			var origVlanParse = o.parse;
			o.parse = function(section_id) {
				if (this.section.formvalue(section_id, 'transparent_mode') === 'untag')
					return this.remove(section_id);

				return origVlanParse.call(this, section_id);
			};
		})();

		/* depends() hides the VLAN row in UNTAG. Say why, so the field does
		 * not look like it went missing. */
		o = s.option(form.DummyValue, '_untag_vlan_note', _('Internet VLAN'),
			_('In UNTAG mode the ONU does not configure an Internet VLAN on the PON uplink.'));
		o.cfgvalue = function() { return _('Not used'); };
		o.depends({ enabled: '1', transparent_mode: 'untag' });

		/*
		 * Internet mode (Bridged / DHCP / PPPoE) lives below the VLAN field:
		 * the VLAN identifies the service, the mode decides what is done with
		 * it. Order is cosmetic here - depends() resolves against the DOM, not
		 * the declaration order - but it keeps the reading order logical.
		 */
		o = s.option(form.ListValue, 'mode', _('Internet mode'),
			_('Choose Bridged to connect through a downstream router. Choose DHCP or PPPoE when the ONU itself should connect and route for the LAN.'));
		o.default = 'bridge';
		o.rmempty = false;
		o.value('bridge', _('Bridged'));
		o.value('dhcp', _('DHCP'));
		o.value('pppoe', _('PPPoE'));
		o.depends('enabled', '1');

		o = handoff = s.option(form.ListValue, 'handoff', _('LAN bridge mode'),
			_('This controls the LAN ports selected below. Untagged PPPoE with management is available only with TAG on the PON uplink.'));
		o.default = 'dedicated';
		o.rmempty = false;
		o.value('dedicated', _('Dedicated bridge (no management on this port)'));
		o.value('trunk', _('Tagged WAN with management'));
		o.value('shared', _('Untagged PPPoE with management'));
		o.depends({ enabled: '1', mode: 'bridge' });
		var renderHandoff = o.renderWidget;
		o.renderWidget = function(sectionId, optionIndex, cfgvalue) {
			var widget = renderHandoff.call(this, sectionId, optionIndex, cfgvalue);
			syncBridgeHandoff(widget.querySelector('select'), transparentMode.cfgvalue(sectionId) || transparentMode.default);
			return widget;
		};
		var parseHandoff = o.parse;
		o.parse = function(sectionId) {
			if (this.isActive(sectionId)) {
				var value = this.formvalue(sectionId);
				if (!value || (value === 'shared' && transparentMode.formvalue(sectionId) !== 'tag'))
					return Promise.reject(new Error(_('Choose a LAN bridge mode supported by the current PON uplink setting.')));
			}
			return parseHandoff.call(this, sectionId);
		};
		transparentMode.onchange = function(ev, sectionId, value) {
			var select = this.map.findElement('id', 'widget.' + handoff.cbid(sectionId));
			if (select && syncBridgeHandoff(select, value))
				fireChange(select);
		};

		o = s.option(form.Value, 'trunk_vlan', _('Downstream WAN VLAN'),
			_('Set the same VLAN ID on the downstream router WAN. When the PON uplink is set to TAG, the Internet VLAN ID is reused automatically.'));
		o.placeholder = '1-4094';
		o.datatype = 'range(1,4094)';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'bridge', transparent_mode: 'untag', handoff: 'trunk' });

		allLanPorts = (devices || []).map(function(device) {
			return device.getName();
		}).filter(function(name) {
			return /^lan[0-9]+$/.test(name);
		}).sort();

		/*
		 * A port the IPTV or the voice page already bound is not offered at
		 * all: two services cannot own one port, and offering it would only
		 * let the operator build a configuration internet-apply then refuses.
		 */
		taken = foreignPorts();
		lanPorts = allLanPorts.filter(function(name) {
			return taken.indexOf(name) < 0;
		});

		current = selectedPorts();

		/*
		 * form.MultiValue hands its choices to ui.Dropdown, whose render()
		 * runs Object.keys() on them. Registering no choice at all is fatal:
		 * form.js transformChoices() returns null when nothing was added,
		 * and the dropdown's own guard - typeof(choices) != 'object' - does
		 * not stop null, because typeof null is 'object'. Without devices
		 * named lan[0-9]+, which is every booting board before netifd has
		 * them and every stripped rootfs, the whole page would go down with
		 * "TypeError: Cannot convert undefined or null to object".
		 *
		 * The IPTV page gets away with it because form.ListValue renders
		 * through ui.Select, which normalises null to {}. Nothing can be
		 * picked here in that state either, so say so instead of rendering
		 * an empty picker.
		 */
		if (lanPorts.length || current.length) {
			/*
			 * Dedicated hand-over moves these ports out of br-lan. Management
			 * trunk leaves the parent ports in br-lan and uses only their tagged
			 * VLAN children for br-wanup, so the ONU remains manageable untagged.
			 */
			o = s.option(form.MultiValue, 'ports', _('LAN ports'),
				_('Select the ONU ports connected to the downstream router. For Tagged WAN, configure its WAN VLAN. For Untagged PPPoE, dial directly on its WAN port without a VLAN.'));
			lanPorts.forEach(function(name) {
				o.value(name);
			});
			current.forEach(function(name) {
				if (lanPorts.indexOf(name) < 0)
					o.value(name);
			});
			o.rmempty = false;
			o.display_size = allLanPorts.length || 3;
			o.validate = validatePorts;
			o.depends({ enabled: '1', mode: 'bridge' });
		}
		else {
			/*
			 * Nothing left to offer. Say which of the two reasons applies:
			 * no LAN port device at all, or every one of them already bound by
			 * the IPTV or the voice page.
			 */
			var reason = allLanPorts.length
				? _('Every LAN port is already bound by the IPTV or voice page. Free one there first.')
				: _('No LAN port devices are available to bridge.');

			o = s.option(form.DummyValue, '_ports', _('LAN ports'));
			o.cfgvalue = function() {
				return reason;
			};
			o.depends({ enabled: '1', mode: 'bridge' });
		}

		o = s.option(form.Flag, 'ipoe', _('Also carry native IPv4/IPv6'),
			_('Turn this on when the operator serves IPoE instead of PPPoE, otherwise only the PPPoE EtherTypes 0x8863 and 0x8864 are let through towards the uplink. In UNTAG bridging the same EtherTypes are also accepted inside the downstream router\'s 802.1Q tag.'));
		o.default = '0';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'bridge', handoff: 'dedicated' });
		o.depends({ enabled: '1', mode: 'bridge', handoff: 'trunk' });
		var parseIpoe = o.parse;
		o.parse = function(sectionId) {
			if (handoff.isActive(sectionId) && handoff.formvalue(sectionId) === 'shared') {
				return Promise.resolve(this.write(sectionId, '0'));
			}
			return parseIpoe.call(this, sectionId);
		};

		/*
		 * One picker for both dialled modes, because both really do offer the
		 * same two things. Where they differ is only where IPv6 comes from:
		 *
		 *   PPPoE: the session negotiates it. netifd raises its own virtual
		 *          wan_6 on the ppp interface and runs DHCPv6 there. Writing a
		 *          network.wan6 of our own used to put a *second* DHCPv6 client
		 *          on the same session, which is why internet-apply no longer
		 *          does it. Switching back to IPv4 only drops whatever wan6 is
		 *          left over - no help from this page is needed for that.
		 *
		 *   DHCP : there is no session to derive anything from, so the page
		 *          keeps the DHCPv6 client as a real wan6 interface.
		 *
		 * Two depends() calls are an OR, not an AND: one object means "all of
		 * these keys match", two calls mean "either of them".
		 */
		o = s.option(form.ListValue, 'ip_version', _('IP protocol version'),
			_('Dual stack over PPPoE takes IPv6 from the session itself; over DHCP it adds a DHCPv6 client asking for a prefix.'));
		o.default = 'ipv4';
		o.rmempty = false;
		o.value('ipv4', _('IPv4 only'));
		o.value('ipv4_ipv6', _('IPv4/IPv6 dual stack'));

		/*
		 * IPv6 only is no longer offered, but a configuration written by an
		 * older build may still carry it. Keep its entry so the picker never
		 * renders a value it does not know, which would silently fall back to
		 * the first choice and turn the running stack off on the next save.
		 */
		if (uci.get('onu-internet', 'config', 'ip_version') === 'ipv6')
			o.value('ipv6', _('IPv6 only (no longer offered)'));

		o.depends({ enabled: '1', mode: 'pppoe' });
		o.depends({ enabled: '1', mode: 'dhcp' });

		o = s.option(form.Value, 'username', _('PPPoE user name'),
			_('User name assigned by the operator.'));
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'pppoe' });

		o = s.option(form.Value, 'password', _('PPPoE password'));
		o.password = true;
		o.rmempty = true;
		o.depends({ enabled: '1', mode: 'pppoe' });

		o = s.option(form.Value, 'mtu', _('MTU'),
			_('MTU of the PPPoE interface, one PPPoE header below the Ethernet MTU.'));
		o.default = '1492';
		o.datatype = 'range(576,1500)';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'pppoe' });

		o = s.option(form.DummyValue, '_devices', _('Derived devices'),
			_('What internet-apply builds. Both are 15 characters or shorter, which is what netifd and the kernel accept.'));
		o.cfgvalue = derivedDevices;
		o.depends('enabled', '1');

		/*
		 * Hardware offload used to be a switch on this page. It moved to its
		 * own page, so there is nothing here any more: internet-apply still
		 * honours onu-internet.config.offload, which is what lets an existing
		 * configuration keep running unchanged until that page lands.
		 */

		/*
		 * No post-render wiring for the VLAN field any more: depends() hides
		 * the whole row in UNTAG, which is both simpler and safer than
		 * disabling it - a disabled required field still failed validation
		 * with "must not be empty".
		 *
		 * The only post-render work left is the value the VLAN detection page
		 * brought along, and it is applied after the tree exists, because the
		 * rows it touches are created by the form itself.
		 */
		return m.render().then(function(map) {
			if (!m.readonly)
				applyDetectedVlan();

			markPageTitle(map, 'globe');
			markSectionIcon(map, 'route');

			return map;
		});
	}
});
