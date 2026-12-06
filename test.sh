#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")" && pwd)
app="$root/luci-app-onu"

run() {
	printf '\n== %s ==\n' "$*"
	"$@"
}

cd "$root"
run bash -c 'find airoha-ponctl/files airoha-pon-daemons/files luci-app-onu/root -type f \( -name "*.sh" -o -path "*/usr/libexec/*" -o -path "*/etc/init.d/*" \) -print0 | xargs -0 -n1 sh -n'
run bash "$app/tools/test-voice-validation.sh"
run node --test "$app/tools/test-voice.cjs" "$app/tools/test-mode-reboot.cjs" "$app/tools/test-identity.cjs"
run node "$app/tests/iptv-i18n.js"
run python3 -m unittest discover -s "$app/tools" -p 'test_*.py' -v
run python3 "$app/tests/pppoe-diagnosis.py"
run bash "$app/tests/bridge-nf-sysctl.sh"
run python3 "$app/tools/check-duplicates.py"
run bash -c "cd '$app' && python3 tools/po-audit.py"

if command -v cargo >/dev/null 2>&1; then
	run cargo test --manifest-path "$root/airoha-pon-daemons/src/Cargo.toml"
	run cargo test --manifest-path "$root/airoha-ponctl/src/Cargo.toml"
else
	echo 'SKIP Rust tests: cargo is unavailable'
fi

if command -v uci >/dev/null 2>&1; then
	run bash "$root/airoha-ponctl/tests/identity-migration.sh"
	run bash "$app/tests/lan-ownership.sh"
	run bash "$app/tests/iptv-bridge-learning.sh"
else
	echo 'SKIP OpenWrt UCI integration tests: uci is unavailable'
fi

if command -v uci >/dev/null 2>&1 && command -v nft >/dev/null 2>&1 && command -v unshare >/dev/null 2>&1; then
	set +e
	bash "$app/tests/iptv-trunk.sh"
	status=$?
	set -e
	if [ "$status" -eq 77 ]; then
		echo 'SKIP isolated IPTV trunk test: required kernel support is unavailable'
	elif [ "$status" -ne 0 ]; then
		exit "$status"
	fi
else
	echo 'SKIP isolated IPTV trunk test: uci, nft, or unshare is unavailable'
fi

echo 'All available tests passed'
