#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Run with OpenWrt's uci on PATH. No system configuration is modified.
set -eo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
uci_bin=$(command -v uci)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/delta"

uci() { "$uci_bin" -c "$tmp" -C "$tmp" -t "$tmp/delta" "$@"; }
fail() { echo "$*" >&2; exit 1; }
. "$root/root/usr/libexec/onu-lan-ownership.sh"

member() { onu_lan_has_token "network.$BR_LAN_SECTION.ports" "$1"; }
expect_missing() { ! uci -q get "$1" >/dev/null || fail "$1 still exists"; }
reset_network() {
	uci -q revert network || :
	uci import network <<'EOF'
config device
	option name 'br-lan'
	option type 'bridge'
	list ports 'lan3'
EOF
	BR_LAN_SECTION=$(onu_lan_sections device)
	[ -n "$BR_LAN_SECTION" ] || fail 'Missing anonymous br-lan'
}

reset_network
uci set network.wan_bridge=device
uci add_list network.wan_bridge.ports=pon0
uci add_list network.wan_bridge.ports=lan1
onu_lan_track_bridge wan_bridge pon0
onu_lan_return_released
if member lan1; then fail 'Business bridge port was returned'; fi
uci delete network.wan_bridge
uci import onu-voice <<'EOF'
config network 'network'
	option enabled '1'
	option mode 'bridge'
	option lan_port 'lan1'
EOF
onu_lan_return_released
if member lan1; then fail 'Pending voice assignment was returned'; fi
uci set network.voice_bridge=device
uci set network.voice_bridge.type=bridge
uci add_list network.voice_bridge.ports=lan1
onu_lan_return_released
if member lan1; then fail 'Port was returned during cross-service handover'; fi
uci set onu-voice.network.enabled=0
uci delete network.voice_bridge
uci set network.lan1=interface
uci set network.lan1.device=lan1
uci set network.lan1.proto=none
uci set network.lan1.onu_orphan=1
onu_lan_return_released
onu_lan_cleanup_helpers
member lan1 || fail 'Released LAN1 did not return to br-lan'
expect_missing network.lan1
expect_missing "network.$BR_LAN_SECTION.onu_released_ports"
if member lan2; then fail 'Untracked LAN2 was added'; fi

reset_network
uci set network.management_vlan=bridge-vlan
uci set network.management_vlan.device=br-lan
uci set network.management_vlan.vlan=10
uci add_list network.management_vlan.ports='lan3:u*'
uci set network.tagged_vlan=bridge-vlan
uci set network.tagged_vlan.device=br-lan
uci set network.tagged_vlan.vlan=20
onu_lan_track lan1
onu_lan_track lan2
onu_lan_remember "$BR_LAN_SECTION" lan1
onu_lan_remember management_vlan 'lan1:u*'
onu_lan_remember tagged_vlan 'lan1:t'
onu_lan_return_released
member lan1 || fail 'Recorded bridge member missing'
onu_lan_has_token network.management_vlan.ports 'lan1:u*' || fail 'Original PVID missing'
onu_lan_has_token network.tagged_vlan.ports 'lan1:t' || fail 'Original tagged membership missing'
if member lan2; then fail 'Guessed LAN2 VLAN membership'; fi
onu_lan_has_token "network.$BR_LAN_SECTION.onu_released_ports" lan2 || fail 'Lost pending release'

reset_network
onu_lan_track lan1
uci set network.lan1=interface
uci set network.lan1.device=lan1
uci set network.lan1.proto=none
onu_lan_return_released
onu_lan_cleanup_helpers
if member lan1; then fail 'Unmarked interface was joined to management'; fi
[ "$(uci get network.lan1.proto)" = none ] || fail 'Unmarked interface was removed'
uci delete network.lan1
uci set network.manual_vlan=device
uci set network.manual_vlan.type=8021q
uci set network.manual_vlan.ifname=lan1
onu_lan_return_released lan1
if member lan1; then fail 'Manual VLAN parent was joined to management'; fi
echo 'LAN ownership checks passed'
