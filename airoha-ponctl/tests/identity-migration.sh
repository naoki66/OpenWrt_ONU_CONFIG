#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-only
# Run with the real OpenWrt uci CLI on PATH; only temporary configs are modified.
set -eo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
uci_bin=$(command -v uci)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/delta"
uci() {
	[ "${FAIL_UCI_SET:-0}" != 1 ] || [ "$1" != set ] || return 1
	[ "${FAIL_UCI_COMMIT:-0}" != 1 ] || [ "$1" != commit ] || return 1
	"$uci_bin" -c "$work" -C "$work" -t "$work/delta" "$@"
}
logger() { printf '%s\n' "$*" >>"$work/log"; }
. "$root/files/pon-identity.sh"
fail() { echo "$*" >&2; exit 1; }
expect() { [ "$(uci -q get "$1")" = "$2" ] || fail "Unexpected value for $1"; }
expect_missing() { ! uci -q get "$1" >/dev/null || fail "Unexpected option: $1"; }
migrate() { pon_migrate_identity "$work/pon" "$work/backup"; }
reset() {
	uci -q revert pon || :
	rm -f -- "$work/pon" "$work/backup" "$work/log"
}

# A sysupgrade-restored upstream config has SN and Registration-ID on xpon,
# no explicit auth mode, and may still call the ONU type onu_capa.
cat >"$work/pon" <<'EOF'
config xpon 'fiber'
	option device 'pon0'
	option mode ''
	option serial_number 'HWTC12345678'
	option registration_id 'text:old password'
	option onu_capa '0'
	option private_extension 'keep-me'
config omci 'custom_omci'
	option line 'fiber'
	option device 'omci0'
	option vendor_id 'ABCD'
	option registration_id ''
config oam 'custom_oam'
	option line 'fiber'
	option device 'oam0'
	option operator 'ctc'
	option loid 'EPON-USER'
	option loid_password 'epon-secret'
	option hardware_version 'V1.0'
	option software_version 'V1.1'
	option firmware_version 'V1.2'
	option loid_padding 'trailing'
EOF
cp "$work/pon" "$work/original"
migrate
cmp "$work/original" "$work/backup" || fail 'Original config was not backed up'
[ "$(LC_ALL=C ls -ld "$work/backup" | cut -c1-10)" = '-rw-------' ] || fail 'Backup is not private'
expect pon.fiber.mode ''
expect pon.fiber.serial_number HWTC12345678
expect pon.fiber.onu_type 0
expect pon.fiber.private_extension keep-me
expect pon.custom_omci.registration_id 'text:old password'
expect pon.custom_omci.auth_mode password
expect pon.custom_omci.vendor_id ABCD
expect pon.custom_oam.loid EPON-USER
expect pon.custom_oam.loid_password epon-secret
expect pon.custom_oam.hardware_version V1.0
expect pon.custom_oam.software_version V1.1
expect pon.custom_oam.firmware_version V1.2
expect pon.custom_oam.loid_padding trailing
expect_missing pon.fiber.registration_id
! grep -qE 'old password|epon-secret|EPON-USER|HWTC' "$work/log" || fail 'Secrets leaked to log'
cp "$work/pon" "$work/once"
migrate
cmp "$work/pon" "$work/once" || fail 'Second migration changed the config'
cmp "$work/original" "$work/backup" || fail 'Original backup was overwritten'

# New values, including the explicit all-zero 'none' value, always win.
reset
cat >"$work/pon" <<'EOF'
config xpon 'line0'
	option mode 'epon-10g-1g'
	option onu_type '2'
	option onu_capa '0'
	option registration_id 'stale'
config omci 'auth'
	option line 'line0'
	option auth_mode 'password'
	option registration_id 'none'
	option loid 'stored-but-inactive'
EOF
migrate
expect pon.line0.mode epon-10g-1g
expect pon.line0.onu_type 2
expect pon.auth.auth_mode password
expect pon.auth.registration_id none
expect pon.auth.loid stored-but-inactive
expect_missing pon.line0.registration_id

# Every supported release mode survives a restored legacy configuration. Both
# protocol credentials must remain available when switching to the other family.
for mode in xgpon xgspon epon-10g-1g epon-10g-10g; do
	reset
	cat >"$work/pon" <<EOF
config xpon 'line0'
	option mode '$mode'
	option serial_number 'HWTC12345678'
	option registration_id 'text:legacy-registration'
	option onu_capa '1'
	option private_extension 'keep-me'
config omci 'auth'
	option line 'line0'
	option loid 'OMCI-USER'
	option loid_password 'omci-secret'
config oam 'ethernet_auth'
	option line 'line0'
	option loid 'OAM-USER'
	option loid_password 'oam-secret'
	option loid_padding 'trailing'
EOF
	migrate
	expect pon.line0.mode "$mode"
	expect pon.line0.serial_number HWTC12345678
	expect pon.line0.onu_type 1
	expect pon.line0.private_extension keep-me
	expect pon.auth.auth_mode loid
	expect pon.auth.registration_id text:legacy-registration
	expect pon.auth.loid OMCI-USER
	expect pon.auth.loid_password omci-secret
	expect pon.ethernet_auth.loid OAM-USER
	expect pon.ethernet_auth.loid_password oam-secret
	expect pon.ethernet_auth.loid_padding trailing
	expect_missing pon.line0.registration_id
	uci -q show pon | sed '/^pon.line0.mode=/d' >"$work/after-mode"
	if [ "$mode" = xgpon ]; then
		cp "$work/after-mode" "$work/migrated-identity"
	else
		cmp "$work/migrated-identity" "$work/after-mode" || fail "Migration depends on the active mode: $mode"
	fi
	cp "$work/pon" "$work/once"
	migrate
	cmp "$work/pon" "$work/once" || fail "Second migration changed $mode"
done

# Multiple and anonymous sections retain their links; LOID takes precedence
# only when the historical config did not select an explicit auth mode.
reset
cat >"$work/pon" <<'EOF'
config xpon 'line0'
	option mode 'xgpon'
	option registration_id 'old-reg'
config omci
	option line 'line0'
	option registration_id 'new-reg'
	option loid 'old-loid'
config xpon 'line1'
	option mode 'xgspon'
	option registration_id 'line1-reg'
config omci 'second'
	option line 'line1'
EOF
migrate
expect pon.@omci[0].registration_id new-reg
expect pon.@omci[0].auth_mode loid
expect pon.second.registration_id line1-reg
expect pon.second.auth_mode password
expect pon.line0.mode xgpon
expect pon.line1.mode xgspon

# A saved config without its linked OMCI block must not lose the only copy.
reset
cat >"$work/pon" <<'EOF'
config xpon 'orphan'
	option registration_id 'retain-this'
EOF
migrate
expect pon.orphan.registration_id retain-this
[ ! -e "$work/backup" ] || fail 'Unchanged config should not create a backup'

# Pending user edits cannot be committed or reverted by migration.
reset
cat >"$work/pon" <<'EOF'
config xpon 'line0'
	option registration_id 'legacy'
config omci 'auth'
	option line 'line0'
EOF
cp "$work/pon" "$work/original"
uci set pon.line0.serial_number=ABCD12345678
pending=$(uci changes pon)
migrate
[ "$(uci changes pon)" = "$pending" ] || fail 'Pending user changes were modified'
cmp "$work/original" "$work/pon" || fail 'Pending changes were committed'
[ ! -e "$work/backup" ] || fail 'Deferred migration created a backup'

# A failed backup must leave the saved file and UCI delta unchanged.
uci revert pon
if pon_migrate_identity "$work/pon" "$work/missing/backup" 2>/dev/null; then
	fail 'Migration unexpectedly succeeded with an unwritable backup'
fi
cmp "$work/original" "$work/pon" || fail 'Failed migration changed the saved file'
[ -z "$(uci changes pon)" ] || fail 'Failed migration left staged changes'

if FAIL_UCI_SET=1 migrate; then fail 'Failed UCI set was not reported'; fi
cmp "$work/original" "$work/pon" || fail 'Failed set changed the saved file'
[ -z "$(uci changes pon)" ] || fail 'Failed set left staged changes'
if FAIL_UCI_COMMIT=1 migrate; then fail 'Failed UCI commit was not reported'; fi
cmp "$work/original" "$work/pon" || fail 'Failed commit changed the saved file'
[ -z "$(uci changes pon)" ] || fail 'Failed commit left staged changes'
cmp "$work/original" "$work/backup" || fail 'Failed commit lost the original backup'

echo 'PON identity migration: four release modes, legacy auth, precedence, named/anonymous lines, backup, idempotence and failure recovery passed'
