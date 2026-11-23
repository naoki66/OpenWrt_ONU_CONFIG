# SPDX-License-Identifier: Apache-2.0
# Shared LAN ownership bookkeeping for the ONU apply scripts.

onu_lan_has_token() {
	local key="$1" token="$2" value
	for value in $(uci -q get "$key"); do
		[ "$value" != "$token" ] || return 0
	done
	return 1
}

onu_lan_is_port() {
	case "$1" in lan[0-9]*) ;; *) return 1 ;; esac
	case "${1#lan}" in *[!0-9]*) return 1 ;; esac
	return 0
}

onu_lan_track() {
	local port="$1"
	onu_lan_is_port "$port" || return 0
	[ -n "$BR_LAN_SECTION" ] || return 0
	onu_lan_has_token "network.$BR_LAN_SECTION.onu_released_ports" "$port" ||
		uci add_list "network.$BR_LAN_SECTION.onu_released_ports=$port" ||
		fail "Cannot record ownership of $port"
}

onu_lan_track_bridge() {
	local section="$1" port
	for port in $(uci -q get "network.$section.ports"); do
		[ "$port" != "${2:-}" ] || continue
		onu_lan_track "$port"
	done
}

onu_lan_remember() {
	local section="$1" token="$2" key
	key="network.$section.luci_wanup_lan_members"
	onu_lan_has_token "$key" "$token" ||
		uci add_list "$key=$token" || fail "Cannot save LAN membership for $token"
}

onu_lan_forget() {
	local key="$1" token="$2"
	uci del_list "$key=$token" || fail "Cannot clear $token from $key"
	if [ -z "$(uci -q get "$key")" ]; then
		uci -q delete "$key" || :
	fi
}

onu_lan_sections() {
	uci -q -X show network | sed -n "s/^network\.\([^.]*\)=$1$/\1/p"
}

onu_lan_bridge_vlans() {
	local section
	for section in $(onu_lan_sections bridge-vlan); do
		[ "$(uci -q get "network.$section.device")" != br-lan ] || printf '%s\n' "$section"
	done
}

onu_lan_marked_helper() {
	local port="$1"
	onu_lan_is_port "$port" &&
		[ "$(uci -q get "network.$port")" = interface ] &&
		[ "$(uci -q get "network.$port.device")" = "$port" ] &&
		[ "$(uci -q get "network.$port.proto")" = none ] &&
		[ "$(uci -q get "network.$port.onu_orphan")" = 1 ]
}

# Check generated topology after replacing the current service's sections.
# Other services may also have a pending dedicated assignment at boot.
onu_lan_reserved() {
	local port="$1"
	if [ "$(uci -q get onu-internet.config.enabled)" = 1 ] &&
		[ "$(uci -q get onu-internet.config.mode)" = bridge ]; then
		case "$(uci -q get onu-internet.config.handoff)" in
			''|dedicated) onu_lan_has_token onu-internet.config.ports "$port" && return 0 ;;
		esac
	fi
	if [ "$(uci -q get onu-iptv.config.enabled)" = 1 ] &&
		[ "$(uci -q get onu-iptv.config.mode)" = bridge ] &&
		[ "$(uci -q get onu-iptv.config.lan_port)" = "$port" ]; then
		return 0
	fi
	if [ "$(uci -q get onu-voice.network.enabled)" = 1 ] &&
		[ "$(uci -q get onu-voice.network.mode)" = bridge ] &&
		[ "$(uci -q get onu-voice.network.lan_port)" = "$port" ]; then
		return 0
	fi
	return 1
}

onu_lan_matches_device() {
	case "$1" in "$2"|"$2".*) return 0 ;; *) return 1 ;; esac
}

onu_lan_claimed() {
	local port="$1" section token key master
	onu_lan_reserved "$port" && return 0
	for section in $(onu_lan_sections interface); do
		if [ "$section" = "$port" ]; then
			onu_lan_marked_helper "$port" && continue
			return 0
		fi
		for key in device ifname; do
			for token in $(uci -q get "network.$section.$key"); do
				onu_lan_matches_device "$token" "$port" && return 0
			done
		done
	done
	for section in $(onu_lan_sections device) $(onu_lan_sections bridge-vlan); do
		[ "$section" != "$BR_LAN_SECTION" ] || continue
		if [ "$(uci -q get "network.$section")" = bridge-vlan ] &&
			[ "$(uci -q get "network.$section.device")" = br-lan ]; then
			continue
		fi
		for token in $(uci -q get "network.$section.ports"); do
			onu_lan_matches_device "${token%%:*}" "$port" && return 0
		done
		for token in $(uci -q get "network.$section.ifname"); do
			onu_lan_matches_device "$token" "$port" && return 0
		done
	done
	# Preserve an externally created bridge. An old managed bridge can
	# still exist until netifd reloads the UCI topology we just built.
	master="$(readlink "/sys/class/net/$port/master" || :)"
	case "${master##*/}" in
		''|br-lan|br-wanup|br-iptv|br-voice) return 1 ;;
		*) return 0 ;;
	esac
}

onu_lan_restore_members() {
	local section="$1" port="$2" token value found
	for token in $(uci -q get "network.$section.luci_wanup_lan_members"); do
		[ "${token%%:*}" = "$port" ] || continue
		found=0
		for value in $(uci -q get "network.$section.ports"); do
			[ "${value%%:*}" != "$port" ] || { found=1; break; }
		done
		[ "$found" -eq 1 ] || uci add_list "network.$section.ports=$token" ||
			fail "Cannot restore LAN membership for $port"
		onu_lan_forget "network.$section.luci_wanup_lan_members" "$token"
	done
}

# With explicit arguments, restore only selected management/trunk ports.
# Otherwise return all tracked ports that no longer have an owner.
onu_lan_return_released() {
	local port section vlans filtered
	[ -n "$BR_LAN_SECTION" ] || return 0
	[ "$(uci -q get "network.$BR_LAN_SECTION.type")" = bridge ] || return 0
	if [ "$#" -eq 0 ]; then
		set -- $(uci -q get "network.$BR_LAN_SECTION.onu_released_ports")
	fi
	vlans="$(onu_lan_bridge_vlans)"
	filtered="$(uci -q get "network.$BR_LAN_SECTION.vlan_filtering" || :)"
	for port in "$@"; do
		onu_lan_is_port "$port" || continue
		onu_lan_has_token "network.$BR_LAN_SECTION.onu_released_ports" "$port" || continue
		onu_lan_claimed "$port" && continue
		onu_lan_restore_members "$BR_LAN_SECTION" "$port"
		for section in $vlans; do
			onu_lan_restore_members "$section" "$port"
		done
		if ! onu_lan_has_token "network.$BR_LAN_SECTION.ports" "$port"; then
			# Without a snapshot, never invent VLAN membership or a PVID.
			[ -z "$vlans" ] || continue
			case "$filtered" in 1|on|true|yes|enabled) continue ;; esac
			uci add_list "network.$BR_LAN_SECTION.ports=$port" ||
				fail "Cannot return $port to br-lan"
		fi
		onu_lan_forget "network.$BR_LAN_SECTION.onu_released_ports" "$port"
	done
}

onu_lan_cleanup_helpers() {
	local port section
	for port in $(onu_lan_sections interface); do
		onu_lan_marked_helper "$port" || continue
		for section in $(onu_lan_sections device); do
			[ "$(uci -q get "network.$section.type")" = bridge ] || continue
			onu_lan_has_token "network.$section.ports" "$port" || continue
			uci delete "network.$port" || fail "Cannot reclaim orphan interface $port"
			break
		done
	done
}
