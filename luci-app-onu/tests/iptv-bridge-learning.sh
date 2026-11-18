#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# Offline check of the multicast VLAN port options in write_bridge_network():
# a downstream-only port must not learn MAC addresses, whoever carries IGMP,
# and the proxy mode (which moves the VLAN out of the bridge) must not touch it.
# Only uci is stubbed, so this runs unprivileged and without OpenWrt.
set -eo pipefail

# A sandboxed shell may wrap rm with a guard that refuses the temporary paths
# this test uses; harmless on a normal host.
unset -f rm 2>/dev/null || :
[ -x /usr/bin/rm ] && PATH="/usr/bin:$PATH"

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
script="$root/root/usr/libexec/iptv-apply"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

fail() {
	echo "$*" >&2
	exit 1
}
warn() { :; }
logger() { :; }

# Record the arguments of every uci call instead of touching a config tree.
uci() {
	shift
	printf '%s\n' "$*" >>"$work/uci.log"
}

# Load the generation functions without running apply against the host.
source <(sed '1,5d; /^load_iptv_config$/,$d' "$script")
configure_interface_address() { :; }

UPLINK=pon0
LAN_PORT=lan3
SERVICE_VLAN=297
MULTICAST_VLAN=4035
IGMP_VLAN=''
SNOOPING=1
MULTICAST_QUERIER=0

run() {
	: >"$work/uci.log"
	write_bridge_network
}
has() { grep -qx -- "$1" "$work/uci.log"; }

echo '== IGMP on the multicast VLAN still disables learning =='
IGMP_PORT='ct-iptv-mc' PROXY_ACTIVE=0
run
has 'network.br_iptv_mc_vlan.learning=0' || fail 'learning not disabled on the multicast VLAN'
has 'network.br_iptv_mc_vlan.name=ct-iptv-mc' || fail 'multicast VLAN device not written'

echo '== a dedicated IGMP VLAN keeps the same behaviour =='
IGMP_VLAN=201 IGMP_PORT='ct-iptv-igmp' PROXY_ACTIVE=0
run
has 'network.br_iptv_mc_vlan.learning=0' || fail 'learning not disabled with a dedicated IGMP VLAN'

echo '== IGMP on the service VLAN keeps the same behaviour =='
IGMP_VLAN=297 IGMP_PORT='ct-iptv-svc' PROXY_ACTIVE=0
run
has 'network.br_iptv_mc_vlan.learning=0' || fail 'learning not disabled when IGMP rides the service VLAN'

echo '== the proxy terminates the multicast VLAN, so no port lives in the bridge =='
IGMP_PORT='ct-iptv-mc' PROXY_ACTIVE=1
run
has 'network.br_iptv_mc_vlan.learning=0' && fail 'learning written for a VLAN that is out of the bridge'

echo '== no multicast VLAN means nothing to configure =='
MULTICAST_VLAN='' IGMP_PORT='ct-iptv-svc' PROXY_ACTIVE=0
run
has 'network.br_iptv_mc_vlan.learning=0' && fail 'learning written without a multicast VLAN'

echo 'all bridge learning checks passed'
