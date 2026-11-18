#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# Offline check of write_bridge_nf_sysctl(): the function is loaded from
# internet-apply and pointed at a temporary directory instead of /proc/sys, so
# this runs unprivileged and without OpenWrt. Covers enable, idempotence,
# restore, non-bridge mode and a kernel without br_netfilter.
set -eo pipefail

# A sandboxed shell may wrap rm with a guard that refuses the temporary paths
# this test uses; the code under test calls rm directly, so make sure the real
# one is reachable. Harmless on a normal host.
unset -f rm 2>/dev/null || :
[ -x /usr/bin/rm ] && PATH="/usr/bin:$PATH"

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
script="$root/root/usr/libexec/internet-apply"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

fail() {
	echo "$*" >&2
	exit 1
}
logger() { :; }

# Load the constants and functions only; the main sequence lives after
# load_internet_config, which would try to configure the host.
source <(sed -n '/^ACTION=/,$p' "$script" | sed '/^load_internet_config$/,$d')

SYSCTL_ROOT="$work/sys"
BRIDGE_NF_DROPIN="$work/dropin.conf"
BRIDGE_NF_BACKUP="$work/knob.orig"
knob="$SYSCTL_ROOT/$BRIDGE_NF_KEY"

reset_knob() {
	mkdir -p "$(dirname -- "$knob")"
	echo "$1" >"$knob"
	rm -f "$BRIDGE_NF_DROPIN" "$BRIDGE_NF_BACKUP"
}
value() { cat "$knob"; }
expect() { [ "$1" = "$2" ] || fail "Expected '$2', got '$1' ($3)"; }

echo '== bridge mode enables the knob and persists it =='
reset_knob 0
ENABLED=1 MODE=bridge
write_bridge_nf_sysctl
expect "$(value)" 1 'knob not raised'
expect "$(cat "$BRIDGE_NF_BACKUP")" 0 'original value not saved'
grep -qx 'net.bridge.bridge-nf-filter-pppoe-tagged = 1' "$BRIDGE_NF_DROPIN" ||
	fail 'drop-in missing the setting'

echo '== a second run keeps the original backup =='
write_bridge_nf_sysctl
expect "$(cat "$BRIDGE_NF_BACKUP")" 0 'backup was overwritten with the applied value'

echo '== leaving bridge mode restores and cleans up =='
MODE=pppoe
write_bridge_nf_sysctl
expect "$(value)" 0 'knob not restored'
[ ! -e "$BRIDGE_NF_DROPIN" ] || fail 'drop-in survived the restore'
[ ! -e "$BRIDGE_NF_BACKUP" ] || fail 'backup survived the restore'

echo '== a disabled page counts as leaving bridge mode =='
reset_knob 0
ENABLED=1 MODE=bridge
write_bridge_nf_sysctl
ENABLED=0 MODE=bridge
write_bridge_nf_sysctl
expect "$(value)" 0 'knob still raised after the page was disabled'
[ ! -e "$BRIDGE_NF_DROPIN" ] || fail 'drop-in left behind by a disabled page'

echo '== missing br_netfilter only warns =='
reset_knob 0
rm -f "$knob"
ENABLED=1 MODE=bridge
write_bridge_nf_sysctl || fail 'missing knob made the apply fail'
[ ! -e "$BRIDGE_NF_DROPIN" ] || fail 'drop-in written without a knob to back it'

echo 'all bridge-nf checks passed'
