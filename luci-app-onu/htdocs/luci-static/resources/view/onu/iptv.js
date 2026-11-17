// SPDX-License-Identifier: Apache-2.0

'use strict';
'require form';
'require network';
'require uci';
'require view';

var STYLESHEET = 'view/onu/onu.css';
var STYLESHEET_REV = '20261118b';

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

function validateIfname(sectionId, value) {
	if (!/^[A-Za-z0-9_.:-]{1,15}$/.test(value || ''))
		return _('Use a Linux network device name containing at most 15 characters.');

	return true;
}

function listPonDevices() {
	return uci.sections('pon', 'xpon').map(function(line) {
		return line.device || line['.name'];
	}).join(', ') || '-';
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

		ensureStylesheet();

		/*
		 * The map title is the page heading and the section carries the
		 * fields, so the section must not repeat it: two IPTV headings one
		 * below the other read as two different things. One description at the
		 * top says what the page does.
		 */
		m = new form.Map('onu-iptv', _('IPTV'),
			_('The IPTV VLANs are carried by the PON uplink and handed over to a set-top box or to a downstream router.'));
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

	
		o = s.option(form.Flag, 'enabled', _('Enable'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('In set-top box mode the selected LAN port stays out of br-lan for as long as the bridge is enabled.');
		enabledOption = o;

		o = s.option(form.ListValue, 'mode', _('Hand-over mode'));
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
			return /^(lan|wan|eth)[0-9]+$/.test(name);
		}).sort();

		currentTrunkPort = uci.get('onu-iptv', 'config', 'trunk_port');

		o = s.option(form.ListValue, 'trunk_port', _('Trunk port'),
			_('The port stays in br-lan. Tag the IPTV service VLAN on the switch uplink; on the set-top box port, use it untagged and set it as the PVID.'));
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
			_('Enter the service VLAN for this line. In single cable mode, IPTV traffic and upstream IGMP use this VLAN on the switch uplink.'));
		o.datatype = 'range(1,4094)';
		o.rmempty = false;
		o.depends('enabled', '1');

		/*
		 * The multicast VLAN belongs next to the service VLAN: leaving it
		 * empty is what makes the service VLAN carry multicast too, and the
		 * validator below rejects setting both to the same value.
		 */
		o = s.option(form.Value, 'multicast_vlan', _('ONU multicast VLAN'),
			_('Optional. Enter the separate PON multicast VLAN for this line. In single cable mode it only receives IPv4 UDP multicast, and the ONU sends subscribed streams on the IPTV service VLAN. Leave empty if there is no separate VLAN.'));
		o.datatype = 'range(1,4094)';
		o.rmempty = true;
		o.depends('enabled', '1');
		o.validate = function(sectionId, value) {
			var serviceVlan = this.section.formvalue(sectionId, 'service_vlan');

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

		o = s.option(form.Flag, 'igmp_snooping', _('Enable bridge IGMP snooping'),
			_('The bridge learns which ports joined a group. This is always enabled when single cable mode uses a separate ONU multicast VLAN.'));
		o.default = '1';
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Flag, 'igmp_proxy', _('Enable IGMP proxy'),
			_('The ONU joins the groups on behalf of the set-top box instead of bridging the reports. Set-top box mode only: a proxy has to terminate the VLAN, which single cable mode does not do.'));
		o.default = '0';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'bridge' });

		o = s.option(form.Flag, 'multicast_querier', _('Enable multicast querier'),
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

		o = s.option(form.Flag, 'mld_proxy', _('Enable MLD proxy'),
			_('The ONU joins the IPv6 groups on behalf of the set-top box. omcproxy proxies IGMP and MLD as one instance, so either switch starts the proxy and both must be off to stop it.'));
		o.default = '0';
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'bridge' });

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
		return m.render().then(function(node) {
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
		});
	}
});
