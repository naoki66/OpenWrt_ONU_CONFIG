// SPDX-License-Identifier: Apache-2.0

'use strict';
'require form';
'require network';
'require uci';
'require view';
'require view.onu.fields as onuFields';

var STYLESHEET = 'view/onu/onu.css';
var STYLESHEET_REV = '20261125n';

/* Fully qualified name of the protocol list: <config>.<section>.<option>. */
var PROTOCOL_OPTION = 'onu-voice.config.protocol';
var VOICE_DEVICE = 'ct-voice';

/*
 * The board carries a single FXS port, so there is no port to pick and no
 * line card: the port is identified by these three hardware facts and its
 * parameters live in the voice profile. Naming them here keeps the page and
 * the driver node the voice service opens readable against each other.
 */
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

function validateFlashHookRange(sectionId, value) {
	var minimum = parseInt(this.section.formvalue(sectionId, 'flashhook_min'), 10);

	/* An empty minimum is reported by its own required check; only compare
	   the two values when both are numbers. */
	if (isNaN(minimum) || parseInt(value, 10) > minimum)
		return true;

	return _('The maximum flash hook interval must be greater than the minimum one.');
}

/*
 * LuCI combines the keys of a single depends({ ... }) object with "and" while
 * treating repeated depends() calls as alternatives ("or"), so the protocol
 * switch and any nested constraint have to be spelled out as one object per
 * protocol value. A key containing a dot is resolved as cbid.<key>, which is
 * how an option living in another section is reached - here the protocol list
 * of the "config" section.
 */
function dependsOnProtocols(o, protocols, extra) {
	protocols.forEach(function(protocol) {
		var dep = {};

		dep[PROTOCOL_OPTION] = protocol;

		for (var name in extra || {})
			dep[name] = extra[name];

		o.depends(dep);
	});

	return o;
}

/* The H.248 block is only relevant for the H.248 protocol. */
function forH248(o, extra) {
	return dependsOnProtocols(o, [ 'h248' ], extra);
}

/* The SIP block serves both the softswitch and the IMS flavour. */
function forSip(o, extra) {
	return dependsOnProtocols(o, [ 'sip', 'ims_sip' ], extra);
}

/*
 * The derived device mirrors voice-apply per delivery mode:
 *   route  pon0.<vid> as the L3 ct-voice interface,
 *   bridge br-voice bridging the VLAN untagged to one dedicated LAN port,
 *   trunk  br-voice-mux handing the VLAN over tagged on a port that stays in
 *          br-lan.
 */
/* Ports the internet bridge currently owns, if any. */
function internetBridgePorts() {
	if (uci.get('onu-internet', 'config', 'enabled') !== '1' ||
		uci.get('onu-internet', 'config', 'mode') !== 'bridge')
		return [];

	return L.toArray(uci.get('onu-internet', 'config', 'ports'));
}

/*
 * Port exclusivity backstop in the UI, mirroring check_port_conflict() in
 * voice-apply: a dedicated port never meets another dedicated port or a trunk
 * port, while the voice trunk may share the IPTV trunk port on purpose.
 */
function validateVoicePort(sectionId, value) {
	/* Use the mode picked in the very same form, falling back to the saved one. */
	var mode = (this.section && this.section.formvalue(sectionId, 'mode')) ||
		uci.get('onu-voice', 'network', 'mode') || 'route';

	if (!value)
		return true;

	if (internetBridgePorts().indexOf(value) >= 0)
		return _('This port is used by the internet bridge; free it on the internet page first.');

	if (uci.get('onu-iptv', 'config', 'enabled') === '1') {
		if (uci.get('onu-iptv', 'config', 'mode') === 'bridge') {
			if (value === uci.get('onu-iptv', 'config', 'lan_port'))
				return _('This port is dedicated to the IPTV set-top box; free it on the IPTV page first.');
		} else if (mode === 'bridge' &&
				value === uci.get('onu-iptv', 'config', 'trunk_port')) {
			return _('This port is the IPTV trunk port; pick a different voice port.');
		}
	}

	return true;
}

/*
 * Ports another page owns and that must therefore not be offered here. The
 * voice trunk may share the IPTV trunk port on purpose - both stay in br-lan
 * and only carry tagged 8021q subinterfaces - so that one is foreign to the
 * dedicated voice port only.
 */
function foreignPorts(dedicated) {
	var ports = internetBridgePorts();

	if (uci.get('onu-iptv', 'config', 'enabled') === '1') {
		if (uci.get('onu-iptv', 'config', 'mode') === 'bridge')
			ports = ports.concat(L.toArray(uci.get('onu-iptv', 'config', 'lan_port')));
		else if (dedicated)
			ports = ports.concat(L.toArray(uci.get('onu-iptv', 'config', 'trunk_port')));
	}

	return ports.filter(function(port) {
		return !!port;
	});
}

/*
 * voice-apply refuses to share a VLAN with the internet or the IPTV page: two
 * services on one 8021q subinterface would end up in one zone and defeat the
 * isolation the voice zone exists for.
 */
function validateVoiceVlan(sectionId, value) {
	var vid = String(value || '');
	var netVlan = uci.get('onu-internet', 'config', 'vlan');
	var iptvVlans = [
		uci.get('onu-iptv', 'config', 'service_vlan'),
		uci.get('onu-iptv', 'config', 'multicast_vlan')
	];
	var i;

	if (uci.get('onu-iptv', 'config', 'mode') !== 'trunk')
		iptvVlans.push(uci.get('onu-iptv', 'config', 'igmp_vlan'));

	if (uci.get('onu-internet', 'config', 'enabled') === '1' && vid === String(netVlan))
		return _('This VLAN carries the internet service; pick a different one for voice.');

	if (uci.get('onu-iptv', 'config', 'enabled') === '1')
		for (i = 0; i < iptvVlans.length; i++)
			if (iptvVlans[i] && Number(vid) === Number(iptvVlans[i]))
				return _('This VLAN carries the IPTV service; pick a different one for voice.');

	return true;
}

/*
 * The dependencies above hide every option of the H.248 and SIP sections, but
 * LuCI still renders the two section containers, so switching the protocol
 * would leave an empty card behind. The same applies to the local-termination
 * cards (voice profile, digit map, codecs): in bridge and trunk modes the
 * voice VLAN is handed over at layer 2 and the ONU never parses signalling,
 * so those cards collapse as well. LuCI puts the "cbi-onu-voice-<name>" id on the
 * inner "cbi-section-node" element; the card to hide is the surrounding
 * "cbi-section" div which also carries the heading.
 */
function sectionCard(node, name) {
	/*
	 * A NamedSection whose name equals its UCI type (the h248 and sip
	 * sections below) makes LuCI stamp the same id, cbi-onu-voice-<name>, on both
	 * the outer .cbi-section card and the inner .cbi-section-node. Pin the
	 * selector to the card so the heading collapses with the body; fall back
	 * to the bare id if a future LuCI no longer carries the class.
	 */
	var card = node.querySelector('#cbi-onu-voice-' + name + '.cbi-section')
		|| node.querySelector('#cbi-onu-voice-' + name);

	return card && card.closest ? card.closest('.cbi-section') || card : card;
}

function markPageTitle(node, icon) {
	if (node && node.classList)
		node.classList.add('onu-settings');

	var h2 = node && node.querySelector(':scope > h2[name="content"]');

	if (h2)
		h2.setAttribute('data-onu-icon', icon);
}

function markSectionIcons(node) {
	var names = [ 'network', 'config', 'h248', 'sip', 'digitmap', 'codec' ];
	var i, card, section, h3;

	for (i = 0; i < names.length; i++) {
		card = sectionCard(node, names[i]);
		section = card && (card.classList && card.classList.contains('cbi-section') ? card :
			(card.closest ? card.closest('.cbi-section') : null));
		h3 = section && section.querySelector(':scope > h3');

		if (h3)
			h3.setAttribute('data-onu-icon', 'phone');
	}
}

function toggleProtocolSections(node, protocolOption, modeOption) {
	var h248 = sectionCard(node, 'h248');
	var sip = sectionCard(node, 'sip');
	var profile = sectionCard(node, 'config');
	var digitmap = sectionCard(node, 'digitmap');
	var codec = sectionCard(node, 'codec');
	var frame = node.querySelector('#cbi-onu-voice-config-protocol');
	var modeFrame = node.querySelector('#cbi-onu-voice-network-mode');

	function update() {
		var protocol = protocolOption ? protocolOption.formvalue('config') : null;
		var mode = (modeOption && modeOption.formvalue('network')) ||
			uci.get('onu-voice', 'network', 'mode') || 'route';
		var local = (mode === 'route');

		/* Guard every DOM access: an undefined card (section not rendered,
		   or a LuCI id scheme we did not anticipate) must never turn a render
		   into a thrown TypeError. */
		if (profile && profile.classList)
			profile.classList[local ? 'remove' : 'add']('hidden');

		if (digitmap && digitmap.classList)
			digitmap.classList[local ? 'remove' : 'add']('hidden');

		if (codec && codec.classList)
			codec.classList[local ? 'remove' : 'add']('hidden');

		if (h248 && h248.classList)
			h248.classList[(local && protocol === 'h248') ? 'remove' : 'add']('hidden');

		if (sip && sip.classList)
			sip.classList[(local && (protocol === 'sip' || protocol === 'ims_sip')) ? 'remove' : 'add']('hidden');
	}

	if (protocolOption)
		protocolOption.onchange = update;

	if (modeOption)
		modeOption.onchange = update;

	/* The native events bubble up to the option frame; LuCI's own
	   "widget-change" event is already wired through onchange above. */
	if (frame) {
		frame.addEventListener('change', update);
		frame.addEventListener('input', update);
	}

	if (modeFrame) {
		modeFrame.addEventListener('change', update);
		modeFrame.addEventListener('input', update);
	}

	update();
}

function serverOption(s, tab, name, title, descr) {
	var o = s.taboption(tab, form.Value, name, title, descr);

	o.datatype = 'or(hostname,ipaddr)';
	o.rmempty = true;

	return forSip(o);
}

function portOption(s, tab, name, title) {
	var o = s.taboption(tab, form.Value, name, title);

	o.datatype = 'range(1,65534)';
	o.default = '5060';
	o.rmempty = false;

	return forSip(o);
}

function transportOption(s, tab, name, title) {
	var o = s.taboption(tab, form.ListValue, name, title);

	o.default = 'udp';
	o.value('udp', _('UDP'));
	o.value('tcp', _('TCP'));
	o.value('tls', _('TLS'));
	o.rmempty = false;

	return forSip(o);
}

return view.extend({
	load: function() {
		/*
		 * The device list fills the LAN/trunk port selectors; internet and
		 * iptv are read for the VLAN and port exclusivity checks.
		 */
		return Promise.all([
			network.getDevices(),
			uci.load('onu-voice'),
			uci.load('onu-internet'),
			uci.load('onu-iptv')
		]).then(function(results) {
			return results[0];
		});
	},

	render: function(devices) {
		var m, s, o, protocolOption, modeOption, lanPorts, trunkPorts, currentPort;
		var dedicatedTaken, trunkTaken;

		ensureStylesheet();

		m = new form.Map('onu-voice', _('Voice settings'),
			_('Configure voice access, registration and call parameters.'));
		m.readonly = !L.hasViewPermission();

		/* ---------------------------------------------------------------- *
		 * Voice network                                                    *
		 * ---------------------------------------------------------------- */

		/*
	 * The carrier under the voice service. route mode keeps the VLAN an L3
	 * link of the ONU (ct-voice, own zone); bridge and trunk modes are pure L2
	 * hand-overs modelled on the IPTV page. The section is unsigned and lives
	 * before the profile so the topology is read before the signalling that
	 * rides on it.
	 */
		s = m.section(form.NamedSection, 'network', 'network', _('Voice network'),
			_('Configure the voice VLAN and delivery port.'));
		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', _('Enable voice service'));
		o.default = '0';
		o.rmempty = false;

		modeOption = o = s.option(form.ListValue, 'mode', _('Delivery mode'));
		o.default = 'route';
		o.rmempty = false;
		o.value('route', _('ONU gateway'));
		o.value('bridge', _('Dedicated port'));
		o.value('trunk', _('Single cable (VLAN tagged)'));
		o.description = _('ONU gateway uses the phone port. Dedicated port and single cable deliver voice to external equipment.');
		o.depends('enabled', '1');

		o = s.option(form.Value, 'uplink', _('Uplink device'));
		o.default = 'pon0';
		o.rmempty = false;
		o.validate = function(sectionId, value) {
			if (!/^[A-Za-z0-9_.:-]{1,15}$/.test(value || ''))
				return _('Use a Linux network device name containing at most 15 characters.');
			return true;
		};
		o.depends('enabled', '1');

		o = s.option(form.Value, 'vlan_id', _('VLAN ID'));
		o.datatype = 'range(1,4094)';
		o.placeholder = '1–4094';
		o.rmempty = false;
		o.validate = validateVoiceVlan;
		o.depends('enabled', '1');

		lanPorts = (devices || []).map(function(device) {
			return device.getName();
		}).filter(function(name) {
			return /^lan[0-9]+$/.test(name);
		}).sort();

		/*
		 * A port the internet or IPTV page already bound is not offered: one
		 * port cannot serve two services. The saved value is registered even
		 * when it is foreign, so a hand-edited configuration stays visible and
		 * validateVoicePort() reports it instead of silently dropping it.
		 */
		dedicatedTaken = foreignPorts(true);
		trunkTaken = foreignPorts(false);

		o = s.option(form.ListValue, 'lan_port', _('Voice LAN port'),
			_('Dedicated to voice equipment; device management is unavailable on this port.'));
		o.rmempty = false;
		lanPorts.filter(function(name) {
			return dedicatedTaken.indexOf(name) < 0;
		}).forEach(function(name) {
			o.value(name);
		});
		currentPort = uci.get('onu-voice', 'network', 'lan_port');
		if (currentPort && lanPorts.indexOf(currentPort) < 0)
			o.value(currentPort);
		o.validate = validateVoicePort;
		o.depends({ enabled: '1', mode: 'bridge' });

		trunkPorts = (devices || []).map(function(device) {
			return device.getName();
		}).filter(function(name) {
			return /^(lan|wan|eth)[0-9]+$/.test(name);
		}).sort();

		o = s.option(form.ListValue, 'trunk_port', _('Trunk port'),
			_('Carries tagged voice traffic and may share the IPTV trunk port.'));
		o.rmempty = false;
		trunkPorts.filter(function(name) {
			return trunkTaken.indexOf(name) < 0;
		}).forEach(function(name) {
			o.value(name);
		});
		currentPort = uci.get('onu-voice', 'network', 'trunk_port');
		if (currentPort && trunkPorts.indexOf(currentPort) < 0)
			o.value(currentPort);
		o.validate = validateVoicePort;
		o.depends({ enabled: '1', mode: 'trunk' });

		o = s.option(form.ListValue, 'proto', _('IP assignment'));
		o.default = 'dhcp';
		o.rmempty = false;
		o.value('dhcp', _('DHCP'));
		o.value('static', _('Static'));
		o.depends({ enabled: '1', mode: 'route' });

		o = s.option(form.Value, 'ipaddr', _('IP address'));
		o.datatype = 'ip4addr';
		o.placeholder = _('Provided by ISP');
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'route', proto: 'static' });

		o = s.option(form.Value, 'netmask', _('Subnet mask'));
		o.datatype = 'ip4addr';
		o.placeholder = _('Provided by ISP');
		o.rmempty = false;
		o.depends({ enabled: '1', mode: 'route', proto: 'static' });

		o = s.option(form.Value, 'gateway', _('Gateway'),
			_('Used for the voice network only.'));
		o.datatype = 'ip4addr';
		o.placeholder = _('Provided by ISP');
		o.rmempty = true;
		o.depends({ enabled: '1', mode: 'route', proto: 'static' });

		o = s.option(form.Value, 'dns', _('DNS servers'),
			_('Separate multiple addresses with spaces.'));
		o.datatype = 'list(ip4addr)';
		o.placeholder = _('Provided by ISP');
		o.rmempty = true;
		o.depends({ enabled: '1', mode: 'route', proto: 'static' });

		/* ---------------------------------------------------------------- *
		 * Voice profile                                                    *
		 * ---------------------------------------------------------------- */

		s = m.section(form.NamedSection, 'config', 'voice', _('Voice profile'));
		s.anonymous = true;
		s.addremove = false;

		protocolOption = o = s.option(form.ListValue, 'protocol', _('Voice protocol'));
		o.default = 'h248';
		o.value('h248', _('H.248'));
		o.value('sip', _('Softswitch SIP'));
		o.value('ims_sip', _('IMS SIP'));
		o.rmempty = false;

		o = s.option(form.ListValue, 'dtmf_method', _('DTMF transfer mode'));
		o.default = 'InBand';
		o.value('InBand', _('Transparent (in-band)'));
		o.value('RFC2833', _('RFC 2833'));
		o.rmempty = false;

		o = s.option(form.Value, 'dtmf_payload', _('Payload type value'));
		o.datatype = 'range(96,127)';
		o.default = '97';
		o.rmempty = false;
		o.depends('dtmf_method', 'RFC2833');

		o = s.option(form.ListValue, 'clip_mode', _('Calling line identification'));
		o.default = 'FSK';
		o.value('FSK', _('FSK'));
		o.rmempty = false;

		o = s.option(form.Value, 'flashhook_min', _('Flash hook minimum (ms)'));
		o.datatype = 'uinteger';
		o.default = '90';
		o.rmempty = false;

		o = s.option(form.Value, 'flashhook_max', _('Flash hook maximum (ms)'));
		o.datatype = 'uinteger';
		o.default = '500';
		o.rmempty = false;
		o.validate = validateFlashHookRange;

		o = s.option(form.Value, 'hanging_reminder_tone_timer', _('Hanging reminder tone timer (s)'));
		o.datatype = 'range(1,3600)';
		o.default = '40';
		o.rmempty = false;

		o = s.option(form.Value, 'busy_tone_timer', _('Busy tone timer (s)'));
		o.datatype = 'range(1,3600)';
		o.default = '40';
		o.rmempty = false;

		o = s.option(form.Value, 'no_answer_timer', _('No answer timer (s)'));
		o.datatype = 'range(1,3600)';
		o.default = '60';
		o.rmempty = false;

		o = s.option(form.ListValue, 'codec_prefer_rule', _('Codec negotiation rule'));
		o.default = 'RemoteFirst';
		o.value('RemoteFirst', _('Remote first'));
		o.value('LocalFirst', _('Local first'));
		o.rmempty = false;

		o = s.option(form.ListValue, 'fax_mode', _('Fax codec'));
		o.default = 'g711';
		o.value('t38', _('T.38'));
		o.value('g711', _('G.711'));
		o.rmempty = false;

		o = s.option(form.ListValue, 'fax_negotiation', _('Fax negotiation mode'));
		o.default = 'all';
		o.value('all', _('T.30 full control'));
		o.value('other', _('T.30 auto negotiation'));
		o.rmempty = false;
		o.depends('fax_mode', 'g711');

		o = s.option(form.Flag, 'time_sync', _('Synchronize the phone clock'));
		o.default = '0';
		o.rmempty = false;

		/*
		 * The FXS port itself. There is exactly one, so instead of a line
		 * card listing ports there are three read-only rows naming it and
		 * the per-port options follow directly in this profile.
		 */


		o = forSip(s.option(form.Value, 'auth_username', _('Authentication user name')));
		o.rmempty = true;

		o = forSip(s.option(form.Value, 'auth_password', _('Authentication password')));
		o.password = true;
		o.rmempty = true;

		o = forSip(s.option(form.Value, 'phone_number', _('Phone number')));
		o.rmempty = true;

		o = s.option(form.Value, 'transmit_gain', _('Transmit gain (dB)'));
		o.datatype = 'range(-14,6)';
		o.default = '0';
		o.rmempty = false;

		o = s.option(form.Value, 'receive_gain', _('Receive gain (dB)'));
		o.datatype = 'range(-14,6)';
		o.default = '0';
		o.rmempty = false;

		o = s.option(form.Flag, 'echo_cancellation', _('Enable echo cancellation'),
			_('Cancel the echo the phone side feeds back into the network.'));
		o.default = '1';
		o.rmempty = false;

		/* ---------------------------------------------------------------- *
		 * H.248                                                            *
		 * ---------------------------------------------------------------- */

		s = m.section(form.NamedSection, 'h248', 'h248', _('H.248'));
		s.anonymous = true;
		s.addremove = false;
		s.tab('basic', _('Basic settings'));
		s.tab('resource', _('Resources'));
		s.tab('advanced', _('Advanced settings'));
	s.tab('heartbeat', _('Heartbeat'));

	/*
	 * Keep at least one ungated element inside the tabbed card. Every other
	 * H.248 option is hidden by its protocol depends, so when the voice
	 * protocol is SIP/IMS the whole card is collapsed with all tab panes
	 * empty; ui.tabs.initTabGroup() then fails to pick a non-empty pane and
	 * throws "Cannot read properties of undefined (reading 'classList')".
	 * An always-present note guarantees a non-empty pane in every protocol
	 * state.
	 */
	s.taboption('basic', form.DummyValue, '_protocol', _('Protocol')).default = 'H.248';

	o = forH248(s.taboption('basic', form.ListValue, 'message_encoding', _('Message encoding')));
		o.default = 'ASN.1';
		o.value('ABNF', _('Text (ABNF)'));
		o.value('ASN.1', _('Binary (ASN.1)'));
		o.rmempty = false;

		o = forH248(s.taboption('basic', form.Value, 'primary_server', _('Primary server address')));
		o.datatype = 'or(hostname,ipaddr)';
		o.rmempty = true;

		o = forH248(s.taboption('basic', form.Value, 'primary_port', _('Primary server port')));
		o.datatype = 'range(1,65534)';
		o.default = '2944';
		o.rmempty = false;

		o = forH248(s.taboption('basic', form.Value, 'standby_server', _('Standby server address')));
		o.datatype = 'or(hostname,ipaddr)';
		o.rmempty = true;

		o = forH248(s.taboption('basic', form.Value, 'standby_port', _('Standby server port')));
		o.datatype = 'range(1,65534)';
		o.default = '2944';
		o.rmempty = false;

		o = forH248(s.taboption('basic', form.ListValue, 'registration_mode', _('MG registration mode')));
		o.default = 'domain';
		o.value('ip', _('IP address'));
		o.value('domain', _('MG domain name'));
		o.value('device', _('Device name'));
		o.rmempty = false;

	o = forH248(s.taboption('basic', form.Value, 'domain', _('Domain name')), { registration_mode: 'domain' });
	o.datatype = 'maxlength(64)';
	o.description = _('Up to %d characters.').format(64);
	onuFields.limit(o, 64);
	o.rmempty = true;
	forH248(o, { registration_mode: 'device' });

		o = forH248(s.taboption('basic', form.Value, 'mg_port', _('MG port')));
		o.datatype = 'range(1,65534)';
		o.default = '2944';
		o.rmempty = false;

		o = forH248(s.taboption('basic', form.ListValue, 'authentication', _('Authentication method')));
		o.default = 'none';
		o.value('none', _('None'));
		o.value('md5', _('MD5'));
		o.rmempty = false;

		o = forH248(s.taboption('basic', form.Value, 'physical_term_prefix', _('Physical termination prefix')));
		o.default = 'A0';
		o.rmempty = true;

		o = forH248(s.taboption('resource', form.Value, 'rtp_prefix', _('RTP ephemeral termination prefix')));
		o.datatype = 'maxlength(64)';
		o.description = _('Up to %d characters.').format(64);
		onuFields.limit(o, 64);
		o.default = 'RTP/';
		o.rmempty = true;

		o = forH248(s.taboption('resource', form.Value, 'ephemeral_term_start', _('First ephemeral termination')));
		o.datatype = 'range(0,99999)';
		o.default = '0';
		o.rmempty = false;

		o = forH248(s.taboption('resource', form.ListValue, 'ephemeral_term_align', _('Ephemeral termination alignment')));
		o.default = 'aligned';
		o.value('aligned', _('Aligned'));
		o.value('unaligned', _('Unaligned'));
		o.rmempty = false;

		o = forH248(s.taboption('resource', form.Value, 'ephemeral_term_digits', _('Ephemeral termination digit length')));
		o.datatype = 'range(0,10)';
		o.default = '3';
		o.rmempty = false;

		o = forH248(s.taboption('resource', form.Value, 'ephemeral_term_count', _('Number of ephemeral terminations')));
		o.datatype = 'range(0,1000)';
		o.default = '2';
		o.rmempty = false;

		o = forH248(s.taboption('advanced', form.Flag, 'ack_enabled', _('Enable ACK messages')));
		o.default = '0';
		o.rmempty = false;

		o = forH248(s.taboption('advanced', form.Value, 'long_timer', _('Transaction long timer (ms)')));
		o.datatype = 'range(1000,30000)';
		o.default = '30000';
		o.rmempty = false;

		o = forH248(s.taboption('advanced', form.Value, 'pending_timer', _('Pending timer (ms)')));
		o.datatype = 'range(1000,20000)';
		o.default = '1000';
		o.rmempty = false;

		o = forH248(s.taboption('advanced', form.Value, 'retransmit_timer', _('Retransmission timer (ms)')));
		o.datatype = 'range(1000,20000)';
		o.default = '1000';
		o.rmempty = false;

		o = forH248(s.taboption('advanced', form.Value, 'retransmit_count', _('Transaction retransmission count')));
		o.datatype = 'range(1,10)';
		o.default = '6';
		o.rmempty = false;

		o = forH248(s.taboption('advanced', form.Value, 'retransmit_interval', _('Transaction retransmission interval (s)')));
		o.datatype = 'range(1,10)';
		o.default = '4';
		o.rmempty = false;

		o = forH248(s.taboption('advanced', form.Value, 'retransmit_duration', _('Transaction retransmission duration (s)')));
		o.datatype = 'range(1,60)';
		o.default = '25';
		o.rmempty = false;

		o = forH248(s.taboption('advanced', form.Value, 'reregister_period', _('Re-registration period (s)')));
		o.datatype = 'range(1,300)';
		o.default = '30';
		o.rmempty = false;

		o = forH248(s.taboption('heartbeat', form.ListValue, 'heartbeat_mode', _('Heartbeat mode')));
		o.default = 'active';
		o.value('off', _('Off'));
		o.value('active', _('Active'));
		o.value('passive', _('Passive'));
		o.rmempty = false;

	o = forH248(s.taboption('heartbeat', form.Value, 'heartbeat_period', _('Heartbeat period (s)')), { heartbeat_mode: 'active' });
	o.datatype = 'range(0,600)';
	o.default = '60';
	o.rmempty = false;
	forH248(o, { heartbeat_mode: 'passive' });

	o = forH248(s.taboption('heartbeat', form.Value, 'heartbeat_count', _('Heartbeat count'),
		_('Consecutive missed heartbeats before the registration is refreshed.')), { heartbeat_mode: 'active' });
	o.datatype = 'range(1,10)';
	o.default = '3';
	o.rmempty = false;
	forH248(o, { heartbeat_mode: 'passive' });

		/* ---------------------------------------------------------------- *
		 * SIP                                                              *
		 * ---------------------------------------------------------------- */

		s = m.section(form.NamedSection, 'sip', 'sip', _('SIP'));
		s.anonymous = true;
		s.addremove = false;
		s.tab('server', _('Servers'));
		s.tab('standby', _('Standby servers'));
		s.tab('advanced', _('Advanced settings'));
		s.tab('heartbeat', _('Heartbeat'));

	/*
	 * Same rationale as the H.248 card above: every SIP option is gated on the
	 * SIP protocols, so when the voice protocol is H.248 the card collapses
	 * with empty tab panes and ui.tabs.initTabGroup() would throw. The note
	 * keeps a pane non-empty in every protocol state.
	 */
	s.taboption('server', form.DummyValue, '_protocol', _('Protocol')).default = _('SIP / IMS SIP');

		serverOption(s, 'server', 'proxy_server', _('Proxy server'));
		portOption(s, 'server', 'proxy_port', _('Proxy server port'));
		transportOption(s, 'server', 'proxy_transport', _('Proxy server transport'));

		serverOption(s, 'server', 'register_server', _('Registrar server'));
		portOption(s, 'server', 'register_port', _('Registrar server port'));
		transportOption(s, 'server', 'register_transport', _('Registrar server transport'));

		serverOption(s, 'server', 'outbound_server', _('Outbound proxy server'),
			_('Address of the outbound proxy. Leave empty to send requests straight to the proxy server.'));
		portOption(s, 'server', 'outbound_port', _('Outbound proxy port'));

		serverOption(s, 'server', 'home_domain', _('Home gateway domain'));
		portOption(s, 'server', 'home_domain_port', _('Home gateway domain port'));
		transportOption(s, 'server', 'home_domain_transport', _('Home gateway domain transport'));

		serverOption(s, 'standby', 'standby_proxy_server', _('Standby proxy server'));
		portOption(s, 'standby', 'standby_proxy_port', _('Standby proxy server port'));
		transportOption(s, 'standby', 'standby_proxy_transport', _('Standby proxy server transport'));

		serverOption(s, 'standby', 'standby_register_server', _('Standby registrar server'));
		portOption(s, 'standby', 'standby_register_port', _('Standby registrar server port'));
		transportOption(s, 'standby', 'standby_register_transport', _('Standby registrar server transport'));

		serverOption(s, 'standby', 'standby_outbound_server', _('Standby outbound proxy server'));
		portOption(s, 'standby', 'standby_outbound_port', _('Standby outbound proxy port'));

		o = forSip(s.taboption('advanced', form.Value, 'signalling_dscp', _('Signalling DSCP')));
		o.datatype = 'range(0,63)';
		o.default = '0';
		o.rmempty = false;

		o = forSip(s.taboption('advanced', form.Value, 'media_dscp', _('Media DSCP')));
		o.datatype = 'range(0,63)';
		o.default = '0';
		o.rmempty = false;

		o = forSip(s.taboption('advanced', form.Value, 'register_period', _('Registration period (s)')));
		o.datatype = 'uinteger';
		o.default = '3600';
		o.rmempty = false;

		o = forSip(s.taboption('advanced', form.Value, 'register_retry_period', _('Registration retry period (s)')));
		o.datatype = 'uinteger';
		o.default = '60';
		o.rmempty = false;

		o = forSip(s.taboption('advanced', form.Value, 'session_update_period', _('Session update period (min)')));
		o.datatype = 'uinteger';
		o.default = '30';
		o.rmempty = false;

		o = forSip(s.taboption('advanced', form.Value, 'min_session_update_period', _('Minimum session update period (min)')));
		o.datatype = 'uinteger';
		o.default = '1';
		o.rmempty = false;

		o = forSip(s.taboption('heartbeat', form.Flag, 'heartbeat_enabled', _('Enable heartbeat')));
		o.default = '0';
		o.rmempty = false;

	o = forSip(s.taboption('heartbeat', form.Value, 'heartbeat_period', _('Heartbeat period (s)')), { heartbeat_enabled: '1' });
	o.datatype = 'uinteger';
	o.default = '60';
	o.rmempty = false;

	o = forSip(s.taboption('heartbeat', form.Value, 'heartbeat_timeout_count', _('Heartbeat timeout count')), { heartbeat_enabled: '1' });
	o.datatype = 'uinteger';
	o.default = '3';
	o.rmempty = false;

	o = forSip(s.taboption('heartbeat', form.ListValue, 'heartbeat_mode', _('Heartbeat mode')), { heartbeat_enabled: '1' });
	o.default = 'active';
	o.value('active', _('Active'));
	o.value('passive', _('Passive'));
	o.rmempty = false;

		/* ---------------------------------------------------------------- *
		 * Digit map                                                        *
		 * ---------------------------------------------------------------- */

		s = m.section(form.NamedSection, 'digitmap', 'digitmap', _('Digit map'));
		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', _('Enable dial plan'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.ListValue, 'match_mode', _('Matching mode'));
		o.default = 'min';
		o.value('max', _('Longest match'));
		o.value('min', _('Shortest match'));
		o.rmempty = false;

		o = s.option(form.Value, 'offhook_timer', _('Off-hook without dialling timer (s)'));
		o.datatype = 'range(10,20)';
		o.default = '15';
		o.rmempty = false;

		o = s.option(form.Value, 'short_timer', _('Inter-digit short timer (s)'));
		o.datatype = 'range(1,60)';
		o.default = '5';
		o.rmempty = false;

		o = s.option(form.Value, 'long_timer', _('Inter-digit long timer (s)'));
		o.datatype = 'range(1,60)';
		o.default = '16';
		o.rmempty = false;

		o = s.option(form.TextValue, 'digit_map', _('Dial plan patterns'),
			_('Separate patterns with |. Leave empty for the server default.'));
		o.rows = 4;
		o.monospace = true;
		o.rmempty = true;
		o.placeholder = _('Optional');

		/* ---------------------------------------------------------------- *
		 * Codecs                                                           *
		 * ---------------------------------------------------------------- */

		/*
		 * One FXS port means one codec list: a table of codecs is enough,
		 * there is no port column to pick from any more.
		 */
		s = m.section(form.TableSection, 'codec', _('Codecs'),
			_('Codecs offered by the FXS port, ordered by priority.'));
		s.anonymous = true;
		s.addremove = true;

		o = s.option(form.ListValue, 'codec', _('Codec'));
		o.value('G.711ALaw', _('G.711 A-law'));
		o.value('G.711MuLaw', _('G.711 u-law'));
		o.value('G.722', _('G.722'));
		o.value('G.729', _('G.729'));
		o.rmempty = false;

		o = s.option(form.ListValue, 'packetization', _('Packetization period (ms)'));
		o.default = '20';
		o.value('10', '10');
		o.value('20', '20');
		o.value('30', '30');
		o.rmempty = false;

		o = s.option(form.Value, 'priority', _('Priority'),
			_('Lower values are offered first.'));
		o.datatype = 'uinteger';
		o.default = '1';
		o.rmempty = false;

		return m.render().then(function(node) {
			toggleProtocolSections(node, protocolOption, modeOption);
			markPageTitle(node, 'phone');
			markSectionIcons(node);

			return node;
		});
	}
});
