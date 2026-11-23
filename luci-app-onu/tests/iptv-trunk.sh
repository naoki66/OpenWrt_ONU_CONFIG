#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Requires iproute2, nft, OpenWrt uci and unprivileged user namespaces.
set -eo pipefail

case "${1:-}" in
	isolated) mount -t sysfs sysfs /sys ;;
	# ip netns exec already supplies a private network and sysfs mount.
	netns) ;;
	*) exec unshare -Urnm bash "$0" isolated ;;
esac
if ! nft add table bridge iptv_probe; then
	echo 'Kernel does not support the nftables bridge family' >&2
	exit 77
fi
nft delete table bridge iptv_probe
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
script="$root/root/usr/libexec/iptv-apply"
helper="$root/root/usr/libexec/iptv-trunk-multicast"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
# Load the generation functions without running apply against the host.
source <(sed '1,5d; /^load_iptv_config$/,$d' "$script")
fail() { echo "$*" >&2; exit 1; }
warn() { :; }
check_internet_port() { :; }
check_voice_port() { :; }

uci_bin=$(command -v uci)
mkdir "$work/delta"
touch "$work/network" "$work/onu-iptv" "$work/firewall"
# Also make this function available to the helper's shell.
export work uci_bin
uci() { "$uci_bin" -c "$work" -C "$work" -t "$work/delta" "$@"; }
export -f uci
run_helper() {
	bash -s -- "$1" < <(sed 's|/var/run/iptv-trunk-multicast.lock|${work}/multicast.lock|' "$helper")
}
expect_missing() { ! uci -q get "$1" >/dev/null || fail "$1 still exists"; }
expect() { [ "$1" = "$2" ] || fail "Expected '$2', got '$1'"; }

NFT_FILE="$work/iptv.nft"
ENABLED=1 MODE=trunk UPLINK=pon0 TRUNK_PORT=lan1 LAN_PORT=lan2
SERVICE_VLAN=0297 MULTICAST_VLAN=04035 IGMP_VLAN=stale
IGMP_SNOOPING=0 MLD_SNOOPING=0 MULTICAST_QUERIER=0 PROXY_ACTIVE=0
UNICAST=1 UNICAST_ADDR=''
for dev in "$UPLINK" "$TRUNK_PORT" "$LAN_PORT"; do
	# Stripped device images may omit kmod-dummy; an empty bridge also works
	# as an isolated VLAN parent (IPTV_TEST_LINK_TYPE=bridge).
	ip link add "$dev" type "${IPTV_TEST_LINK_TYPE:-dummy}"
	ip link set "$dev" up
done
validate_config
expect "$SERVICE_VLAN:$MULTICAST_VLAN" 297:4035
resolve_snooping
resolve_unicast
expect "$SNOOPING:$UNICAST_DEV" 1:br-mux-1
write_nft_rules
nft -f "$NFT_FILE"
nft -f "$NFT_FILE"
nft list chain bridge iptv multicast_forward >"$work/forward"
grep -q 'oifname "mux-dn1"' "$work/forward"

uci set network.mux_up2=device
uci set network.mux_iptv_2=interface
remove_managed_network
write_trunk_network
expect "$(uci get network.mux_dn1.vid)" 297
expect "$(uci get network.mux_up1.vid)" 297
expect "$(uci get network.mux_br1.ports)" 'mux-up1 mux-dn1'
expect_missing network.mux_up2
expect_missing network.mux_iptv_2

# A static address on the relay interface is user input: it must survive the
# managed-section sweep when no unicast address overrides it.
uci set network.mux_iptv_1=interface
uci set network.mux_iptv_1.proto=static
uci set network.mux_iptv_1.ipaddr=10.10.30.2
uci set network.mux_iptv_1.netmask=255.255.255.0
UNICAST_ADDR=''
capture_static_address
remove_managed_network
write_trunk_network
expect "$(uci get network.mux_iptv_1.proto)" static
expect "$(uci get network.mux_iptv_1.ipaddr)" 10.10.30.2
expect "$(uci get network.mux_iptv_1.netmask)" 255.255.255.0
STATIC_SECTION='' STATIC_IPADDR='' STATIC_NETMASK=''

uci set onu-iptv.config=iptv
uci set onu-iptv.config.enabled=1
uci set onu-iptv.config.mode=trunk
uci set onu-iptv.config.service_vlan=297
uci set onu-iptv.config.multicast_vlan=04035
uci set onu-iptv.config.trunk_port=lan1
uci add_list onu-iptv.config.trunk_vlans=4050
uci set onu-iptv.config.unicast_vlan=4050
ip link add br-mux-1 type bridge mcast_snooping 1
ip link add link pon0 name mux-up1 type vlan id 297
ip link add link lan1 name mux-dn1 type vlan id 297
for dev in mux-up1 mux-dn1; do ip link set "$dev" master br-mux-1 up; done
ip link set br-mux-1 up
run_helper sync
run_helper sync
test -e /sys/class/net/br-mux-1/brif/mux-mc1
ip -d -o link show dev mux-mc1 | grep -q 'id 4035 '
expect "$(cat /sys/class/net/mux-dn1/brport/multicast_router)" 0
expect "$(cat /sys/class/net/mux-dn1/brport/multicast_flood)" 0

# The page switch turns the downstream port into a multicast router port.
uci set onu-iptv.config.mcast_flood=1
run_helper sync
expect "$(cat /sys/class/net/mux-dn1/brport/multicast_flood)" 1
expect "$(cat /sys/class/net/mux-dn1/brport/multicast_router)" 1
uci set onu-iptv.config.mcast_flood=0

nft delete table bridge iptv
if run_helper sync 2>/dev/null; then fail 'Attached without the firewall filter'; fi
test ! -e /sys/class/net/mux-mc1
expect "$(cat /sys/class/net/mux-dn1/brport/multicast_router)" 1
nft -f "$NFT_FILE"
run_helper sync
run_helper stop
test ! -e /sys/class/net/mux-mc1

SERVICE_VLAN=1750 MULTICAST_VLAN=2999
validate_config
remove_managed_network
write_trunk_network
expect "$(uci get network.mux_dn1.vid)" 1750
expect "$(uci get network.mux_up1.vid)" 1750
uci set onu-iptv.config.service_vlan=1750
uci set onu-iptv.config.multicast_vlan=2999
ip link del mux-up1
ip link del mux-dn1
ip link add link pon0 name mux-up1 type vlan id 1750
ip link add link lan1 name mux-dn1 type vlan id 1750
for dev in mux-up1 mux-dn1; do ip link set "$dev" master br-mux-1 up; done
run_helper sync
test -e /sys/class/net/br-mux-1/brif/mux-mc1
ip -d -o link show dev mux-mc1 | grep -q 'id 2999 '
run_helper stop
if (MULTICAST_VLAN=01750; validate_config) 2>/dev/null; then fail 'Accepted equal VLAN IDs'; fi

# Firewall: the zone is always created - an interface without one is dropped
# by firewall4, so local multicast consumers (the relay, or an rtp2httpd
# instance owned by the naoki66-iptvserver coordinator with the relay option
# off) would starve: packets reach the bridge but sockets stay empty.
uci -q delete firewall.iptv_relay_zone || :
UNICAST=0
resolve_unicast
write_unicast_firewall_zone
expect "$(uci get firewall.iptv_relay_zone.network)" mux_iptv_1
expect "$(uci get firewall.iptv_relay_zone.input)" ACCEPT
expect "$(uci get firewall.iptv_relay_zone.forward)" REJECT
UNICAST=1
resolve_unicast
write_unicast_firewall_zone
expect "$(uci get firewall.iptv_relay_zone.network)" mux_iptv_1

MULTICAST_VLAN=''
resolve_snooping
expect "$SNOOPING" 0
write_nft_rules
nft -f "$NFT_FILE"
if nft list table bridge iptv >/dev/null 2>&1; then fail 'Split VLAN filter remained'; fi

MODE=bridge IGMP_VLAN=311 MULTICAST_VLAN=312
validate_config
resolve_igmp_port
remove_managed_network
write_bridge_network
write_nft_rules
nft -f "$NFT_FILE"
nft list chain bridge iptv iptv_forward >"$work/forward"
grep -q ct-iptv-igmp "$work/forward"
expect "$(uci get network.br_iptv_dev.ports)" 'lan2 ct-iptv-svc ct-iptv-mc ct-iptv-igmp'
if nft list chain bridge iptv multicast_forward >/dev/null 2>&1; then fail 'Split VLAN hook remained'; fi
# Bridge mode: the zone is unconditional too - without the relay option it
# targets the IPTV bridge itself.
UNICAST=0
resolve_unicast
write_unicast_firewall_zone
expect "$(uci get firewall.iptv_relay_zone.network)" br_iptv
echo 'IPTV trunk, dedicated bridge and multicast helper checks passed'
