# SPDX-License-Identifier: GPL-2.0-only
# Shared by first-boot defaults and the PON start/reload path. Keep /etc/config/pon
# as the storage contract: merging LuCI pages does not rename the configuration.

pon_identity_sections() {
	uci -q show pon | sed -n "s/^pon\.\([^.=]*\)=$1\$/\1/p"
}

pon_identity_set() {
	uci set "pon.$1.$2=$3" || return 1
	PON_IDENTITY_CHANGED=1
}

pon_identity_migrate_line() {
	local line="$1" section linked current legacy loid mode

	current="$(uci -q get "pon.$line.onu_type" || :)"
	legacy="$(uci -q get "pon.$line.onu_capa" || :)"
	if [ -z "$current" ]; then
		case "$legacy" in
		0|1|2) pon_identity_set "$line" onu_type "$legacy" || return 1 ;;
		esac
	fi

	for section in $(pon_identity_sections omci); do
		linked="$(uci -q get "pon.$section.line" || :)"
		[ "$linked" = "$line" ] || continue

		legacy="$(uci -q get "pon.$line.registration_id" || :)"
		if [ -n "$legacy" ]; then
			# UCI treats an empty string as unset. Any new nonempty value wins;
			# the explicit 'none' value also wins and requests an all-zero ID.
			if ! uci -q get "pon.$section.registration_id" >/dev/null; then
				pon_identity_set "$section" registration_id "$legacy" || return 1
			fi
			uci -q delete "pon.$line.registration_id" || return 1
			PON_IDENTITY_CHANGED=1
		fi

		mode="$(uci -q get "pon.$section.auth_mode" || :)"
		if [ -z "$mode" ]; then
			# Match the daemon's pre-auth_mode interpretation exactly.
			loid="$(uci -q get "pon.$section.loid" || :)"
			mode=password
			[ -z "$loid" ] || mode=loid
			pon_identity_set "$section" auth_mode "$mode" || return 1
		fi
	done
}

pon_migrate_identity() {
	local config_file="${1:-/etc/config/pon}"
	local backup_file="${2:-/etc/pon.pre-identity-migration}"
	local line

	[ -f "$config_file" ] || return 0
	uci -q export pon >/dev/null || return 1
	# Do not commit or revert edits staged by a user or another application.
	if [ -n "$(uci -q changes pon)" ]; then
		logger -t pon 'identity migration deferred while PON changes are pending'
		return 0
	fi

	PON_IDENTITY_CHANGED=0
	for line in $(pon_identity_sections xpon); do
		if ! pon_identity_migrate_line "$line"; then
			uci -q revert pon
			return 1
		fi
	done
	[ "$PON_IDENTITY_CHANGED" = 1 ] || return 0

	# Preserve the original file before UCI's atomic commit; never log credentials.
	if ! (umask 077; cp "$config_file" "$backup_file" && chmod 0600 "$backup_file"); then
		uci -q revert pon
		return 1
	fi
	if ! uci commit pon; then
		uci -q revert pon
		return 1
	fi
	logger -t pon 'migrated legacy PON identity options; original configuration backed up'
}
