# SPDX-License-Identifier: Apache-2.0
# Validation helpers shared by voice-apply and its offline tests.

normalize_voice_mode() {
	case "$VN_MODE" in
		''|route) VN_MODE='route' ;;
		bridge|trunk) ;;
		*)
			if [ "$VN_ENABLED" = 1 ]; then
				fail "Unknown voice network mode $VN_MODE"
			fi
			VN_MODE='route'
			;;
	esac
}

validate_ipv4() {
	[ -n "$1" ] || return 1
	printf '%s\n' "$1" | awk -F. '
		NF != 4 { exit 1 }
		{
			for (i = 1; i <= 4; i++) {
				if ($i !~ /^[0-9]+$/ || length($i) > 3 || $i + 0 > 255)
					exit 1
			}
		}
	'
}

validate_ipv4_netmask() {
	validate_ipv4 "$1" || return 1
	printf '%s\n' "$1" | awk -F. '
		{
			partial = 0
			for (i = 1; i <= 4; i++) {
				if ($i !~ /^(255|254|252|248|240|224|192|128|0)$/)
					exit 1
				if (partial && $i + 0 != 0)
					exit 1
				if ($i + 0 != 255)
					partial = 1
			}
		}
	'
}

validate_voice_static_config() {
	[ -n "$VN_IPADDR" ] || fail "A static voice interface needs an IP address"
	validate_ipv4 "$VN_IPADDR" || fail "Invalid static voice IP address"
	[ -n "$VN_NETMASK" ] || fail "A static voice interface needs a subnet mask"
	validate_ipv4_netmask "$VN_NETMASK" || fail "Invalid static voice subnet mask"

	if [ -n "$VN_GATEWAY" ]; then
		validate_ipv4 "$VN_GATEWAY" || fail "Invalid static voice gateway"
	fi

	local dns_server
	for dns_server in $VN_DNS; do
		validate_ipv4 "$dns_server" || fail "Invalid static voice DNS server"
	done
}
