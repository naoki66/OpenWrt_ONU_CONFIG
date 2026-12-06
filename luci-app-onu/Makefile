# SPDX-License-Identifier: Apache-2.0

include $(TOPDIR)/rules.mk

# PKG_NAME comes from the directory name: luci.mk sets
#   LUCI_NAME=$(notdir ${CURDIR}) -> luci-app-onu, PKG_NAME=$(LUCI_NAME)
# so nothing here needs renaming after the luci-app-pon -> luci-app-onu rename.
# The i18n package follows LUCI_BASENAME, i.e. luci-i18n-onu-<lang>.
LUCI_TITLE:=LuCI ONU configuration
# firewall4 and kmod-nft-bridge are required by the IPTV bridge: iptv-apply
# writes /etc/iptv.nft and reloads the firewall whenever the bridge changes.
# omcproxy backs the IGMP/MLD proxy switches; it proxies IGMPv3 and MLDv2 as a
# single instance and relies on kernel multicast routing (CONFIG_IP_MROUTE /
# CONFIG_IPV6_MROUTE). Drop it from LUCI_DEPENDS if the target has no
# multicast routing support.
# rtp2httpd backs the multicast-to-unicast tab. It is deliberately NOT a hard
# dependency: iptv-apply only writes the three fields it owns and logs a
# warning when the package is missing, so the relay tab degrades quietly.
# Add +rtp2httpd here if the target always ships the relay.
# The internet page needs pppd for the dialling mode, the bridge family of
# nftables for its EtherType filter and the netfilter flowtable for hardware
# offloading: without kmod-nft-offload the PPE never sees a flow.
#
# kmod-nf-conntrack-bridge is the bridge-offload companion: the bridge family
# flowtable only produces a hardware entry when the bridge conntrack has parsed
# the frame, and it only parses an inner PPPoE / 802.1q encapsulation when the
# flow sits in a non-default conntrack zone. internet-apply sets that zone on
# every frame crossing br-wanup; without this package the `nft -c` probe fails
# and the bridge silently stays in the software path.
# ucode is no longer named here: the Intranet page and its onu-online-hosts
# helper moved to luci-app-clients (now its own app in the luci-app-airoha
# feed), and every remaining script in this package
# is /bin/sh. luci-base still pulls ucode in, so nothing that shells out to it
# would break either way.
#
# The VLAN detection card on the diagnostics page drives three helpers that are
# not part of luci-base: pppoe-discovery (its own tiny package - ppp-mod-pppoe
# does NOT pull it in), udhcpc (busybox) and tcpdump for the passive listen.
# ip-full is needed for `ip link add ... type vlan`, which ip-tiny may build
# without. Each of them is also probed at runtime, so a stripped image degrades
# to "not installed" instead of failing the page.
LUCI_DEPENDS:=+luci-base +airoha-ponctl +airoha-pond \
	+mtd +ubi-utils +nand-utils +jshn +jsonfilter \
	+firewall4 +kmod-nft-bridge +kmod-nft-offload +kmod-nf-conntrack-bridge \
	+omcproxy +ppp-mod-pppoe +pppoe-discovery +tcpdump +ip-full +ip-bridge +flock
PKG_VERSION:=0.1.0
# 10: the shipped voice configuration drops the two line sections - the board has
# a single FXS port, so its parameters moved into the voice profile.
# 11: onu-voice.config.enabled is gone. Nothing ever read it, so the page now
# has one switch only: onu-voice.network.enabled, the flag voice-apply reads.
# 12: register the top-level ONU menu independently of UCI and ACL state.
# 13: keep every ONU submenu visible; page code reports missing configuration
# or backend helpers instead of hiding the menu entry. Keep the parent action
# as firstchild so themes render it as an expandable menu.
# 14: hide the fixed internet uplink from LuCI while keeping the UCI and apply
# defaults at pon0.
# 15: omit single-port line, interface and protocol section identifiers from
# the status page while retaining them internally for backend data matching.
# 16: complete Simplified Chinese translations for the latest status,
# diagnostics and internet labels.
# 17: use an ONU-specific translation key for the Authentication menu so it
# is not overridden by the generic LuCI translation.
# 18: prefix every submenu translation key with ONU to avoid collisions with
# generic menu labels supplied by other LuCI applications.
# 19: namespace the internet, IPTV and voice UCI packages as onu-* to avoid
# collisions with configurations owned by other applications.
# 20: hide parked stock WAN sections, reuse anonymous WAN zones and force-link
# the generated PON WAN so netifd does not reject it before carrier appears.
# 21: align voice with the managed luci_* / ct-* network topology and migrate
# the legacy voice_device section on the next apply.
# 22: add voice bridge/trunk delivery modes, port/vlan conflict guards
# across voice/iptv/internet, and card visibility tied to mode.
# 23: fix board identity save on current LuCI (capture before save()
# re-renders), refresh flash values in place, gate the UCI apply
# countdown on real staged changes, and default the OMCI vendor ID to
# the serial number's first four characters.
# 24: UNTAG transparent mode inlines the raw uplink into br-wanup instead of
# nesting a ct-wanup bridge in it (the Airoha kernel rejects bridge-on-bridge);
# the Internet VLAN row is hidden rather than disabled in UNTAG, because a
# disabled required field still failed validation; bridge ports are handed back
# to br-lan when bridge mode is left, so they are not orphaned; Simplified
# Chinese translations cover the transparent mode labels.
# 25: close the remaining gaps in LAN port ownership. iptv-apply now refuses
# ports the internet bridge owns (its detach sweep would otherwise steal them
# from br-wanup), internet-apply also refuses the IPTV trunk port, and
# voice-apply loads network last so detach_lan_port() no longer walks the
# wrong UCI package and silently detaches nothing. Every script skips ports
# another service still bridges when handing ports back to br-lan, and all
# three pages drop taken ports from their pickers.
# 26: the IPTV and voice links no longer compete with the internet WAN for the
# default route: both write defaultroute=0 and a high gateway metric (IPTV 2000,
# voice 2100). The IPTV page drops its tabs and its multicast-to-unicast tab:
# the bridge rows, then the IGMP/MLD switches, now sit in one flat card, and the
# relay is driven by rtp2httpd's own page.
# 27: internet-apply probes the running kernel for a bridge-family flowtable
# instead of assuming the vendor patch is present, and never aborts on a rule
# set the kernel rejects. Switching the page back to bridge used to leave
# network.wan on the previous PPPoE session with no br-wanup at all: the bridge
# ruleset carries a flowtable, the kernel answered it with ENOENT, and the
# failure happened before the network config was rewritten. The filter half is
# now written on its own (offload degrades to the software path with a log
# line), and leaving bridge mode drops the leftover table bridge wanup.
# 28: the PON status page puts the optical module's supply voltage and TX bias
# current in the line details, right after the configuration state and before
# PHY ready: both drive the module rather than the protocol, so they stay
# readable while the line is still hunting for a signal.
# 29: the IPTV page is two cards instead of one flat list. The IPv4/IPv6
# multicast caption row becomes the title of the second card, which now holds
# every IGMP/MLD switch; the first card keeps the hand-over topology and its
# VLANs. The multicast strings had no Chinese translation at all, and one po
# entry had lost its separator line.
# 30: onu.css followed the system preference only, so with argon.mode forced to
# dark on a light-preference machine the tiles stayed white on a dark card. The
# --pon-* palette now keys on data-argon-mode (dark / light / normal), and the
# media query is used only for the "normal" and non-Argon cases.
# 31: the Intranet page (admin/onu/hosts, order 47) ports the online-host table
# of the carrier firmware's status overview. Its data comes from a ucode helper
# over ARP and conntrack accounting instead of the vendor's luci.client-rates
# rpcd object, which this firmware does not ship; rates are differentiated in
# the browser, and "Reserve IP" writes a dhcp host section.
# 32: the Intranet page gains the four summary figures of the carrier overview
# (active connections, online users, total up/down bandwidth), the vendor icons
# that page puts in front of each hostname (the oui bundle is shipped under
# resources/onu-oui, with its own notices), and DHCPv6/SLAAC colouring of IPv6
# addresses. SLAAC addresses are discovered from the NDP neighbour cache, which
# the kernel maintains anyway; the helper gained one `ip -6 neigh show` call.
# 33: the Intranet page loses its "Static lease" column and with it every write:
# the dhcp UCI read/write grant is withdrawn from the ACL and the page is now
# read-only. DHCPv6/SLAAC colours move to a blue/orange pair with a colour bar
# per address, a DUID-keyed DHCPv6 lease is folded back into its MAC row so one
# device shows both kinds of address, and the two bandwidth tiles switch to Mbps.
# Per-host counters scale their unit and their decimals with the magnitude, so a
# 999.9 KiB/s reading no longer paints over the next column.
# 34: the Intranet page gains an optional traffic history with its own settings
# card at the bottom: /etc/config/onu-hosts carries enabled / retention (days) /
# path, the helper grew `status` and `store` subcommands, and the page flushes
# this session's deltas every 30 seconds. Unlike the carrier firmware, which
# keeps its totals in /tmp for the lifetime of a boot and offers no controls, both
# the location and the retention are configurable, and entries are pruned on
# write.
# 35: the Intranet page has no settings card and no UCI at all: the history path
# (/tmp) and its 7-day retention are constants, so nothing on this page can be
# pointed at flash. The history now also keeps the hostname and address, which
# lets a host that left the LAN keep a greyed "offline" row - the same mechanism
# the carrier firmware gets from its lease history. The OUI table is regenerated
# from the IEEE MA-L/MA-M/MA-S registries by tools/build-oui.py: 8712 -> 19783
# prefixes, 42 -> 278 vendors, and 15 more brand icons (Simple Icons, CC0).
# 36: every column of the Intranet table sorts from its header - click toggles the
# direction, a different column starts ascending, missing values always sink, and
# the choice is remembered in localStorage. Addresses sort by value (IPv4 as an
# integer, IPv6 expanded to eight hextets) rather than by text.
# 37: IPv4 addresses carry their assignment source the way IPv6 ones already do:
# a DHCP lease (green), a static lease from the DHCP configuration (violet) or an
# address set on the device itself (rose). The dhcp host sections are read for
# the middle case, because this firmware reports a reserved host with an ordinary
# lease expiry, so the lease table cannot separate it from a dynamic one; the
# grant is read-only and the page stays unable to change a reservation.
# 38: the diagnostics page gains a "VLAN detection" card between the line
# diagnostics and the operations card. /usr/libexec/onu-vlan-scan walks the
# uplink one VLAN at a time with pppoe-discovery (discovery only, no session),
# falls back to udhcpc where no BRAS answers, probes the untagged uplink and
# counts the tags the OLT already floods, and reports the access concentrator or
# the offered lease per hit. The pace is deliberately slow and batched: a BRAS
# rate-limits PADI, and roughly 40 in a couple of minutes silence the whole line
# for 10-15 minutes - which would turn every further probe into a false
# negative. Once a VLAN has answered it is re-probed after every batch and the
# scan stops itself if it goes quiet. The passive pass reads one *or two* 802.1q
# tags out of the same capture (QinQ is how a multicast service is often built)
# and classifies each chain as IGMP / multicast / PPPoE / DHCP / other instead of
# guessing from a group address range, which differs by region; the group
# addresses are only sampled as evidence. A multicast VLAN can never be probed -
# it answers no PADI and usually no DHCP - so it only ever shows up in that
# observed list, and only while it is streaming. A hit only pre-fills the
# internet page through a query argument: nothing is written to UCI by the scan.
# The collect bundle now carries the scan state and log, and onu-internet.
# 39: the Intranet page (admin/onu/hosts) and its onu-online-hosts helper are
# gone: the page moved to luci-app-clients (now in the luci-app-airoha feed),
# which serves it - plus a LAN/WAN
# traffic split and a DNS query tab - on targets that never install this
# package. +ucode left the dependency list with it, as did the luci-rpc
# lease/hint grants that nothing else here used. onu.css still carries the
# .onu-hosts rules nothing references now; they are dead weight to drop the next
# time that file is opened.
# 40: finish the cleanup 39 promised. onu.css drops the 43 .onu-hosts rules
# nothing referenced any more (1189 -> 894 lines), DESIGN.md loses section 10 and
# the menu-table row, onu.po loses the 25 entries only that page used (709 ->
# 684), and the 501 KB OUI icon bundle leaves the package for luci-app-clients -
# it was the last thing here that another page reached into.
# 41: Internet bridge offers a management-trunk hand-over. It keeps the raw
# LAN port in br-lan for untagged ONU access and bridges its VLAN child to the
# PON service, so a VLAN-aware downstream router can dial PPPoE and still reach
# LuCI over the same cable. Dedicated-port bridge remains the default.
# 42: add untagged PPPoE hand-over with management on the same LAN port.
# 43: restore released internet ports and their LAN VLAN membership.
# 44: share released LAN port ownership across all three ONU services.
# 45: merge downstream PON multicast into the IPTV service VLAN in single cable mode.
# 46: keep bridge snooping in LuCI and leave PPE experiments to the driver CLI.
# 48: add a read-only PPPoE diagnosis card with manual refresh.
# 49: enable bridge-nf-filter-pppoe-tagged while bridging (PPPoE offload) and
#     disable MAC learning on every downstream multicast VLAN port.
# 52: add a link health card, cross-page VLAN checks and a quick setup; keep a
#     user static relay address and make the downstream multicast flood opt-in.
#     Translate health details using stable status codes and format arguments.
# 53: explain that PON mode changes require a system reboot, show pending mode
#     warnings and offer an explicit reboot confirmation after changes are applied.
# 54: also guard unsubmitted form edits before issuing a confirmed reboot.
# 55: share all six PON modes, document V2.0 identity defaults and translate
#     the password authentication choice as Password认证.
# 56: omit disabled on writable mode-reboot buttons; disabled="false" still
#     disables a native HTML button.
# 57: share the four released mode choices and confirmed system reboot flow.
# 58: follow main's confirmed reboot flow while retaining all six experimental modes.
# 59: unify hardware and authentication as ONU Identity and share the line serial
#     between OMCI and OAM, retaining the old routes as aliases. Honor restored
#     legacy auth/type options and preserve the empty driver-default mode.
# 60: load ONU menu icons with the Argon shell on every authenticated page.
# 61: ship menu icons independently of the current ONU view for the firmware
#     Argon feed patch, including the legacy hardware/config menu entries.
# 62: merge identity/IPTV features into main; polish settings and defaults.
# 63: enforce identity field limits and preserve contextual translations.
# 64: size dropdowns and text inputs separately within responsive cards.
# 65: remove IPTV status details and keep its enable flag in service settings.
# 66: regroup EPON identity fields, hide the Ethernet port count and expose
#     the wire-backed firmware version as Software version.
# 67: opt in to 38-byte CTC ONU information and gate its compatibility fields.
# 68: move chipset ID to the EPON identity tab; keep Ethernet count hidden.
# 69: preserve menu icon CSS during packaging and keep touch LAN choices
#     beside their control instead of underneath Argon's sidebar.
# 70: validate static voice network values in the backend and reject unknown modes.
PKG_RELEASE:=70

PKG_LICENSE:=Apache-2.0 GPL-2.0-only

# The LuCI CSSTidy 1.3 host tool drops @supports blocks, including the menu
# icon pseudo-elements, and corrupts modern selectors in onu.css. Ship both
# stylesheets verbatim even when CONFIG_LUCI_CSSTIDY is enabled globally.
LUCI_MINIFY_CSS:=0

# Scripts under root/usr/libexec and root/etc/init.d must keep their executable
# bit - 0755 in git. luci.mk copies root/ with $(CP), which preserves the mode,
# so the mode recorded in git is what ends up on the target (0775 there, from
# the build umask). Never move these to INSTALL_DATA: a non-executable
# internet-apply silently disables the whole internet page, and the same applies
# to iptv-apply / voice-apply. If the sources are ever shipped through the image
# files/ overlay instead of the package, add an explicit chmod 0755 in the build
# step - a plain shell redirect there creates the file with the umask and drops
# the x bit (0644/0664), which is exactly how it can be lost.

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage: feed scanner marker; luci.mk generates the package rules.
