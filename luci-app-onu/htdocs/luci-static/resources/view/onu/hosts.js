// SPDX-License-Identifier: Apache-2.0

'use strict';
'require dom';
'require fs';
'require network';
'require poll';
'require rpc';
'require uci';
'require ui';
'require view';

/*
 * ONU online hosts.
 *
 * A port of the "Online hosts" panel of the carrier firmware's status overview:
 * one row per client seen on the LAN, with its addresses, MAC, live rates and
 * connection count. The status overview module itself cannot be reused here -
 * it is bound to a vendor rpcd object (luci.client-rates / luci.client-web)
 * that this firmware does not ship - so the data path is rebuilt on what is
 * present:
 *
 *   hosts    /usr/libexec/onu-online-hosts   ARP table + conntrack accounting
 *   leases   luci-rpc getDHCPLeases          hostnames and lease records
 *   hints    network.getHostHints()          names the LAN side already knows
 *
 * Rates are differential: the helper reports cumulative conntrack byte
 * counters (nf_conntrack_acct), and this view divides their growth by the
 * wall-clock distance between two of its own samples. That keeps the cost at
 * one small exec per poll and needs no daemon. A counter can move backwards
 * when a flow expires between samples, so negative deltas are clamped to zero
 * instead of producing a bogus negative rate.
 *
 * "Total traffic" is therefore cumulative since the page was opened, not since
 * boot: the caption under the table says so rather than pretending the number
 * covers a lifetime this view never observed.
 *
 * Both address families say how the address got there, and both need more than
 * one source to say it. IPv6: a DHCPv6 lease or SLAAC. IPv4: a DHCP lease, a
 * static lease, or an address configured by hand. The lease table alone cannot
 * separate the last two on this firmware - a reserved host still reports an
 * ordinary expiry, so `expires` never becomes false the way LuCI's own DHCP
 * table expects - hence the dhcp host sections are read as well, which also
 * covers a reserved host that is currently offline.
 */

var HELPER = '/usr/libexec/onu-online-hosts';
var STYLESHEET = 'view/onu/onu.css';
var SAMPLE_INTERVAL = 2;
var LEASE_INTERVAL = 10;

/*
 * One sample walks the whole conntrack table, which costs ~0.2s on this SoC for
 * a 200-entry table. LuCI's poll module does not stop when the tab goes to the
 * background - nothing in this build listens for visibilitychange - so a page
 * left open would keep paying that every two seconds. The poll callback
 * therefore returns immediately while the document is hidden, and a gap longer
 * than RESYNC_GAP restarts the baseline instead of reporting the whole hidden
 * period as one spike.
 */
var RESYNC_GAP = 5000;

/*
 * How often the accumulated totals are flushed to the history file. Thirty
 * seconds keeps a page reload from losing more than half a minute of traffic,
 * and the file is only written when some host actually moved bytes.
 *
 * The history lives in /tmp on purpose: this page must not wear the flash. A
 * deployment that wants it across reboots can change HISTORY_PATH in one place
 * here (and grant the ACL for that path), but the default keeps the promise the
 * carrier firmware does not: nothing is written to NAND by simply visiting a
 * status page.
 */
var FLUSH_INTERVAL = 30;
var HISTORY_PATH = '/tmp/onu-hosts-traffic.json';
var HISTORY_RETENTION = 7;

var callDHCPLeases = rpc.declare({
	object: 'luci-rpc',
	method: 'getDHCPLeases',
	expect: { '': {} }
});

/*
 * Addresses reserved in the DHCP configuration (a `config host` section with an
 * `ip`). This is the only reliable mark of a static lease on this firmware:
 * dnsmasq writes an ordinary expiry for a reserved host as well, so the lease
 * table reports it exactly like a dynamic one - checked against a firmware that
 * has seven reservations, one of them leased, and its expires was a normal
 * remaining time. Reading the sections also colours a reserved host that is not
 * on the LAN right now, which the lease table cannot do at all.
 *
 * The list is tiny (one entry per reservation), so a map of addresses is
 * cheaper to consult per rendered cell than to scan per host.
 */
function reservedAddresses() {
	var map = Object.create(null);
	var sections = uci.sections('dhcp', 'host') || [];

	sections.forEach(function(section) {
		/* `ip` may be a list: dhcp-host accepts several addresses per host. */
		L.toArray(section.ip).forEach(function(address) {
			var bare = String(address || '').replace(/\/\d+$/, '');

			if (bare)
				map[bare] = true;
		});
	});

	return map;
}

/*
 * The PON views follow luci-theme-argon: cards, buttons and the type scale come
 * from the theme, and only the metric grid and the status dots are ours. The
 * stylesheet is loaded once per document, so several ONU pages can share it.
 */
function ensureStylesheet() {
	var href;

	if (document.querySelector('link[data-pon-stylesheet]'))
		return;

	href = (typeof L.resource == 'function') ? L.resource(STYLESHEET) : null;

	if (!href)
		href = ((L.env && L.env.base_url) || '/luci-static/resources') + '/' + STYLESHEET;

	document.head.appendChild(E('link', {
		'rel': 'stylesheet',
		'href': href,
		'data-pon-stylesheet': ''
	}));
}

/*
 * How an address got onto its host, spelled out for the tooltip. The two IPv4
 * cases that are not plain DHCP need a sentence rather than a word: "static" is
 * a reservation in the DHCP configuration, "manual" is an address that appears
 * in no DHCP table at all and was set on the device.
 */
function sourceTitle(source) {
	switch (source) {
	case 'dhcpv6': return _('Assigned by %s').format('DHCPv6');
	case 'slaac': return _('Assigned by %s').format('SLAAC');
	case 'dynamic': return _('Assigned by %s').format('DHCP');
	case 'static': return _('Static lease: reserved in the DHCP configuration, so the address never changes');
	case 'manual': return _('Configured on the device itself, not handed out by DHCP');
	}

	return null;
}

function normalizeMAC(mac) {
	if (!mac || !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac))
		return null;

	mac = mac.toUpperCase();

	/* All-zero and multicast addresses are never a client's own address. */
	if (mac == '00:00:00:00:00:00' || (parseInt(mac.substr(0, 2), 16) & 1))
		return null;

	return mac;
}

/*
 * Both the unit and the number of decimals follow the magnitude. Fixed one-decimal
 * KiB/s reads "999.9 KiB/s" - ten characters in a column that has room for eight -
 * and that is what pushed the counters into the neighbouring cell. Scaling at
 * 1024 and dropping decimals as the number grows keeps every reading inside its
 * column without hiding anything: "0 B/s", "986 KiB/s", "2.4 MiB/s".
 */
function autoUnit(bytes, suffix) {
	var value = Number(bytes) || 0;
	var units = (suffix == '/s') ? [ 'B/s', 'KiB/s', 'MiB/s', 'GiB/s' ]
		: [ 'B', 'KiB', 'MiB', 'GiB' ];
	var unit = 0;

	while (value >= 1024 && unit < units.length - 1) {
		value = value / 1024;
		unit++;
	}

	if (value == 0)
		return '0 ' + units[unit];

	/* Decimals only where they carry information: none for plain bytes, none for
	 * a three-digit reading, otherwise one (and two below ten). The result never
	 * exceeds nine characters plus the unit. */
	var decimals = (unit == 0 || value >= 100) ? 0 : (value >= 10 ? 1 : 2);

	return value.toFixed(decimals) + ' ' + units[unit];
}

function formatRate(bytes) {
	if (bytes == null)
		return '-';

	return autoUnit(bytes, '/s');
}

/*
 * Link bandwidth is quoted in Mbps (10^6 bit/s), like every uplink figure on a
 * router; per-host throughput stays in KiB/s, where the smaller unit is the one
 * that carries information.
 */
function formatBandwidth(bytesPerSecond) {
	if (bytesPerSecond == null)
		return '-';

	return (bytesPerSecond * 8 / 1000000).toFixed(2) + ' Mbps';
}

function formatSize(bytes) {
	if (bytes == null)
		return '-';

	return autoUnit(bytes, '');
}

function formatCount(value) {
	return (value == null) ? '-' : String(value);
}

/* A client accumulates addresses from three sources; keep each one once. */
function addAddress(list, address) {
	if (!address)
		return;

	/* Lease data carries a prefix length, ARP does not: compare the bare address
	 * so the same host is not listed twice in two notations. */
	var bare = String(address).replace(/\/\d+$/, '');

	for (var i = 0; i < list.length; i++)
		if (list[i] == bare)
			return;

	list.push(bare);
}

/*
 * Merge leases, neighbour entries, host hints and counters into one row per
 * client. MAC is the identity; a client whose leases never expose a MAC (some
 * IPv6-only hosts) is keyed by its DUID instead, so it still gets one row rather
 * than one per lease.
 *
 * IPv6 addresses carry their source. odhcpd's DHCPv6 leases are authoritative:
 * an address handed out with a lease is not SLAAC, whatever the neighbour cache
 * thinks. Everything else that shows up in the neighbour cache got there through
 * router advertisements, i.e. SLAAC - the kernel resolves it as a side effect of
 * talking to the host, so discovering it costs nothing beyond reading the cache.
 * The map is filled into state.ip6Source (address -> "dhcpv6" | "slaac").
 *
 * IPv4 has the same map, but only two of its three cases are decidable here:
 * "dynamic" is a lease, and "manual" is an address ARP sees that no lease and no
 * reservation covers. "static" is decided by the caller from the reservation
 * list, so a reserved host keeps its colour even while it is offline; this
 * function therefore never writes it into state.ip4Source.
 */
function buildClients(state) {
	var clients = Object.create(null);
	var byAddress = Object.create(null);
	var hints = (state.hints && state.hints.hosts) || {};

	function client(mac, key) {
		var id = String(key || mac || '').toLowerCase();

		if (!id)
			return null;

		if (!clients[id])
			clients[id] = {
				mac: mac || null,
				hostname: null,
				ipv4: [],
				ipv6: [],
				leases4: [],
				leases6: [],
				online: false,
				rate: null,
				/* Totals since the page was opened; the history file's own
				 * counters are added on top when the table is rendered. */
				total: { up: 0, down: 0 },
				stored: null,
				conns: null
			};

		if (mac && !clients[id].mac)
			clients[id].mac = mac;

		return clients[id];
	}

	function addLease(lease, family) {
		var mac = normalizeMAC(lease.macaddr);
		var key = mac;

		if (!key && lease.duid)
			key = 'duid:' + String(lease.duid).toLowerCase() + (lease.iaid ? '%' + lease.iaid : '');

		if (!key) {
			/* Last resort: identify the host by the address the lease carries. */
			var address = (family == 4) ? lease.ipaddr : (L.toArray(lease.ip6addrs)[0] || lease.ip6addr);

			if (!address)
				return;

			key = 'addr:' + address;
		}

		var entry = client(mac, key);

		if (!entry)
			return;

		if (!entry.hostname && lease.hostname)
			entry.hostname = lease.hostname;

		if (family == 4) {
			addAddress(entry.ipv4, lease.ipaddr);
			entry.leases4.push(lease);
			state.ip4Source[String(lease.ipaddr).replace(/\/\d+$/, '')] = 'dynamic';
		}
		else {
			/* Field names differ between LuCI releases and between a lease taken
			 * from odhcpd and one reconstructed from state files: accept all
			 * three spellings rather than dropping the address on the floor. */
			var addresses = L.toArray(lease.ip6addrs);

			if (!addresses.length && lease.ip6addr)
				addresses = L.toArray(lease.ip6addr);

			if (!addresses.length && lease.ipaddr)
				addresses = L.toArray(lease.ipaddr);

			addresses.forEach(function(ip) {
				addAddress(entry.ipv6, ip);
				state.ip6Source[String(ip).replace(/\/\d+$/, '')] = 'dhcpv6';
			});
			entry.leases6.push(lease);
		}
	}

	state.leases4.forEach(function(lease) { addLease(lease, 4); });
	state.leases6.forEach(function(lease) { addLease(lease, 6); });

	/* A neighbour entry is the only proof that a host is reachable right now. */
	state.arp.forEach(function(neighbour) {
		var mac = normalizeMAC(neighbour.mac);
		var entry = client(mac, mac || ('addr:' + neighbour.ip));

		if (!entry)
			return;

		addAddress(entry.ipv4, neighbour.ip);
		entry.online = true;
	});

	/*
	 * Names and extra addresses the LAN side already knows: static leases,
	 * /etc/ethers, neighbours netifd resolved. They enrich a client that a
	 * lease, a neighbour row or a byte counter already placed on the LAN - they
	 * never create one, because getHostHints() also reports WAN-side neighbours
	 * and the uplink gateway would otherwise be listed as a LAN host.
	 */
	Object.keys(hints).forEach(function(mac) {
		var hint = hints[mac] || {};
		var normalised = normalizeMAC(mac);
		var entry = normalised ? clients[normalised.toLowerCase()] : null;

		if (!entry)
			return;

		if (hint.name && !entry.hostname)
			entry.hostname = hint.name;

		/* Addresses are deliberately not taken from the hints. They are a cache
		 * that outlives the host, and for a MAC that appears on both sides of the
		 * router they mix WAN and LAN addresses - the uplink gateway's public
		 * address would be listed under a LAN client. IPv4 comes from the lease
		 * and ARP rows, IPv6 from the neighbour table below. */
	});

	/*
	 * IPv6: every neighbour-cache entry that resolved to a MAC belongs to that
	 * client, and any address odhcpd did not lease came from SLAAC. This is the
	 * cheap half of the IPv6 story - no probing, no NDP from this page.
	 */
	state.neigh6.forEach(function(neighbour) {
		var mac = normalizeMAC(neighbour.mac);
		var entry = mac ? clients[mac.toLowerCase()] : null;
		var address = String(neighbour.ip).replace(/\/\d+$/, '');

		if (!entry)
			return;

		addAddress(entry.ipv6, address);

		if (!state.ip6Source[address])
			state.ip6Source[address] = 'slaac';
	});

	/*
	 * One physical device, one row. An IPv6-only DHCPv6 lease may arrive without
	 * a MAC (odhcpd keys it by DUID), which creates a second client for a host
	 * that the neighbour table already reported under its MAC - and then the
	 * DHCPv6 and SLAAC addresses of the same device sit in two rows. Both tables
	 * tell us which address belongs to which MAC, so fold the orphan into it.
	 */
	var macOfAddress = Object.create(null);

	state.arp.forEach(function(neighbour) {
		var mac = normalizeMAC(neighbour.mac);

		if (mac)
			macOfAddress[neighbour.ip] = mac;
	});
	state.neigh6.forEach(function(neighbour) {
		var mac = normalizeMAC(neighbour.mac);

		if (mac)
			macOfAddress[String(neighbour.ip).replace(/\/\d+$/, '')] = mac;
	});

	Object.keys(clients).forEach(function(id) {
		var orphan = clients[id];

		if (id.indexOf('duid:') != 0 && id.indexOf('addr:') != 0)
			return;

		var target = null;

		orphan.ipv4.concat(orphan.ipv6).forEach(function(ip) {
			var mac = macOfAddress[ip];

			if (mac && clients[mac.toLowerCase()] && clients[mac.toLowerCase()] !== orphan)
				target = clients[mac.toLowerCase()];
		});

		if (!target)
			return;

		if (!target.hostname && orphan.hostname)
			target.hostname = orphan.hostname;

		orphan.ipv4.forEach(function(ip) { addAddress(target.ipv4, ip); });
		orphan.ipv6.forEach(function(ip) { addAddress(target.ipv6, ip); });
		target.leases4 = target.leases4.concat(orphan.leases4);
		target.leases6 = target.leases6.concat(orphan.leases6);
		target.online = target.online || orphan.online;

		delete clients[id];
	});

	/*
	 * IPv4: an address with no lease behind it was set on the device by hand -
	 * but only once this box has shown that it hands addresses out at all. On a
	 * box that serves no DHCP (bridge mode, or the server lives upstream) every
	 * address would otherwise be labelled "manual", which would be a guess, not
	 * an observation. A lease or a single reservation is that evidence.
	 */
	var arpAddresses = Object.create(null);
	var dhcpKnown = state.leases4.length > 0 ||
		Object.keys(state.reserved4 || {}).length > 0;

	state.arp.forEach(function(neighbour) {
		arpAddresses[neighbour.ip] = true;
	});

	Object.keys(clients).forEach(function(id) {
		clients[id].ipv4.forEach(function(ip) {
			if (!state.ip4Source[ip] && dhcpKnown && arpAddresses[ip])
				state.ip4Source[ip] = 'manual';
		});
	});

	Object.keys(clients).forEach(function(id) {
		var entry = clients[id];

		entry.ipv4.forEach(function(ip) { byAddress[ip] = entry; });
		entry.ipv6.forEach(function(ip) { byAddress[ip] = entry; });
	});

	/* Counters arrive per address; a client with several addresses sums them. */
	Object.keys(state.traffic).forEach(function(ip) {
		var counters = state.traffic[ip];
		var entry = byAddress[ip];

		if (!entry) {
			/* An address with traffic but neither lease nor neighbour row is
			 * still a host; without a row its bytes would vanish from the
			 * totals. */
			entry = client(null, 'addr:' + ip);

			if (!entry)
				return;

			addAddress(ip.indexOf(':') >= 0 ? entry.ipv6 : entry.ipv4, ip);
			byAddress[ip] = entry;
		}

		var rate = state.rates[ip];

		if (rate) {
			entry.rate = entry.rate || { up: 0, down: 0 };
			entry.rate.up += rate.up;
			entry.rate.down += rate.down;
		}

		var total = state.totals[ip];

		if (total) {
			entry.total.up += total.up;
			entry.total.down += total.down;
		}

		if (counters.conns != null)
			entry.conns = (entry.conns || 0) + counters.conns;
	});

	var list = Object.keys(clients).map(function(id) {
		clients[id].id = id;
		return clients[id];
	});

	/* Online first, then by traffic, so the busiest host is at the top without
	 * the order jumping between two otherwise idle polls. */
	list.sort(function(a, b) {
		if (a.online != b.online)
			return a.online ? -1 : 1;

		var at = a.total.up + a.total.down;
		var bt = b.total.up + b.total.down;

		if (at != bt)
			return bt - at;

		return L.naturalCompare(a.hostname || a.mac || a.id, b.hostname || b.mac || b.id);
	});

	return list;
}

/* Columns that can be sorted by clicking their header. */
var SORT_KEYS = [ 'state', 'hostname', 'ipv4', 'ipv6', 'mac', 'upload', 'download', 'total', 'conns' ];
var SORT_STORAGE = 'onu.hosts.sort';

function ipv4Value(address) {
	var parts = String(address || '').split('.');
	var value = 0, part;

	if (parts.length != 4)
		return null;

	for (var i = 0; i < 4; i++) {
		part = parseInt(parts[i], 10);

		if (isNaN(part) || part < 0 || part > 255)
			return null;

		value = value * 256 + part;
	}

	return value;
}

/*
 * IPv6 addresses only sort correctly once the shorthand is expanded: comparing
 * "2408:8262:...:4d" with "2408:8262:...:1ee0:..." as text puts 1ee0 after 4d.
 * Eight zero-padded hextets compare lexicographically and numerically at once.
 */
function ipv6Value(address) {
	var text = String(address || '').toLowerCase();
	var halves = text.split('::');
	var head, tail, filled, groups = [];

	if (!text || halves.length > 2)
		return null;

	head = (halves[0] == '') ? [] : halves[0].split(':');
	tail = (halves.length == 2 && halves[1] != '') ? halves[1].split(':') : [];
	filled = 8 - head.length - tail.length;

	if (filled < 0 || (halves.length == 1 && head.length != 8))
		return null;

	function pad(group) {
		while (group.length < 4)
			group = '0' + group;

		return group;
	}

	head.forEach(function(group) { groups.push(pad(group)); });

	for (var i = 0; i < filled; i++)
		groups.push('0000');

	tail.forEach(function(group) { groups.push(pad(group)); });

	return groups.join(':');
}

function sortValue(entry, key) {
	switch (key) {
	case 'state':
		return entry.online ? 1 : 0;

	case 'hostname':
		return entry.hostname ? entry.hostname.toLowerCase() : null;

	case 'ipv4':
		return entry.ipv4.length ? ipv4Value(entry.ipv4[0]) : null;

	case 'ipv6':
		return entry.ipv6.length ? ipv6Value(entry.ipv6[0]) : null;

	case 'mac':
		return entry.mac || null;

	case 'upload':
		return entry.rate ? entry.rate.up : null;

	case 'download':
		return entry.rate ? entry.rate.down : null;

	case 'total':
		return entry.total.up + entry.total.down
			+ (entry.stored ? entry.stored.up + entry.stored.down : 0);

	case 'conns':
		return (entry.conns == null) ? null : entry.conns;
	}

	return null;
}

/*
 * One figure of the summary strip. It reuses the metric tile of the status page
 * (.pon-tile / .pon-grid) so both pages read the same, and it carries an
 * optional qualifier behind the value - the connection ceiling, or the number of
 * hosts the online count was taken from.
 */
function summaryTile(label, value, note) {
	var reading = E('span', {}, value);

	if (note)
		reading.appendChild(E('span', { 'class': 'onu-hosts__tile-note' }, note));

	return E('dl', { 'class': 'pon-tile' }, [
		E('dt', {}, label),
		E('dd', {}, reading)
	]);
}

/* An IPv6 address is 39 characters; on a 1366px screen it is the column that
 * decides whether the counters stay reachable. Breaking it at the colon keeps
 * it readable - a break inside a hextet would not - and <wbr> adds the
 * opportunity without putting a character into the text, so a copied address
 * stays a valid address. */
function ipv6Nodes(address) {
	var parts = String(address).split(':');
	var nodes = [];

	parts.forEach(function(part, index) {
		nodes.push(part, (index < parts.length - 1) ? ':' : null, (index < parts.length - 1) ? E('wbr') : null);
	});

	return nodes;
}

return view.extend({
	samples: null,
	rates: null,
	totals: null,
	traffic: null,
	activeAddresses: null,
	state: null,
	lastLeaseLoad: 0,

	fetchHosts: function() {
		var self = this;

		return fs.exec_direct(HELPER, []).then(function(output) {
			var data = JSON.parse(output);
			var now = Date.now();
			var samples = Object.create(null);
			var rates = Object.create(null);
			var totals = self.totals || Object.create(null);
			var hosts = data.hosts || {};

			Object.keys(hosts).forEach(function(ip) {
				var current = hosts[ip];
				var previous = self.samples ? self.samples[ip] : null;
				var total = totals[ip] || { up: 0, down: 0 };

				/* A gap this long means the page was hidden or the browser
				 * throttled the timer: dividing the accumulated bytes by it
				 * would invent a spike, so only the baseline is refreshed. */
				if (previous && (now - previous.ts) > RESYNC_GAP)
					previous = null;

				if (previous) {
					var seconds = Math.max((now - previous.ts) / 1000, 0.5);
					var up = Math.max(0, current.up - previous.up);
					var down = Math.max(0, current.down - previous.down);

					rates[ip] = { up: up / seconds, down: down / seconds };
					total = { up: total.up + up, down: total.down + down };
				}

				totals[ip] = total;
				samples[ip] = { up: current.up, down: current.down, ts: now };
			});

			/* Addresses that disappear keep their accumulated total, so a host
			 * that drops off and comes back does not restart at zero. */
			self.samples = samples;
			self.rates = rates;
			self.totals = totals;
			self.traffic = hosts;
			self.state.arp = data.arp || [];
			self.state.neigh6 = data.neigh6 || [];
			self.state.stats = data.stats || null;

			return data;
		});
	},

	fetchLeases: function() {
		var self = this;

		self.lastLeaseLoad = Date.now();

		return Promise.all([
			L.resolveDefault(callDHCPLeases(), {}),
			L.resolveDefault(network.getHostHints(), null),
			L.resolveDefault(uci.load('dhcp'), null)
		]).then(function(results) {
			var leases = results[0] || {};

			self.state.leases4 = Array.isArray(leases.dhcp_leases) ? leases.dhcp_leases : [];
			self.state.leases6 = Array.isArray(leases.dhcp6_leases) ? leases.dhcp6_leases : [];
			self.state.hints = results[1];

			/* Reading the sections needs a successful load; without the ACL grant
			 * the load rejects and the page falls back to lease-only colouring
			 * rather than failing. */
			try {
				self.state.reserved4 = reservedAddresses();
			}
			catch (e) {
				self.state.reserved4 = Object.create(null);
			}
		});
	},

	/*
	 * A counter cell. The value is shortened to the column, so the exact byte
	 * count rides in the tooltip - shortening a number is fine, hiding it is not.
	 */
	numericCell: function(bytesPerSecond, text, exact) {
		return E('td', {
			'class': 'onu-hosts__num',
			'title': exact || ((bytesPerSecond == null) ? null :
				'%d B/s'.format(Math.round(bytesPerSecond)))
		}, text);
	},

	/*
	 * What put this IPv4 address on the host. A reservation wins over a lease: a
	 * host listed in a `config host` section may still hold an ordinary lease,
	 * and what matters is that its address is pinned, not that dnsmasq wrote a
	 * line for it.
	 */
	ipv4SourceOf: function(ip) {
		if (this.reserved4[ip])
			return 'static';

		return this.ip4Source[ip] || null;
	},

	addressCell: function(entry, list, className, checkable) {
		if (!list.length)
			return '-';

		var family = (className == 'onu-hosts__ip6') ? 6 : 4;

		return E('div', {}, list.map(L.bind(function(ip) {
			/* Only ARP can prove an address is still in use, and ARP is IPv4:
			 * an IPv6 address is never marked expired just because it does not
			 * appear in a table that cannot describe it. */
			var stale = checkable && !this.activeAddresses[ip];
			var classes = [ className ];
			var source = (family == 6) ? (this.ip6Source[ip] || null) : this.ipv4SourceOf(ip);

			if (stale)
				classes.push('onu-hosts__stale');

			/* One colour per mechanism. The legend under the table spells every
			 * one of them out, so colour is a shortcut here, never the only
			 * carrier. The IPv4 marker classes keep a transparent left bar on
			 * the addresses that have no source, so the column stays aligned. */
			if (family == 4)
				classes.push('onu-hosts__ip4');

			if (source)
				classes.push('onu-hosts__ip' + family + '--' + source);

			return E('div', {
				'class': classes.join(' '),
				'title': sourceTitle(source) || (stale ? _('Expired') : null)
			}, (family == 6) ? ipv6Nodes(ip) : ip);
		}, this)));
	},

	/*
	 * Hostname with the device icon the carrier firmware puts in front of it:
	 * the vendor logo when the OUI is one of the bundled ones, a phone glyph for
	 * a locally administered (randomised) MAC, a generic computer otherwise. The
	 * assets live in htdocs/luci-static/resources/onu-oui and are loaded once;
	 * without them the page still works, it just loses the icon.
	 */
	hostnameCell: function(entry) {
		/* Long DNS names (some neighbours resolve to a full reverse lookup) would
		 * otherwise eat the width the IPv6 column needs; the full text stays one
		 * hover away. */
		var name = E('span', {
			'class': 'onu-hosts__name',
			'title': entry.hostname || null
		}, entry.hostname || '-');
		var wrapper = E('span', { 'class': 'onu-hosts__hostwrap' }, name);

		if (this.oui && entry.mac) {
			try {
				this.oui.decorate(name, entry.mac, false);
			}
			catch (e) {
				L.error(e);
			}
		}

		return wrapper;
	},

	renderRow: function(entry) {
		var totalUp = entry.total.up + (entry.stored ? entry.stored.up : 0);
		var totalDown = entry.total.down + (entry.stored ? entry.stored.down : 0);
		var cells = [
			E('td', {}, E('span', { 'class': 'pon-state' }, [
				E('span', {
					'class': 'pon-dot',
					'data-state': entry.online ? 'ok' : 'error',
					'aria-hidden': 'true'
				}),
				entry.online ? _('Online') : _('Offline')
			])),
			E('td', { 'class': 'onu-hosts__host' }, this.hostnameCell(entry)),
			E('td', {}, this.addressCell(entry, entry.ipv4, 'onu-hosts__addr', true)),
			E('td', {}, this.addressCell(entry, entry.ipv6, 'onu-hosts__ip6', false)),
			E('td', { 'class': 'onu-hosts__addr' }, entry.mac || '-'),
			this.numericCell(entry.rate ? entry.rate.up : null, formatRate(entry.rate ? entry.rate.up : null)),
			this.numericCell(entry.rate ? entry.rate.down : null, formatRate(entry.rate ? entry.rate.down : null)),
			this.numericCell(null,
				(totalUp + totalDown) ?
					'%s / %s'.format(formatSize(totalUp), formatSize(totalDown)) : '-',
				'%d B / %d B'.format(totalUp, totalDown)),
			E('td', { 'class': 'onu-hosts__num' }, formatCount(entry.conns))
		];

		return E('tr', { 'class': entry.online ? null : 'onu-hosts__offline' }, cells);
	},

	/*
	 * A sortable header: the whole cell is the control, so it also responds to
	 * Enter and Space and carries aria-sort for screen readers. The arrow only
	 * appears on the active column - nine permanent arrows would be noise in a
	 * table this dense.
	 */
	headerCell: function(label, key, className) {
		var active = (this.sort.key == key);
		var classes = [ className || '', active ? 'onu-hosts__sorted' : '' ];

		var cell = E('th', {
			'class': classes.join(' ').trim() || null,
			'role': 'button',
			'tabindex': '0',
			'data-key': key,
			'aria-sort': active ? (this.sort.desc ? 'descending' : 'ascending') : 'none',
			'title': _('Sort by %s').format(label),
			'click': ui.createHandlerFn(this, 'handleSort', key)
		}, [
			label,
			E('span', { 'class': 'onu-hosts__arrow', 'aria-hidden': 'true' },
				active ? (this.sort.desc ? '▼' : '▲') : '')
		]);

		/* Attached directly rather than through the attribute map: E() has always
		 * been reliable for 'click', while other events depend on the LuCI build. */
		cell.addEventListener('keydown', ui.createHandlerFn(this, 'handleSortKey', key));

		return cell;
	},

	buildTable: function(clients) {
		var head = [
			this.headerCell(_('State'), 'state'),
			this.headerCell(_('Hostname'), 'hostname'),
			this.headerCell(_('IPv4 address'), 'ipv4'),
			this.headerCell(_('IPv6 address'), 'ipv6'),
			this.headerCell(_('MAC address'), 'mac'),
			this.headerCell(_('Upload'), 'upload', 'onu-hosts__num'),
			this.headerCell(_('Download'), 'download', 'onu-hosts__num'),
			this.headerCell(_('Total traffic') + ' (↑ / ↓)', 'total', 'onu-hosts__num'),
			this.headerCell(_('Connection count'), 'conns', 'onu-hosts__num')
		];

		/* Liveness is decided by ARP before the rows are built, so an address is
		 * greyed on the very first render as well. */
		this.activeAddresses = Object.create(null);
		this.state.arp.forEach(L.bind(function(neighbour) {
			this.activeAddresses[neighbour.ip] = true;
		}, this));

		var body = clients.length
			? clients.map(L.bind(this.renderRow, this))
			: [ E('tr', {}, [
				E('td', { 'colspan': head.length, 'class': 'onu-hosts__empty' },
					E('em', {}, _('No hosts are online right now.')))
			]) ];

		/*
		 * Fixed column widths, because automatic layout sizes the IPv6 column by
		 * its widest hextet and then pushes the counters out of the card. These
		 * add up to 64.5rem, which fits the theme's content area on a 1366px
		 * screen; anything narrower scrolls horizontally instead of squeezing a
		 * 39-character address into a ribbon.
		 *
		 * Two columns carry the measured width of their longest fixed string
		 * rather than a round number: "10.10.10.185" is 86px at 13px with
		 * tabular figures and the colour bar takes another 8px (6px gap + 2px
		 * rule), and a MAC address is 121.5px. Both were a few pixels short and
		 * rendered as an ellipsis once the row was under pressure.
		 */
		var widths = [ '4.25rem', '8rem', '7.25rem', '10rem', '9rem', '5.25rem', '5.75rem', '9.5rem', '5.5rem' ];

		return E('table', { 'class': 'onu-hosts' }, [
			E('colgroup', {}, widths.map(function(width) {
				return E('col', { 'style': 'width:' + width });
			})),
			E('thead', {}, E('tr', {}, head)),
			E('tbody', {}, body)
		]);
	},

	/*
	 * Sorts from the cached client list, so the order survives the two-second
	 * refresh without re-reading anything. Entries with no value for the active
	 * column (a host with no IPv6 address, an offline row with no rate) always
	 * sink to the bottom, whichever direction is selected: "upload descending"
	 * should not open with hosts that have no rate at all.
	 */
	sortEntries: function(clients) {
		var sort = this.sort;

		clients.sort(function(a, b) {
			var av = sortValue(a, sort.key);
			var bv = sortValue(b, sort.key);
			var cmp;

			if (av == null || bv == null) {
				if (av == null && bv == null)
					cmp = 0;
				else
					return (av == null) ? 1 : -1;
			}
			else if (typeof av == 'number' && typeof bv == 'number') {
				cmp = av - bv;
			}
			else {
				cmp = L.naturalCompare(String(av), String(bv));
			}

			if (cmp != 0)
				return sort.desc ? -cmp : cmp;

			/* Tie-break by traffic, then name: two hosts with the same reading
			 * keep a stable, meaningful order between polls. */
			var at = a.total.up + a.total.down + (a.stored ? a.stored.up + a.stored.down : 0);
			var bt = b.total.up + b.total.down + (b.stored ? b.stored.up + b.stored.down : 0);

			if (at != bt)
				return bt - at;

			return L.naturalCompare(a.hostname || a.mac || a.id, b.hostname || b.mac || b.id);
		});
	},

	handleSort: function(key, ev) {
		if (ev && ev.preventDefault)
			ev.preventDefault();

		if (this.sort.key == key) {
			this.sort.desc = !this.sort.desc;
		}
		else {
			/* State starts with "online first"; every other column starts
			 * ascending, which is what a first click on a header usually means. */
			this.sort = { key: key, desc: (key == 'state') };
		}

		this.saveSort();
		this.updateTable();

		/* updateTable() rebuilds the header row, so the element that was clicked
		 * (or tabbed to) no longer exists and focus falls back to the body. Put it
		 * back on the same column, or keyboard users lose their place after every
		 * sort. */
		var cell = this.table.querySelector('th[data-key="' + key + '"]');

		if (cell)
			cell.focus();
	},

	handleSortKey: function(key, ev) {
		if (ev.key != 'Enter' && ev.key != ' ')
			return;

		ev.preventDefault();
		this.handleSort(key);
	},

	saveSort: function() {
		try {
			window.localStorage.setItem(SORT_STORAGE, JSON.stringify(this.sort));
		}
		catch (e) {
			/* Private mode / quota: the choice simply does not persist. */
		}
	},

	restoreSort: function() {
		var stored = null;

		try {
			stored = JSON.parse(window.localStorage.getItem(SORT_STORAGE) || 'null');
		}
		catch (e) {
			stored = null;
		}

		if (stored && SORT_KEYS.indexOf(stored.key) >= 0)
			this.sort = { key: stored.key, desc: stored.desc === true };
		else
			this.sort = { key: 'state', desc: true };
	},

	updateTable: function() {
		var ip6Source = Object.create(null);
		var ip4Source = Object.create(null);
		var clients = buildClients({
			leases4: this.state.leases4 || [],
			leases6: this.state.leases6 || [],
			hints: this.state.hints || null,
			arp: this.state.arp || [],
			neigh6: this.state.neigh6 || [],
			reserved4: this.state.reserved4 || Object.create(null),
			ip6Source: ip6Source,
			ip4Source: ip4Source,
			traffic: this.traffic || {},
			rates: this.rates || {},
			totals: this.totals || {}
		});
		var online = 0, up = 0, down = 0, measured = 0;
		var history = (this.history && this.history.hosts) || {};

		this.ip6Source = ip6Source;
		this.ip4Source = ip4Source;
		this.reserved4 = this.state.reserved4 || Object.create(null);
		this.clients = clients;

		clients.forEach(function(entry) {
			var stored = entry.mac ? history[entry.mac] : null;

			entry.stored = stored ? { up: stored.up || 0, down: stored.down || 0 } : null;
		});

		/*
		 * Hosts the history remembers but the LAN no longer shows. The carrier
		 * firmware does the same from its lease history: the row stays, the dot
		 * turns red and the addresses grey out, so a device that just went to
		 * sleep does not take its traffic total off the page with it.
		 */
		var known = Object.create(null);

		clients.forEach(function(entry) {
			if (entry.mac)
				known[entry.mac] = true;
		});

		Object.keys(history).forEach(function(mac) {
			var stored = history[mac];

			if (!stored || known[mac])
				return;

			clients.push({
				mac: mac,
				hostname: stored.name || null,
				ipv4: stored.ip ? [ stored.ip ] : [],
				ipv6: [],
				leases4: [],
				leases6: [],
				online: false,
				rate: null,
				total: { up: 0, down: 0 },
				stored: { up: stored.up || 0, down: stored.down || 0 },
				conns: null,
				historical: true,
				id: mac.toLowerCase()
			});
		});

		this.sortEntries(clients);

		clients.forEach(function(entry) {
			if (entry.online)
				online++;
			if (entry.rate) {
				up += entry.rate.up;
				down += entry.rate.down;
				measured++;
			}
		});

		this.renderSummary({
			online: online,
			total: clients.length,
			up: measured ? up : null,
			down: measured ? down : null,
			connections: this.state.stats ? this.state.stats.conntrack : null,
			capacity: this.state.stats ? this.state.stats.conntrack_max : null
		});

		/* childNodes is a live NodeList: copy it before dom.content() moves the
		 * nodes out of the freshly built table. */
		var table = this.buildTable(clients);

		dom.content(this.table, Array.prototype.slice.call(table.childNodes));
		this.count.textContent = _('%d online / %d total').format(online, clients.length);
	},

	/*
	 * The four figures the carrier firmware shows above its host table. They are
	 * derived from what the poll already produced, so they cost no extra call:
	 * the connection count and its ceiling come from the helper, the user count
	 * is the online row count, and the two bandwidth figures are the per-client
	 * rates summed.
	 */
	renderSummary: function(summary) {
		var tiles = [
			summaryTile(_('Active connections'), formatCount(summary.connections),
				summary.capacity ? _('of %s').format(String(summary.capacity)) : null),
			summaryTile(_('Online users'), String(summary.online),
				_('of %s').format(String(summary.total))),
			summaryTile(_('Total upload bandwidth'), formatBandwidth(summary.up), null),
			summaryTile(_('Total download bandwidth'), formatBandwidth(summary.down), null)
		];

		dom.content(this.summary, tiles);
	},

	/* ---------------- traffic history ---------------- */

	historyConfig: function() {
		return {
			enabled: true,
			retention: HISTORY_RETENTION,
			path: HISTORY_PATH
		};
	},

	loadHistory: function(refresh) {
		var self = this, config = this.historyConfig();

		if (!config.enabled) {
			this.history = { hosts: {}, rows: 0, updated: 0, path: config.path };

			if (refresh)
				this.updateTable();

			return Promise.resolve();
		}

		return L.resolveDefault(fs.exec_direct(HELPER, [ 'status', config.path ]), '{}').then(function(output) {
			var data = {};

			try {
				data = JSON.parse(output);
			}
			catch (e) {
				data = {};
			}

			self.history = {
				hosts: data.hosts || {},
				rows: data.rows || 0,
				updated: data.updated || 0,
				path: data.path || config.path,
				exists: data.exists === true
			};

			if (refresh)
				self.updateTable();
		});
	},

	/*
	 * Send this session's counters to the history file. Only hosts that moved
	 * bytes are sent, and only every FLUSH_INTERVAL, so an idle LAN costs
	 * nothing and a path on flash is not rewritten for no reason.
	 */
	flushHistory: function() {
		var self = this, config = this.historyConfig();
		var hosts = {}, changed = false;

		if (!config.enabled || !this.clients || !this.clients.length)
			return Promise.resolve();

		this.clients.forEach(function(entry) {
			var up, down;

			if (!entry.mac)
				return;

			up = Math.round(entry.total.up);
			down = Math.round(entry.total.down);

			if (up == 0 && down == 0)
				return;

			hosts[entry.mac] = {
				up: up,
				down: down,
				name: entry.hostname || null,
				/* Kept so the row can still say where the host was after it goes
				 * offline - the neighbour cache forgets, the history does not. */
				ip: entry.ipv4[0] || entry.ipv6[0] || null
			};
			changed = true;
		});

		if (!changed)
			return Promise.resolve();

		return fs.exec_direct(HELPER, [ 'store', config.path, String(config.retention),
				JSON.stringify({ hosts: hosts }) ]).then(function(output) {
			var result = JSON.parse(output);

			if (!result.ok)
				throw new Error(result.error || 'store failed');

			/* The file now owns those bytes, so the session counters restart:
			 * otherwise the next render would count them twice. */
			self.totals = Object.create(null);
			self.lastFlush = Date.now();

			return self.loadHistory(true);
		}).catch(function(error) {
			self.lastFlush = Date.now();
			L.error(error);
		});
	},

	load: function() {
		var self = this;

		this.state = {
			leases4: [],
			leases6: [],
			hints: null,
			arp: [],
			neigh6: [],
			stats: null,
			reserved4: Object.create(null),
			ip6Source: Object.create(null)
		};

		this.lastFlush = Date.now();
		this.restoreSort();

		return this.loadOUI().then(function() {
			return self.loadHistory(false);
		}).then(function() {
			return self.fetchLeases();
		}).then(function() {
			return self.fetchHosts();
		});
	},

	/*
	 * The icon script is the carrier firmware's own bundle (Simple Icons artwork
	 * plus a MAC-prefix table), shipped inside this package so the page does not
	 * depend on a separate oui package being installed. It is best-effort: a
	 * missing or broken bundle leaves the hostnames as plain text.
	 */
	loadOUI: function() {
		var self = this;

		if (this.ouiPromise)
			return this.ouiPromise;

		this.ouiPromise = new Promise(function(resolve) {
			var script = document.createElement('script');

			script.src = L.resource('onu-oui/oui.js');
			script.async = true;
			script.onload = function() {
				self.oui = window.luciOUI || null;
				resolve(self.oui);
			};
			script.onerror = function() {
				resolve(null);
			};

			document.head.appendChild(script);
		});

		return this.ouiPromise;
	},

	render: function() {
		var self = this;

		ensureStylesheet();

		this.count = E('span', { 'class': 'pon-count' }, '-');
		this.summary = E('div', { 'class': 'pon-grid onu-hosts__summary' });
		this.table = E('table', { 'class': 'onu-hosts' });

		this.updateTable();

		poll.add(L.bind(function() {
			var jobs;

			if (document.hidden)
				return Promise.resolve();

			jobs = [ this.fetchHosts() ];

			if ((Date.now() - this.lastLeaseLoad) >= LEASE_INTERVAL * 1000)
				jobs.push(this.fetchLeases());

			return Promise.all(jobs).then(function() {
				self.updateTable();

				/* After the table, not before: the flush sends this session's
				 * counters, and they only exist once the new sample has been
				 * folded into the client rows. */
				if ((Date.now() - self.lastFlush) >= FLUSH_INTERVAL * 1000)
					return self.flushHistory();
			}).catch(function(error) {
				/* A failing helper must not stop the poll: the next tick retries
				 * and the page keeps the last known rows on screen. */
				L.error(error);
			});
		}, this), SAMPLE_INTERVAL);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('ONU Intranet')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Hosts currently seen on the LAN, with their addresses, MAC and live traffic counters.')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, [
					_('Online hosts'),
					E('span', { 'class': 'pull-right pon-tags' }, this.count)
				]),
				this.summary,
				E('div', { 'class': 'onu-hosts-wrap' }, this.table),
				E('p', { 'class': 'onu-hosts-note' }, [
					E('span', { 'class': 'onu-hosts__legend onu-hosts__legend--ip4-dhcp' }, 'DHCP'),
					E('span', { 'class': 'onu-hosts__legend onu-hosts__legend--ip4-static' }, _('Static lease')),
					E('span', { 'class': 'onu-hosts__legend onu-hosts__legend--ip4-manual' }, _('Manual')),
					_('IPv4 addresses are coloured by who assigned them: a DHCP lease, a static lease reserved in the DHCP configuration, or an address set on the device itself.')
				]),
				E('p', { 'class': 'onu-hosts-note' }, [
					E('span', { 'class': 'onu-hosts__legend onu-hosts__legend--dhcpv6' }, 'DHCPv6'),
					E('span', { 'class': 'onu-hosts__legend onu-hosts__legend--slaac' }, 'SLAAC'),
					_('IPv6 addresses are coloured by how the address was assigned; a host can carry both kinds at once.')
				]),
				E('p', { 'class': 'onu-hosts-note' },
					_('Rates are sampled every two seconds from conntrack accounting, which also counts hardware-offloaded flows. Total traffic is the stored history plus this session; the two bandwidth tiles are in Mbps, per-host rates in KiB/s.'))
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
