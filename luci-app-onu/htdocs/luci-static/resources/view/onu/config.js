// SPDX-License-Identifier: Apache-2.0

'use strict';
'require form';
'require uci';
'require view';
'require view.onu.mode as ponMode';

var STYLESHEET = 'view/onu/onu.css';
var STYLESHEET_REV = '20261122a';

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

/* Printable ASCII keeps JavaScript character counts equal to wire byte counts. */
function validatePrintableAscii(value, minimum, maximum) {
	if (value == null || value === '')
		return true;

	if (!/^[\x20-\x7e]+$/.test(value))
		return _('Only printable ASCII characters are allowed.');

	if (value.length < minimum || value.length > maximum) {
		if (minimum === maximum)
			return _('The value must contain exactly %d bytes.').format(maximum);

		return _('The value must contain between %d and %d bytes.')
			.format(minimum, maximum);
	}

	return true;
}

function asciiLength(minimum, maximum) {
	return function(sectionId, value) {
		return validatePrintableAscii(value, minimum, maximum);
	};
}

function configureLoidPadding(option) {
	option.default = 'auto';
	option.rmempty = true;
	option.value('auto', _('Protocol default'));
	option.value('leading', _('Leading zeros (right-aligned LOID)'));
	option.value('trailing', _('Trailing zeros (left-aligned LOID)'));
	option.description = _('OMCI defaults to trailing zeros, and EPON CTC defaults to leading zeros.');
}

/*
 * ponctl accepts a text Registration-ID of at most 36 bytes, a raw 72-digit
 * hex value, or the explicit hex: form. Keep the browser check on the same
 * contract: a raw 72-digit value is the common operator format and must not be
 * rejected by the 36-byte text limit.
 */
function validateRegistrationId(value) {
	var text, raw;

	if (value == null || value === '')
		return true;

	if (!/^[\x20-\x7e]+$/.test(value))
		return _('Only printable ASCII characters are allowed.');

	raw = value.match(/^hex:(.*)$/);
	if (raw) {
		return /^[0-9a-fA-F]{72}$/.test(raw[1]) ? true :
			_('The hex Registration-ID must contain exactly 72 hex digits.');
	}

	if (/^[0-9a-fA-F]{72}$/.test(value))
		return true;

	text = value.replace(/^text:/, '');
	if (text.length < 1 || text.length > 36)
		return _('The Registration-ID must contain between 1 and 36 bytes of text, or 72 hex digits.');

	return true;
}

function isEponMode(mode) {
	return (mode || '').indexOf('epon-') === 0;
}

function sectionUsesEpon(sectionId) {
	var line = uci.get('pon', sectionId, 'line');

	return isEponMode(uci.get('pon', line, 'mode'));
}

/*
 * The OMCI and EPON OAM identity blocks are both registered on the map, but only
 * one matches the selected line mode. The section filter already drops the inner
 * fields of the irrelevant block, yet LuCI still renders its card with the
 * "no configuration available" placeholder. Hide the whole card so the user
 * never sees the empty block; visibility tracks the Line mode dropdown.
 */
function modeSectionCard(node, name) {
	var card = node.querySelector('#cbi-pon-' + name) ||
		node.querySelector('[id^="cbi-pon-' + name + '"]');

	return card ? (card.closest('.cbi-section') || card) : null;
}

function toggleModeSections(node, modeOption) {
	var omci = modeSectionCard(node, 'omci');
	var oam = modeSectionCard(node, 'oam');

	function readMode() {
		/* 1) Live <select> inside the rendered map: tracks the dropdown
		      immediately, on first render and after a change. Search the map
		      root directly instead of modeOption.node, which is not reliably
		      populated in every LuCI build. */
		var sels = node.querySelectorAll('select');
		for (var i = 0; i < sels.length; i++) {
			if ((sels[i].id || '').indexOf('mode') !== -1 && sels[i].value)
				return sels[i].value;
		}

		/* 2) Saved UCI value, read exactly like the section filter
		      (sectionUsesEpon) does, so the post-apply state is always right
		      even if the option node is not resolvable. */
		var lines = uci.sections('pon', 'xpon') || [];
		for (var j = 0; j < lines.length; j++) {
			var sid = lines[j].name || lines[j]['.name'] || lines[j].sid;
			var m = uci.get('pon', sid, 'mode');

			if (m)
				return m;
		}

		if (modeOption && modeOption.sid) {
			try {
				var v = modeOption.formvalue(modeOption.sid);

				if (v)
					return v;
			} catch (e) {}
		}

		return null;
	}

	function update() {
		var epon = isEponMode(readMode());

		if (omci)
			omci.classList[epon ? 'add' : 'remove']('hidden');

		if (oam)
			oam.classList[epon ? 'remove' : 'add']('hidden');
	}

	if (modeOption)
		modeOption.onchange = update;

	/* Attach directly to the mode <select> as a backup trigger. */
	var sels = node.querySelectorAll('select');
	for (var k = 0; k < sels.length; k++) {
		if ((sels[k].id || '').indexOf('mode') !== -1) {
			sels[k].addEventListener('change', update);
			sels[k].addEventListener('input', update);
			break;
		}
	}

	update();
}

function markPageTitle(node, icon) {
	var h2 = node && node.querySelector(':scope > h2[name="content"]');

	if (h2)
		h2.setAttribute('data-onu-icon', icon);
}

function markSectionIcons(node, mapping) {
	var key, icon, card, section, h3;

	for (key in mapping) {
		icon = mapping[key];
		card = node.querySelector('#cbi-' + key) ||
			node.querySelector('[id^="cbi-' + key + '"]');
		section = card && (card.classList.contains('cbi-section') ? card : card.closest('.cbi-section'));
		h3 = section && section.querySelector(':scope > h3');

		if (h3)
			h3.setAttribute('data-onu-icon', icon);
	}
}

return view.extend({
	render: function() {
		var m, s, o, modeOption;

		ensureStylesheet();

		m = new form.Map('pon', _('Authentication'),
			_('PON line mode and credentials used to register the ONU with the OLT.'));
		m.readonly = !L.hasViewPermission();

		s = m.section(form.TypedSection, 'xpon', _('PON Mode'));
		s.anonymous = true;
		s.addremove = false;
		s.description = _('Changing the PON line mode requires a system reboot. Save and apply the configuration before rebooting.');

		/*
		 * The ONU class travels in the carrier ONU capability ME, and the
		 * carriers do not share one: Telecom defines class 0xFFF9 and Unicom
		 * 0xFFB1, each carrying the operator ID, the spec version, the ONU type
		 * and the Tx power control in that order. Which of them a line offers -
		 * and what it reports in it - describes how the line registers with the
		 * operator, so both options sit with the line mode rather than in the
		 * OMCI compatibility tab.
		 */
		o = s.option(form.ListValue, 'carrier', _('Operator profile'));
		o.default = 'auto';
		o.rmempty = false;
		o.value('auto', _('Automatic'));
		o.value('ctc', _('China Telecom'));
		o.value('cuc', _('China Unicom'));
		o.value('cmcc', _('China Mobile'));
		o.description = _('Which carrier capability ME the line offers. Telecom and Unicom both define one; no reference defines a China Mobile one, so that profile keeps the standard MIB.');

		o = s.option(form.ListValue, 'onu_type', _('ONU type'));
		o.default = '1';
		o.rmempty = false;
		o.value('0', _('SFU'));
		o.value('1', _('HGU'));
		o.value('2', _('SBU'));
		o.description = _('ONU class reported to the OLT in the capability ME: 0 SFU, 1 HGU (default), 2 SBU.');

		o = s.option(form.ListValue, 'mode', _('Line mode'));
		o.default = 'xgpon';
		o.rmempty = false;
		o.value('gpon', _('GPON 2.5G/1.25G'));
		o.value('xgpon', _('XG-PON 10G/2.5G'));
		o.value('xgspon', _('XGS-PON 10G/10G'));
		o.value('epon-1g', _('EPON 1G/1G'));
		o.value('epon-10g-1g', _('10G-EPON 10G/1G'));
		o.value('epon-10g-10g', _('10G-EPON 10G/10G'));
		o.description = _('Choose the mode according to the carrier\'s requirements. Changing it requires a system reboot; restarting the PON interface is insufficient.');
		modeOption = o;

	s = m.section(form.TypedSection, 'omci', _('OMCI settings'),
		_('The ONU identity reported over OMCI is configured on the hardware identity page.'));
	s.anonymous = true;
	s.addremove = false;
	s.filter = function(sectionId) {
		return !sectionUsesEpon(sectionId);
	};
	s.tab('authentication', _('Authentication'));
	s.tab('compatibility', _('Compatibility'));

	o = s.taboption('authentication', form.ListValue, 'auth_mode', _('Authentication mode'),
		_('LOID auth: LOID + optional password. Password auth: registration ID only, no LOID.'));
	o.default = 'loid';
	o.rmempty = false;
	/*
	 * The status page uses the same words for the LOID authentication *result*;
	 * the context keeps these two translations apart.
	 */
	o.value('loid', _('LOID authentication', 'PON authentication mode'));
	o.value('password', _('Password authentication', 'PON authentication mode'));

	/*
	 * Visible for LOID authentication and for configurations written before the
	 * mode existed: two depends calls are an OR, so hiding them would strand the
	 * LOID of an installation that never learned the option.
	 */
	o = s.taboption('authentication', form.Value, 'loid', _('LOID'));
	/*
	 * The field stays removable so a legacy password-only configuration can
	 * save without one; the validator below is what requires it in LOID mode.
	 */
	o.rmempty = true;
	o.depends('auth_mode', 'loid');
	o.depends('auth_mode', '');
	o.validate = function(sectionId, value) {
		var mode = this.section.formvalue(sectionId, 'auth_mode');

		/*
		 * LOID authentication without a LOID sends an all-zero credential and
		 * always fails at the OLT. Requiring it here keeps that state out of
		 * UCI; a line that authenticates by registration ID selects password
		 * mode instead.
		 */
		if (mode === 'loid' && !value)
			return _('LOID is required when LOID authentication is selected.');

		return validatePrintableAscii(value, 1, 24);
	};

	o = s.taboption('authentication', form.Value, 'loid_password', _('LOID password'),
		_('Leave empty for pure LOID authentication; set it only when the OLT asks for a password next to the LOID.'));
	o.password = true;
	o.rmempty = true;
	o.depends('auth_mode', 'loid');
	o.depends('auth_mode', '');
	o.validate = asciiLength(1, 12);

	/*
	 * The registration ID is an authentication credential, so it belongs with the
	 * LOID it competes with rather than next to the line's serial number. The
	 * legacy xpon location is migrated by /etc/init.d/pon, so this field only
	 * reads and writes the OMCI section.
	 */
	o = s.taboption('authentication', form.Value, 'registration_id', _('Registration-ID'));
	o.rmempty = true;
	o.depends('auth_mode', 'password');
	o.validate = function(sectionId, value) {
		return validateRegistrationId(value);
	};
	o.cfgvalue = function(sectionId) {
		return uci.get('pon', sectionId, 'registration_id') || '';
	};
	o.description = _('Leave empty to use the driver default. Enter none to send an all-zero Registration-ID.');

	/*
	 * The OMCC version tells the OLT which OMCI baseline the ONU speaks. The
	 * list is ordered oldest to newest so the "when to try something else"
	 * reading follows the dropdown top to bottom; the default stays 0xb0.
	 */
	o = s.taboption('compatibility', form.ListValue, 'omcc_version', _('OMCC version'));
	o.value('0x86', '0x86');
	o.value('0xa0', '0xa0');
	o.value('0xa8', '0xa8');
	o.value('0xb0', '0xb0');
	o.value('0xb4', '0xb4');
	o.default = '0xb0';
	o.rmempty = false;
	o.description = _('0x86: Huawei OLT incompatible with old or third-party ONUs | 0xA0: early GPON baseline | 0xA8: G.984 evolution, common on ZTE and Fiberhome | 0xB0: Huawei new-firmware default | 0xB4: enhanced version for newer Huawei and Nokia OLTs.');

	o = s.taboption('compatibility', form.Flag, 'disable_enhanced_security', _('Disable enhanced security (Class 332)'));
	o.default = '0';
	o.rmempty = true;

	o = s.taboption('compatibility', form.Flag, 'disable_ctc_loid_auth', _('Hide CTC LOID Authentication (0xFFFA)'));
	o.default = '0';
	o.rmempty = true;

	o = s.taboption('compatibility', form.Value, 'alloc_id_timeout', _('Alloc-ID wait timeout'));
		o.datatype = 'uinteger';
		o.placeholder = '30';
		o.rmempty = true;
		o.description = _('Seconds a data path may wait for PLOAM to assign its Alloc-ID before it is reported as failed. The ONU keeps waiting afterwards; 0 disables the timeout.');

	o = s.taboption('compatibility', form.ListValue, 'loid_padding', _('LOID padding'));
	configureLoidPadding(o);

	s = m.section(form.TypedSection, 'oam', _('EPON OAM settings'),
		_('The ONU identity reported over OAM is configured on the hardware identity page.'));
	s.anonymous = true;
	s.addremove = false;
	s.filter = function(sectionId) {
		return sectionUsesEpon(sectionId);
	};

	
	o = s.option(form.ListValue, 'operator', _('OAM profile'));
	o.default = 'ctc';
	o.value('ieee', _('IEEE 802.3ah'));
	o.value('ctc', _('IEEE 802.3ah + CTC'));
	o.description = _('Standard: IEEE 802.3ah. China Telecom Enhanced: IEEE 802.3ah + CTC.');


	o = s.option(form.Value, 'loid', _('LOID'));
	o.rmempty = true;
	o.depends('operator', 'ctc');
	o.validate = asciiLength(1, 24);

	o = s.option(form.Value, 'loid_password', _('LOID password'));
	o.password = true;
	o.rmempty = true;
	o.depends('operator', 'ctc');
	o.validate = asciiLength(1, 12);
	o.description = _('Enter the LOID password provided by your ISP. Leave empty if not required.');

	o = s.option(form.ListValue, 'loid_padding', _('LOID padding'));
	configureLoidPadding(o);
	o.depends('operator', 'ctc');

		return m.render().then(function(node) {
			toggleModeSections(node, modeOption);
			markPageTitle(node, 'key-round');
			markSectionIcons(node, {
				'pon-xpon': 'radio-tower',
				'pon-omci': 'settings-2',
				'pon-oam': 'settings-2'
			});

			return ponMode.attach(node);
		});
	}
});
