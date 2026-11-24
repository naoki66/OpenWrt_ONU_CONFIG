// SPDX-License-Identifier: Apache-2.0

'use strict';
'require fs';
'require form';
'require poll';
'require ui';
'require uci';
'require view';

var HELPER = '/usr/libexec/airoha-pon-debug';
var BUNDLE = '/tmp/pon-debug.tar.gz';
var SCAN_HELPER = '/usr/libexec/onu-vlan-scan';
var STYLESHEET = 'view/onu/onu.css';

/*
 * LuCI appends its own ?v= from luci-base's version, which does not change when
 * this package is replaced - so a hand-updated onu.css keeps being served from
 * the browser cache at the same URL, and the card renders with the previous
 * stylesheet. This token is the cache key for this file: bump it whenever
 * onu.css changes (the built package gets a new URL with every release anyway,
 * this is what makes the incremental work visible before that).
 */
var STYLESHEET_REV = '20261124b';

/*
 * The pace lives in the helper, not here, and it is deliberately slow: a BRAS
 * rate-limits PPPoE discovery, and roughly 40 PADI in a couple of minutes is
 * enough to silence the whole line for 10-15 minutes - every probe after that
 * would be a false negative. So this card can only choose *what* to sweep, not
 * how fast.
 */
var SCAN_POLL_INTERVAL = 2;

/*
 * The VLAN the scan found is handed to the Internet page as a URL argument, and
 * that page prefills the field with it. A scan result is a hint, not a decision:
 * the remaining fields (mode, credentials, LAN ports) still have to be filled in
 * by hand, and nothing is written to UCI until that page is saved.
 */
var INTERNET_VIEW = 'admin/onu/internet';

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

function downloadBundle() {
	return fs.read_direct(BUNDLE, 'blob').then(function(blob) {
		var url = window.URL.createObjectURL(blob);
		var link = document.createElement('a');
		var now = new Date();

		link.style.display = 'none';
		link.href = url;
		link.download = 'pon-debug-' + now.toISOString().replace(/[:.]/g, '-') + '.tar.gz';
		document.body.appendChild(link);
		link.click();
		link.remove();
		window.URL.revokeObjectURL(url);
	});
}

function pad2(value) {
	return (value < 10 ? '0' : '') + value;
}

/* mm:ss - no translated unit, so a scan log reads the same in any language. */
function formatElapsed(seconds) {
	seconds = Math.max(0, Math.floor(seconds || 0));

	return Math.floor(seconds / 60) + ':' + pad2(seconds % 60);
}

/* 58.2k / 1.4M - a packet counter is read for its magnitude, not its units. */
function formatCount(value) {
	var n = parseInt(value, 10) || 0;

	if (n >= 1000000)
		return (n / 1000000).toFixed(1) + 'M';

	if (n >= 1000)
		return (n / 1000).toFixed(1) + 'k';

	return String(n);
}

/* 2h19m / 43m / 12s - compact enough for a chip. */
function formatUptime(seconds) {
	var total = Math.max(0, Math.floor(seconds || 0));
	var h = Math.floor(total / 3600);
	var m = Math.floor((total % 3600) / 60);

	if (h > 0)
		return '%dh%dm'.format(h, m);

	if (m > 0)
		return '%dm'.format(m);

	return '%ds'.format(total);
}

function parseJson(output) {
	try {
		return JSON.parse(output);
	}
	catch (e) {
		return null;
	}
}

function dialFailure(reason) {
	var failures = {
		'pado-timeout': [ _('No usable PADO reply'), _('Check the PON link, internet VLAN, and any configured access concentrator or service name.'), 'Timeout waiting for PADO' ],
		'pads-timeout': [ _('No valid PADS reply'), _('The access concentrator answered discovery, but did not confirm the session. Check the PPPoE service name or contact the operator.'), 'Timeout waiting for PADS' ],
		'pads-rejected': [ _('The access concentrator rejected the session'), _('Check the PPPoE service name or contact the operator.') ],
		'password-rejected': [ _('The operator reported a password error'), _('Check the PPPoE account and password on the Internet page.'), 'Passwd_Err' ],
		'auth-rejected': [ _('The operator rejected authentication'), _('Check the PPPoE account, password and account status.') ],
		'auth-failed': [ _('Authentication failed for an unknown reason'), _('The recorded error does not say why authentication failed.'), 'AUTH_TOPEER_FAILED' ],
		'auth-timeout': [ _('Authentication timed out'), _('The peer did not respond during authentication. Check the line or contact the operator if this repeats.') ],
		'auth-protocol': [ _('The peer rejected authentication negotiation'), _('Check the authentication method with the operator.') ],
		'lcp-timeout': [ _('PPP link negotiation timed out'), _('A PPPoE session was reached, but the peer did not complete PPP link negotiation.') ],
		'negotiation-failed': [ _('PPP negotiation failed'), _('Check the PPP settings or contact the operator.'), 'NEGOTIATION_FAILED' ],
		'connect-failed': [ _('Could not establish a PPPoE connection'), _('No more specific discovery or session error is available.'), 'CONNECT_FAILED' ],
		'peer-disconnected': [ _('The PPP peer stopped responding or disconnected'), _('Check the PON link and contact the operator if this repeats.') ],
		'link-terminated': [ _('The PPP link ended'), _('No more specific cause was recorded.') ],
		'hook-failed': [ _('The local PPP setup script failed'), _('Check the system log for a failure in /lib/netifd/ppp-up.') ]
	};

	return Object.prototype.hasOwnProperty.call(failures, reason) ? failures[reason] : null;
}

/* The Internet page wants the VLAN in the field, the rest from the operator. */
function openInternetPage(hit) {
	var query = [];

	if (hit.vlan === '0') {
		query.push('untag=1');
	}
	else {
		query.push('vlan=' + encodeURIComponent(hit.vlan));

		if (hit.proto === 'dhcp')
			query.push('mode=dhcp');
		else if (hit.proto === 'pppoe')
			query.push('mode=pppoe');
	}

	window.location.href = L.url(INTERNET_VIEW) + '?' + query.join('&');
}

return view.extend({
	handleDownload: function() {
		var button = document.getElementById('pon-debug-download');

		button.disabled = true;
		button.classList.add('spinning');
		return fs.exec_direct(HELPER, [ 'collect' ]).then(downloadBundle).catch(function(error) {
			ui.addNotification(null, E('p', {},
				_('Unable to create diagnostic package: %s').format(error.message)));
		}).finally(function() {
			button.disabled = false;
			button.classList.remove('spinning');
		});
	},

	handleRestart: function() {
		var button = document.getElementById('pon-debug-restart');

		if (!window.confirm(_('The PON line and OMCI/OAM interfaces will be stopped and restarted. Continue?')))
			return;

		button.disabled = true;
		button.classList.add('spinning');
		return fs.exec_direct(HELPER, [ 'restart' ]).then(function(output) {
			var result = JSON.parse(output);

			if (!result.ok)
				throw new Error(_('PON restart failed.'));
			ui.addNotification(null, E('p', {}, _('PON restart completed.')));
		}).catch(function(error) {
			ui.addNotification(null, E('p', {},
				_('Unable to restart PON: %s').format(error.message)));
		}).finally(function() {
			button.disabled = false;
			button.classList.remove('spinning');
		});
	},

	/*
	 * Build the one argument the helper takes. Its own parser splits on ';', so
	 * every value has to stay free of that character - none of them can contain
	 * one, and nothing typed by the user reaches it unvalidated.
	 */
	buildScanSpec: function() {
		var mode = 'common';
		var radios = document.querySelectorAll('input[name="pon-vlan-scan-mode"]');
		var protocols = [];
		var i, from, to, spec;

		for (i = 0; i < radios.length; i++)
			if (radios[i].checked)
				mode = radios[i].value;

		if (document.getElementById('pon-vlan-scan-pppoe').checked)
			protocols.push('pppoe');

		if (document.getElementById('pon-vlan-scan-dhcp').checked)
			protocols.push('dhcp');

		if (!protocols.length) {
			ui.addNotification(null, E('p', {}, _('Pick at least one probe.')));
			return null;
		}

		spec = mode;

		if (mode === 'custom') {
			from = parseInt(document.getElementById('pon-vlan-scan-from').value, 10);
			to = parseInt(document.getElementById('pon-vlan-scan-to').value, 10);

			if (!(from >= 1 && from <= 4094) || !(to >= 1 && to <= 4094) || from > to) {
				ui.addNotification(null, E('p', {}, _('The VLAN range must be within 1-4094.')));
				return null;
			}

			spec += ';range=' + from + '-' + to;
		}

		spec += ';proto=' + protocols.join(',');
		spec += ';untagged=' + (document.getElementById('pon-vlan-scan-untagged').checked ? 1 : 0);
		spec += ';inuse=' + (document.getElementById('pon-vlan-scan-inuse').checked ? 1 : 0);

		return spec;
	},

	refreshScan: function() {
		var self = this;

		return fs.exec_direct(SCAN_HELPER, [ 'status' ]).then(function(output) {
			var data = parseJson(output);

			if (!data || !data.ok)
				return self.renderScanError(_('The VLAN scan helper returned no usable status.'));

			self.renderScan(data);
		}).catch(function(error) {
			self.renderScanError(_('Unable to read the scan status: %s').format(error.message));
		});
	},

	renderScanError: function(message) {
		this.scanPolling = false;
		this.scanSummary.textContent = message;
		this.scanSummary.classList.add('onu-scan__summary--error');
	},

	handleScanStart: function() {
		var self = this;
		var spec = this.buildScanSpec();

		if (!spec)
			return;

		/* The card already spells out the cost; this is the last-chance gate. */
		if (!window.confirm(_('A scan probes one VLAN at a time and can briefly disrupt the line. Start the scan now?')))
			return;

		this.scanStart.disabled = true;
		this.scanStart.classList.add('spinning');

		return fs.exec_direct(SCAN_HELPER, [ 'start', spec ]).then(function(output) {
			var result = parseJson(output) || {};

			self.scanPolling = true;

			if (!result.ok)
				throw new Error(result.error || _('The scan did not start.'));

			return self.refreshScan();
		}).catch(function(error) {
			ui.addNotification(null, E('p', {},
				_('Unable to start the scan: %s').format(error.message)));
			self.scanPolling = false;
		}).finally(function() {
			self.scanStart.disabled = false;
			self.scanStart.classList.remove('spinning');
		});
	},

	handleScanStop: function() {
		var self = this;

		this.scanStop.disabled = true;

		return fs.exec_direct(SCAN_HELPER, [ 'stop' ]).then(function() {
			self.scanPolling = false;
			return self.refreshScan();
		}).catch(function(error) {
			ui.addNotification(null, E('p', {},
				_('Unable to stop the scan: %s').format(error.message)));
		}).finally(function() {
			self.scanStop.disabled = false;
		});
	},

	/*
	 * The answer the line gave, which is the only column that can tell two hits
	 * apart: a VLAN number alone says nothing about who is on the other end.
	 */
	describeHit: function(hit) {
		var main, sub = [];

		if (hit.proto === 'pppoe') {
			main = hit.ac || _('PPPoE access concentrator answered');

			if (hit.acmac)
				sub.push(_('AC address %s').format(hit.acmac));

			if (hit.service)
				sub.push(_('Service name %s').format(hit.service));
		}
		else {
			main = hit.ip
				? _('Lease %s offered').format(hit.ip)
				: _('DHCP server answered');

			if (hit.gateway)
				sub.push(_('Gateway %s').format(hit.gateway));

			if (hit.server)
				sub.push(_('Server %s').format(hit.server));
		}

		return E('div', {}, [
			E('span', { 'style': 'font-weight:500' }, main),
			sub.length ? E('div', { 'class': 'onu-scan__sub' }, sub.join(' · ')) : ''
		]);
	},

	/*
	 * Who is on the other end. The OLT's own name is not visible from the user
	 * plane at all - what PPPoE hands back is the BRAS that owns the
	 * Access-Concentrator name - so this line says "upstream device" and shows
	 * the AC exactly as the line reported it. Distinct devices only: a sweep
	 * usually finds the same BRAS on several VLANs.
	 */
	describeUpstream: function(hits) {
		var pppoe = [];
		var dhcp = [];
		var seen = {};

		var add = function(list, key, name) {
			if (seen[key])
				return;

			seen[key] = 1;
			list.push(name);
		};

		(hits || []).forEach(function(hit) {
			if (hit.proto === 'pppoe') {
				if (!hit.ac && !hit.acmac)
					return;

				add(pppoe, 'pppoe:' + (hit.ac || hit.acmac),
					(hit.ac && hit.acmac)
						? '%s (%s)'.format(hit.ac, hit.acmac)
						: (hit.ac || hit.acmac));
			}
			else {
				if (!hit.server && !hit.gateway)
					return;

				add(dhcp, 'dhcp:' + (hit.server || hit.gateway),
					_('DHCP') + ' ' + (hit.server || hit.gateway));
			}
		});

		/* A BRAS is the answer to "who terminates the service"; a DHCP server is
		 * only worth naming when nothing dialled at all. */
		return pppoe.length ? pppoe.join(' · ') : dhcp.join(' · ');
	},

	/*
	 * Rows of a grid, not a <table class="table">: the theme reshapes that class
	 * for small screens (block rows, hidden thead) and the hit list has to keep
	 * one line per hit. The ARIA roles carry the table semantics that the markup
	 * no longer gives the reader for free.
	 */
	renderHitRows: function(hits) {
		var self = this;

		return (hits || []).map(function(hit) {
			var vlan = (hit.vlan === '0') ? _('Untagged') : hit.vlan;

			return E('div', { 'class': 'onu-scan__hit', 'role': 'row' }, [
				E('span', { 'class': 'onu-scan__hit-vlan', 'role': 'cell' }, [
					E('span', { 'class': 'onu-scan__vid' }, vlan),
					(hit.vlan === '0')
						? E('div', { 'class': 'onu-scan__sub' }, _('No VLAN tag'))
						: ''
				]),
				E('span', { 'class': 'onu-scan__hit-proto', 'role': 'cell' },
					(hit.proto === 'dhcp') ? _('DHCP') : _('PPPoE')),
				E('div', { 'class': 'onu-scan__hit-answer', 'role': 'cell' }, self.describeHit(hit)),
				E('div', { 'class': 'onu-scan__hit-action', 'role': 'cell' }, [
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'click': ui.createHandlerFn(self, function() { openInternetPage(hit); })
					}, (hit.vlan === '0')
						? _('Use as untagged')
						: _('Use as internet VLAN'))
				])
			]);
		});
	},

	/*
	 * What the downlink carries, per tag chain. A multicast VLAN is only ever
	 * visible here: it answers no PPPoE and usually no DHCP, so the probes can
	 * never find it. Two tags mean QinQ - the outer service tag and the inner
	 * one, which is the pair a real multicast service is often built from.
	 */
	describeObserved: function(entry) {
		var parts = [];

		if (entry.multicast)
			parts.push(_('%d multicast').format(entry.multicast));

		if (entry.igmp)
			parts.push(_('%d IGMP').format(entry.igmp));

		if (entry.pppoe)
			parts.push(_('PPPoE'));

		if (entry.dhcp)
			parts.push(_('DHCP'));

		if (!parts.length)
			parts.push(_('other traffic'));

		if (entry.groups && entry.groups.length)
			parts.push(entry.groups.join(', '));

		return parts.join(' · ');
	},

	renderObservedRows: function(observed) {
		var self = this;

		return (observed || []).map(function(entry) {
			var tags;

			if (entry.inner && entry.inner !== '')
				tags = '%s / %s'.format(entry.vlan, entry.inner);
			else
				tags = (entry.vlan === '0') ? _('Untagged') : entry.vlan;

			return E('li', {}, [
				E('span', { 'class': 'onu-scan__vid' }, tags),
				E('span', { 'class': 'onu-scan__frames' },
					_('%d frames').format(entry.frames)),
				E('span', { 'class': 'onu-scan__what' }, self.describeObserved(entry))
			]);
		});
	},

	/*
	 * Refresh the dial card and the VLAN scan status chips from one snapshot.
	 */
	fetchContext: function() {
		var self = this;

		if (this.dialRefresh.disabled)
			return Promise.resolve();

		this.dialRefresh.disabled = true;
		this.dialRefresh.classList.add('spinning');
		return fs.exec_direct(SCAN_HELPER, [ 'context' ]).then(function(output) {
			var ctx = parseJson(output);

			if (!ctx || !ctx.ok)
				throw new Error('Invalid diagnostic context');
			self.renderContext(ctx);
		}).catch(function(error) {
			self.dialStatus.textContent = _('Unable to refresh the PPPoE diagnosis.');
			self.dialAdvice.textContent = '';
			self.dialEvidence.textContent = '';
			L.error(error);
		}).finally(function() {
			self.dialRefresh.disabled = false;
			self.dialRefresh.classList.remove('spinning');
		});
	},

	setChip: function(chip, text, severity) {
		chip.querySelector('.onu-scan__chip-value').textContent = text;
		chip.classList.toggle('is-warn', severity === 'warn');
		chip.classList.toggle('is-error', severity === 'error');
	},

	renderContext: function(ctx) {
		var service = ctx.service || {};
		var route = ctx.route || {};

		if (!service.proto) {
			this.setChip(this.ctxService, _('not configured'), 'warn');
		}
		else if (service.up) {
			this.setChip(this.ctxService,
				'%s · %s'.format(service.proto, _('up %s').format(formatUptime(service.uptime))));
		}
		else {
			this.setChip(this.ctxService,
				'%s · %s'.format(service.proto,
					service.pending ? _('connecting') : _('down')),
				service.pending ? 'warn' : 'error');
		}

		/*
		 * Frames leaving while nothing comes back is the wrong-VLAN fingerprint
		 * from the field report: tx climbs, rx stays at zero.
		 */
		this.setChip(this.ctxTraffic,
			'TX %s · RX %s'.format(formatCount(service.tx), formatCount(service.rx)),
			(service.tx > 0 && service.rx === 0) ? 'error' : null);

		if (route.gateway)
			this.setChip(this.ctxRoute,
				'%s · %s'.format(_('default via %s').format(route.gateway),
					_('DNS %d').format(route.dns || 0)),
				(route.dns || 0) === 0 ? 'warn' : null);
		else
			this.setChip(this.ctxRoute, _('no default route'), 'error');

		this.renderDialStatus(ctx.dial || {});
	},

	renderDialStatus: function(dial) {
		var failure = dialFailure(dial.reason);
		var status, advice = '', evidence = [];

		switch (dial.state) {
		case 'online':
			status = _('PPPoE connected');
			break;
		case 'connecting':
			status = _('PPPoE is connecting');
			break;
		case 'down':
			status = _('PPPoE is disconnected');
			break;
		case 'bridge':
			status = _('The ONU is in bridge mode');
			advice = _('Check the PPPoE diagnosis on the downstream router that handles dialing.');
			break;
		case 'not-pppoe':
			status = _('WAN is not configured for PPPoE');
			break;
		default:
			status = _('WAN status is unavailable');
			break;
		}

		if (dial.state === 'connecting' || dial.state === 'down') {
			if (failure) {
				status += ' · ' + _('Most recent failure: %s').format(failure[0]);
				advice = failure[1];
				if (dial.source === 'pppd')
					evidence.push(_('PPP dial log'));
				else if (dial.source === 'netifd')
					evidence.push(_('OpenWrt interface status'));
				if (failure[2])
					evidence.push(failure[2]);
				if (dial.observedAt)
					evidence.push(dial.observedAt);
			}
			else {
				advice = dial.source === 'unavailable'
					? _('The system log could not be read.')
					: _('No recent failure could be identified for this WAN interface.');
			}
		}

		this.dialStatus.textContent = status;
		this.dialAdvice.textContent = advice;
		this.dialEvidence.textContent = evidence.join(' · ');
	},

	renderDialDiagnosis: function() {
		this.dialStatus = E('strong', {}, _('Reading WAN status…'));
		this.dialAdvice = E('p', { 'class': 'onu-scan__note' });
		this.dialEvidence = E('p', { 'class': 'onu-scan__meta' });
		this.dialRefresh = E('button', {
			'type': 'button',
			'class': 'cbi-button cbi-button-action',
			'click': L.bind(this.fetchContext, this)
		}, _('Refresh diagnosis'));

		return E('div', { 'class': 'cbi-section onu-scan', 'id': 'pon-pppoe-diagnosis' }, [
			E('h3', { 'data-onu-icon': 'scan-line' }, _('PPPoE dial diagnosis')),
			E('p', { 'class': 'cbi-section-descr' }, _('Reads WAN status and recent dial logs without reconnecting.')),
			E('div', { 'role': 'status', 'aria-live': 'polite' }, [
				this.dialStatus, this.dialAdvice, this.dialEvidence
			]),
			E('div', { 'class': 'onu-scan__actions' }, [ this.dialRefresh ])
		]);
	},

	renderScan: function(data) {
		var progress = data.progress || {};
		var config = data.config || {};
		var total = progress.total || 0;
		var done = progress.done || 0;
		var percent = progress.percent || 0;
		var running = (data.state === 'running' || data.state === 'starting');
		var hits = data.hits || [];
		var observed = data.observed || [];
		var untagged = false;
		var lines = [];
		var stat;

		this.scanPolling = running;

		this.scanStart.disabled = running;
		this.scanStop.disabled = !running;

		if (running)
			this.scanCard.classList.add('is-running');
		else
			this.scanCard.classList.remove('is-running');

		/* A scan that stopped with a reason (rate limiting) is not a failure of
		 * the page: the bar turns amber instead of vanishing or staying green. */
		this.scanCard.classList.toggle('is-halted', !running && !!data.error);

		this.scanBar.style.width = percent + '%';
		/* No '%%' here: LuCI's format() only consumes one placeholder per
		 * argument, so an escaped percent would survive as a literal '%%'. */
		this.scanPercent.textContent = percent + '%';
		this.scanProgress.setAttribute('aria-valuenow', String(percent));
		this.scanBadge.textContent = hits.length ? String(hits.length) : '';
		this.scanBadge.style.display = hits.length ? '' : 'none';

		/*
		 * Always shown once a sweep has produced an answer or has finished
		 * without one: "no answer" is itself the missing piece of information
		 * when someone is looking for the upstream device.
		 */
		var upstream = this.describeUpstream(hits);

		this.scanUpstream.style.display =
			(upstream || data.state === 'done' || data.state === 'stopped') ? '' : 'none';
		this.scanUpstreamValue.textContent = upstream || _('no answer');

		if (running) {
			stat = total
				? '%s / %s · %s'.format(done, total, formatElapsed(data.elapsed))
				: formatElapsed(data.elapsed);

			if (data.eta > 0)
				stat += ' · ' + _('about %s left').format(formatElapsed(data.eta));

			this.scanStat.textContent = stat;
			this.scanSummary.textContent = total
				? _('Checking one VLAN at a time.')
				: _('Preparing the scan.');
			this.scanSummary.classList.remove('onu-scan__summary--error');
		}
		else if (data.state === 'done') {
			this.scanStat.textContent = '%s / %s · %s'.format(total, total, formatElapsed(data.elapsed));
			this.scanSummary.textContent = _('Scan finished: %s VLANs checked in %s, %s answers.')
				.format(total, formatElapsed(data.elapsed), hits.length);
			this.scanSummary.classList.remove('onu-scan__summary--error');
		}
		else if (data.state === 'stopped') {
			this.scanStat.textContent = '%s / %s · %s'.format(done, total, formatElapsed(data.elapsed));
			this.scanSummary.textContent = data.error
				? _('Scan stopped: %s').format(data.error)
				: _('Scan stopped after %s of %s VLANs, %s answers.')
					.format(done, total, hits.length);
			this.scanSummary.classList.toggle('onu-scan__summary--error', !!data.error);
		}
		else if (data.state === 'error') {
			this.scanStat.textContent = '';
			this.scanSummary.textContent = _('Scan failed: %s').format(data.error || '');
			this.scanSummary.classList.add('onu-scan__summary--error');
		}
		else if (data.state === 'idle') {
			this.scanStat.textContent = '';
			this.scanSummary.textContent = _('No scan has been run since the last boot.');
			this.scanSummary.classList.remove('onu-scan__summary--error');
		}
		else {
			this.scanStat.textContent = '';
			this.scanSummary.textContent = _('Scan is starting.');
			this.scanSummary.classList.remove('onu-scan__summary--error');
		}

		(data.lines || []).forEach(function(line) {
			lines.push('%s (%s)'.format(line.device, line.mode || _('unknown mode')));
		});

		this.scanLine.textContent = lines.length
			? _('Probed uplink: %s').format(lines.join(', '))
			: '';

		(hits || []).forEach(function(hit) {
			if (hit.vlan === '0')
				untagged = true;
		});

		this.scanHits.replaceChildren.apply(this.scanHits, this.renderHitRows(hits));
		this.scanHitsWrap.setAttribute('aria-rowcount', String(hits.length + 1));
		this.scanHitsWrap.style.display = hits.length ? '' : 'none';
		this.scanEmpty.style.display = hits.length ? 'none' : '';

		/* The "absence is not proof" caveat only belongs to a finished sweep:
		 * while it runs, an empty list just means it has not got there yet. */
		this.scanEmpty.textContent = running
			? _('No answer yet.')
			: _('No answer yet. A negative result is not proof of absence: on GPON the upstream mapping is written by the OLT, so a VLAN it never mapped cannot answer.');

		this.scanObserved.replaceChildren.apply(this.scanObserved, this.renderObservedRows(observed));
		this.scanObservedRow.style.display = observed.length ? '' : 'none';

		/*
		 * A multicast VLAN only exists on the wire while it streams, so "nothing
		 * observed" is a statement about the listening window, not about the
		 * line. Say that instead of letting it read as a result.
		 */
		this.scanObservedEmpty.style.display =
			(!observed.length && (data.state === 'done' || data.state === 'stopped')) ? '' : 'none';

		/*
		 * The live VLAN is skipped by design, so say so once rather than leaving
		 * the operator to wonder why the VLAN in use never shows up.
		 */
		this.scanInuse.textContent =
			(data.inuse_vlan && (config.inuse === 0 || config.inuse === '0'))
				? _('VLAN %s is skipped because the internet service already uses it.').format(data.inuse_vlan)
				: '';

		this.scanUntaggedNote.style.display = untagged ? '' : 'none';
	},

	renderVlanDetection: function() {
		var self = this;
		var option;

		option = function(kind, id, value, text, checked) {
			return E('label', { 'class': 'onu-scan__opt' }, [
				E('input', {
					'type': kind,
					'name': (kind === 'radio') ? 'pon-vlan-scan-mode' : null,
					'id': id,
					'value': value,
					'checked': checked || null,
					'change': (kind === 'radio')
						? function() { self.syncScanRange(); }
						: null
				}),
				text
			]);
		};

		var rangeInputs = E('span', {
			'class': 'onu-scan__range',
			'role': 'group',
			'aria-label': _('VLAN detection')
		}, [
			E('input', {
				'type': 'text', 'id': 'pon-vlan-scan-from', 'value': '1',
				'disabled': true, 'inputmode': 'numeric',
				'aria-label': _('First VLAN')
			}),
			'–',
			E('input', {
				'type': 'text', 'id': 'pon-vlan-scan-to', 'value': '4094',
				'disabled': true, 'inputmode': 'numeric',
				'aria-label': _('Last VLAN')
			})
		]);

		var row = function(label, field, note) {
			return E('div', { 'class': 'onu-scan__row' }, [
				E('span', { 'class': 'onu-scan__label' }, label),
				E('div', { 'class': 'onu-scan__field' }, field),
				note ? E('p', { 'class': 'onu-scan__note' }, note) : ''
			]);
		};

		this.scanBar = E('div', { 'class': 'onu-scan__bar' });
		this.scanProgress = E('div', {
			'class': 'onu-scan__progress',
			'role': 'progressbar',
			'aria-label': _('VLAN detection'),
			'aria-valuemin': '0',
			'aria-valuemax': '100',
			'aria-valuenow': '0'
		}, [ this.scanBar ]);
		this.scanPercent = E('span', {
			'class': 'onu-scan__percent', 'aria-hidden': 'true'
		}, '0%');
		this.scanUpstreamValue = E('span', { 'class': 'onu-scan__upstream-value' }, '');
		this.scanUpstream = E('p', { 'class': 'onu-scan__upstream', 'style': 'display:none' }, [
			E('span', { 'class': 'onu-scan__upstream-label' }, _('Upstream device')),
			this.scanUpstreamValue
		]);
		this.scanStat = E('span', { 'class': 'onu-scan__stat' }, '');
		this.scanBadge = E('span', { 'class': 'onu-count' }, '-');
		this.scanSummary = E('p', {
			'class': 'onu-scan__summary', 'role': 'status', 'aria-live': 'polite'
		}, _('Reading the scan state...'));
		this.scanLine = E('p', { 'class': 'onu-scan__meta' }, '');
		this.scanInuse = E('p', { 'class': 'onu-scan__meta' }, '');
		this.scanUntaggedNote = E('p', { 'class': 'onu-scan__meta', 'style': 'display:none' },
			_('An untagged answer means the line carries the service without a VLAN: use transparent mode UNTAG on the Internet page.'));
		this.scanHits = E('div', { 'class': 'onu-scan__hit-rows', 'role': 'rowgroup' });
		this.scanHitsWrap = E('div', {
			'class': 'onu-scan__hits', 'role': 'table',
			'aria-label': _('Answer from the line'), 'aria-rowcount': '1',
			'style': 'display:none'
		}, [
			E('div', { 'class': 'onu-scan__hit onu-scan__hit--head', 'role': 'row' }, [
				E('span', { 'role': 'columnheader' }, _('VLAN')),
				E('span', { 'role': 'columnheader' }, _('Probe')),
				E('span', { 'role': 'columnheader' }, _('Answer from the line')),
				E('span', { 'role': 'columnheader' }, '')
			]),
			this.scanHits
		]);
		this.scanEmpty = E('p', { 'class': 'onu-scan__empty' }, '');

		this.scanObserved = E('ul', { 'class': 'onu-scan__observed' });
		this.scanObservedRow = E('div', { 'class': 'onu-scan__row', 'style': 'display:none' }, [
			E('span', { 'class': 'onu-scan__label' }, _('Observed')),
			E('div', { 'class': 'onu-scan__field onu-scan__field--block' }, [ this.scanObserved ]),
			E('p', { 'class': 'onu-scan__note' },
				_('Tags are shown outer / inner. Traffic seen here says nothing about whether the VLAN can carry your service - a multicast VLAN for instance never answers a probe and only shows up while it streams.'))
		]);

		this.scanObservedEmpty = E('p', { 'class': 'onu-scan__meta', 'style': 'display:none' },
			_('Nothing arrived on the uplink while listening. A multicast VLAN is only visible while that VLAN is streaming: switch the set-top box on or change channel, then listen again.'));

		var makeChip = function(label) {
			return E('span', { 'class': 'onu-scan__chip' }, [
				E('span', { 'class': 'onu-scan__chip-label' }, label),
				E('span', { 'class': 'onu-scan__chip-value' }, '—')
			]);
		};

		this.ctxService = makeChip(_('Service'));
		this.ctxTraffic = makeChip(_('Traffic'));
		this.ctxRoute = makeChip(_('Route'));

		this.scanStart = E('button', {
			'class': 'cbi-button cbi-button-action',
			'id': 'pon-vlan-scan-start',
			'disabled': this.map.readonly || null,
			'click': ui.createHandlerFn(this, 'handleScanStart')
		}, _('Start scan'));

		this.scanStop = E('button', {
			'class': 'cbi-button',
			'id': 'pon-vlan-scan-stop',
			'disabled': true,
			'click': ui.createHandlerFn(this, 'handleScanStop')
		}, _('Stop'));

		this.scanCard = E('div', { 'class': 'cbi-section onu-scan', 'id': 'pon-vlan-scan' }, [
			E('h3', { 'data-onu-icon': 'scan-line' }, [
				E('span', {}, _('VLAN detection')),
				E('span', { 'class': 'pull-right' }, this.scanBadge)
			]),
			E('p', { 'class': 'cbi-section-descr' },
				_('When the operator did not hand a VLAN down, this probes the uplink for one that answers. Discovery only: no session is dialled and no credential is submitted, so the result is a hint that pre-fills the Internet page.')),

			E('div', { 'class': 'onu-scan__ctx' }, [
				this.ctxService, this.ctxTraffic, this.ctxRoute
			]),

			row(_('Range'), [
				option('radio', null, 'common', _('Common operator VLANs'), true),
				option('radio', null, 'full', _('Full range 1-4094')),
				option('radio', null, 'custom', _('Custom')),
				rangeInputs
			], _('A BRAS rate-limits discovery packets: about forty PADI within a couple of minutes silences the whole line for ten to fifteen minutes, and every probe after that reports a false negative. This card therefore walks one VLAN at a time with a pause, and stops itself as soon as a VLAN that answered earlier goes quiet. The common list is a few minutes, the full range is hours.')),

			row(_('Probes'), [
				option('checkbox', 'pon-vlan-scan-pppoe', null, _('PPPoE discovery'), true),
				option('checkbox', 'pon-vlan-scan-dhcp', null, _('DHCP request'), true)
			], _('The DHCP probe only runs on VLANs where no BRAS answered, and releases the lease again. Leave it on for IPoE lines.')),

			row(_('Also probe'), [
				option('checkbox', 'pon-vlan-scan-untagged', null, _('Untagged uplink'), true),
				option('checkbox', 'pon-vlan-scan-inuse', null, _('Include the VLAN in use'))
			], _('The untagged probe only runs PPPoE discovery. The VLAN the internet service already uses is skipped unless it is ticked here.')),

			E('div', { 'class': 'onu-scan__actions' }, [
				this.scanStart,
				this.scanStop,
				this.scanStat
			]),

			E('div', { 'class': 'onu-scan__progress-row' }, [
				this.scanProgress,
				this.scanPercent
			]),
			this.scanSummary,
			this.scanUpstream,
			this.scanLine,
			this.scanInuse,
			this.scanUntaggedNote,

			this.scanHitsWrap,
			this.scanEmpty,
			this.scanObservedRow,
			this.scanObservedEmpty,

			E('p', { 'class': 'onu-scan__note onu-scan__note--foot' },
				_('Each probe runs on its own temporary sub-interface with its own MAC address, so it is never mistaken for the running session.'))
		]);

		return this.scanCard;
	},

	/* Custom range inputs are only editable in custom mode. */
	syncScanRange: function() {
		var custom = false;
		var radios = document.querySelectorAll('input[name="pon-vlan-scan-mode"]');
		var i;

		for (i = 0; i < radios.length; i++)
			if (radios[i].checked && radios[i].value === 'custom')
				custom = true;

		document.getElementById('pon-vlan-scan-from').disabled = !custom;
		document.getElementById('pon-vlan-scan-to').disabled = !custom;
	},

	render: function() {
		var m, s, o;

		ensureStylesheet();

		m = new form.Map('airoha-pon-debug', _('ONU PON diagnostics'),
			_('Debug mode continuously keeps recent raw PON, OMCI and OAM packets in RAM. The setting remains enabled after reboot.'));
		m.chain('pon');
		m.readonly = !L.hasViewPermission();

		this.map = m;

		s = m.section(form.NamedSection, 'capture', 'capture', _('PON line diagnostics'));


		o = s.option(form.Flag, 'enabled', _('Debug mode'));
		o.default = o.disabled;
		o.rmempty = false;
		o.description = _('Enabling starts packet capture before a full PON restart. Disabling stops capture.');

		return m.render().then(L.bind(function(map) {
			var title = map.querySelector(':scope > h2[name="content"]');
			var ponCard = map.querySelector('#cbi-airoha-pon-debug-capture');
			var ponSection = ponCard && (ponCard.classList.contains('cbi-section') ? ponCard : ponCard.closest('.cbi-section'));
			var ponH3 = ponSection && ponSection.querySelector(':scope > h3');

			if (title)
				title.setAttribute('data-onu-icon', 'scan-line');
			if (ponH3)
				ponH3.setAttribute('data-onu-icon', 'radio-tower');

			/* One operation bar: the debug toggle on the left, the two actions
			 * on the right. The toggle is the framework-rendered .cbi-value; move
			 * that whole node (bindings travel with it) into the bar and let CSS
			 * lay its label / checkbox / note out horizontally. The package note
			 * is appended as small print underneath. */
			if (ponSection) {
				var enableField = ponCard && ponCard.querySelector('.cbi-value[data-name="enabled"]');
				var enableDesc = enableField && enableField.querySelector('.cbi-value-description');
				var bar = E('div', { 'class': 'onu-debug-actions' }, [
					E('div', { 'class': 'onu-debug-bar' }, [
						enableField,
						E('div', { 'class': 'cbi-page-actions' }, [
							E('button', {
								'class': 'cbi-button cbi-button-action',
								'id': 'pon-debug-download',
								'disabled': m.readonly || null,
								'click': ui.createHandlerFn(this, 'handleDownload')
							}, _('Download diagnostic package')),
							E('button', {
								'class': 'cbi-button cbi-button-negative',
								'id': 'pon-debug-restart',
								'disabled': m.readonly || null,
								'click': ui.createHandlerFn(this, 'handleRestart')
							}, _('Restart PON line'))
						])
					]),
					E('p', { 'class': 'onu-debug-note' },
						(enableDesc && enableDesc.textContent ? enableDesc.textContent + ' ' : '') +
						_('The package contains raw packet captures, PON state, system logs and network configuration.'))
				]);

				ponSection.appendChild(bar);
			}

			var dialCard = this.renderDialDiagnosis();
			var scanCard = this.renderVlanDetection();

			poll.add(L.bind(function() {
				/* The scan runs on the router, so a hidden tab only has to stop
				 * redrawing: the next visible tick shows the real progress. */
				if (document.hidden || !this.scanPolling)
					return Promise.resolve();

				return this.refreshScan();
			}, this), SCAN_POLL_INTERVAL);

			/* The buttons only exist once the tree below is attached, so the
			 * first read of the helper waits for the next tick instead of
			 * running in this promise, where the DOM is still empty. */
			window.setTimeout(L.bind(function() {
				this.refreshScan();
				this.fetchContext();
			}, this), 0);

			return E([], [ map, dialCard, scanCard ]);
		}, this));
	}
});
