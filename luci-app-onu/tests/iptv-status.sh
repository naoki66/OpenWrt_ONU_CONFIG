#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Run on OpenWrt inside an empty network namespace:
# ip netns exec <test-namespace> bash tests/iptv-status.sh
set -eo pipefail
test "$(ls /sys/class/net | tr '\n' ' ')" = 'lo ' || {
	echo 'An empty network namespace is required' >&2
	exit 2
}
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/delta"
touch "$work/onu-iptv" "$work/firewall" "$work/network"
export work UCI_CONFIG_DIR="$work"
uci() { /sbin/uci -c "$work" -t "$work/delta" "$@"; }
export -f uci
status() {
	uci commit
	bash "$root/root/usr/libexec/iptv-status" status >"$work/status.json"
}
expect() {
	local got
	got=$(jsonfilter -i "$work/status.json" -e "$1")
	[ "$got" = "$2" ] || {
		cat "$work/status.json"
		echo "Expected $1 = $2, got $got" >&2
		exit 1
	}
}
uci set onu-iptv.config=iptv
uci set onu-iptv.config.enabled=0
status
expect '@.state' off
expect '@.fix.available' false
expect '@.checks[@.id="config"].code' disabled

uci set onu-iptv.config.enabled=1
uci set onu-iptv.config.mode=trunk
uci set onu-iptv.config.service_vlan=85
uci set onu-iptv.config.trunk_port=lan1
uci set onu-iptv.config.uplink=pon0
for dev in pon0 lan1 br-mux-1 wrong-br; do
	ip link add "$dev" type bridge
	ip link set "$dev" up
done
ip link add link pon0 name mux-up1 type vlan id 85
ip link add link lan1 name mux-dn1 type vlan id 85
for dev in mux-up1 mux-dn1; do ip link set "$dev" master br-mux-1 up; done
ip link set pon0 down
ip link set lan1 down
ip link set br-mux-1 down
status
expect '@.checks[@.id="filter"].state' info
expect '@.checks[@.id="mux-up1"].state' pending
expect '@.checks[@.id="br-mux-1"].state' pending
expect '@.checks[@.id="mux-dn1"].state' pending
expect '@.checks[@.id="config"].code' config
expect '@.checks[@.id="config"].args[0]' trunk
expect '@.checks[@.id="config"].args[1]' 85
expect '@.checks[@.id="filter"].code' filter-unneeded
expect '@.checks[@.id="mux-up1"].code' uplink
expect '@.checks[@.id="mux-up1"].args[0]' mux-up1
expect '@.checks[@.id="mux-up1"].args[1]' pon0
expect '@.checks[@.id="br-mux-1"].code' bridge
expect '@.checks[@.id="mux-dn1"].code' downstream
expect '@.checks[@.id="mux-dn1"].args[2]' 1
expect '@.metrics.rx_bytes' "$(cat /sys/class/net/mux-dn1/statistics/rx_bytes)"
expect '@.metrics.tx_bytes' "$(cat /sys/class/net/mux-dn1/statistics/tx_bytes)"
grep -q 'mcast_flood=1' "$work/status.json"
if grep -q 'mcast_flood=?' "$work/status.json"; then exit 1; fi

ip link set mux-dn1 master wrong-br
status
expect '@.checks[@.id="mux-dn1"].state' error
expect '@.checks[@.id="mux-dn1"].code' downstream-unbridged
expect '@.checks[@.id="mux-dn1"].args[1]' br-mux-1
expect '@.ok' false
ip link set mux-dn1 master br-mux-1

uci set onu-iptv.config.multicast_vlan=51
status
expect '@.checks[@.id="filter"].state' error
expect '@.checks[@.id="filter"].code' filter-missing
expect '@.checks[@.id="mux-mc1"].state' pending
expect '@.checks[@.id="mux-mc1"].code' multicast-pending
uci set onu-iptv.config.multicast_vlan=85
status
expect '@.checks[@.id="config"].state' error
expect '@.checks[@.id="config"].code' invalid-multicast-vlan

# JSON arguments must survive quotes and backslashes before LuCI formats them.
uci set firewall.iptv_relay_zone=zone
uci set 'firewall.iptv_relay_zone.network=quoted"network\name'
status
expect '@.checks[@.id="relay-zone"].code' relay
expect '@.checks[@.id="relay-zone"].args[0]' 'quoted"network\name'
echo 'IPTV status: disabled, carrier, master, filter, counters, VLAN and localization checks passed'
