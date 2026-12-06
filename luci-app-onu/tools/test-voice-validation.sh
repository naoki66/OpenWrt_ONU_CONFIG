#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd)

fail() {
	echo "$*" >&2
	exit 1
}

. "$root/root/usr/libexec/voice-validation.sh"

expect_rejected() {
	if ( "$@" ) >/dev/null 2>&1; then
		fail "Expected validation to reject: $*"
	fi
}

VN_MODE=''
VN_ENABLED=1
normalize_voice_mode
[ "$VN_MODE" = route ] || fail 'Empty voice mode did not default to route'
VN_MODE=trunk
normalize_voice_mode
[ "$VN_MODE" = trunk ] || fail 'Valid voice mode changed unexpectedly'
VN_MODE=invalid
expect_rejected normalize_voice_mode
VN_ENABLED=0
normalize_voice_mode
[ "$VN_MODE" = route ] || fail 'Disabled voice config did not keep a safe mode default'
VN_MODE=invalid
VN_ENABLED=1

VN_IPADDR=192.0.2.10
VN_NETMASK=255.255.255.128
VN_GATEWAY=192.0.2.1
VN_DNS='192.0.2.53 198.51.100.53'
validate_voice_static_config
VN_NETMASK=0.0.0.0
validate_voice_static_config
VN_NETMASK=255.255.255.255
validate_voice_static_config

VN_IPADDR=192.0.2.999
expect_rejected validate_voice_static_config
VN_IPADDR=192.0.2.10
VN_NETMASK=255.0.255.0
expect_rejected validate_voice_static_config
VN_NETMASK=255.255.255.0
VN_GATEWAY=not-an-ip
expect_rejected validate_voice_static_config
VN_GATEWAY=''
VN_DNS='192.0.2.53 bad-dns'
expect_rejected validate_voice_static_config

echo 'voice validation checks passed'
