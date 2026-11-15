#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0

import json
import os
from pathlib import Path
import subprocess
import unittest


HELPER = Path(__file__).resolve().parents[1] / "root/usr/libexec/onu-vlan-scan"
MOCKS = r"""
ubus() { printf '%s' "$WAN_STATUS"; }
jsonfilter() {
	case "$2" in
		'@.proto') printf '%s' "$WAN_PROTO" ;;
		'@.up') printf '%s' "$WAN_UP" ;;
		'@.pending') printf '%s' "$WAN_PENDING" ;;
		'@.errors[*].code') printf '%s' "$WAN_ERROR" ;;
	esac
}
uci() {
	case "$3" in
		onu-internet.config.enabled) printf '1' ;;
		onu-internet.config.mode) printf '%s' "$ONU_MODE" ;;
	esac
}
ip() { :; }
logread() {
	printf '%s\n' "$DIAL_LOG"
	return "$LOGREAD_EXIT"
}
"""


class DiagnosisTest(unittest.TestCase):
    def dial(self, *lines, proto="pppoe", up=False, pending=False,
             error="", mode="", logread_exit=0, wan_status="{}"):
        log = "\n".join(
            f"Sun Nov 15 00:00:{i:02} 2026 daemon.notice {line}"
            for i, line in enumerate(lines)
        )
        helper = HELPER.read_text(encoding="utf-8").replace(". /lib/functions.sh\n", "", 1)
        result = subprocess.run(
            ["sh", "-s", "--", "context"], input=MOCKS + helper,
            env=dict(os.environ, WAN_STATUS=wan_status, WAN_PROTO=proto,
                     WAN_UP=str(up).lower(), WAN_PENDING=str(pending).lower(),
                     WAN_ERROR=error, ONU_MODE=mode, DIAL_LOG=log,
                     LOGREAD_EXIT=str(logread_exit)),
            text=True, capture_output=True, check=True,
        )
        self.assertNotIn("subscriber-account", result.stdout)
        return json.loads(result.stdout)["dial"]

    def test_specific_password_failure_survives_teardown_and_other_clients(self):
        dial = self.dial(
            "netifd: Interface 'wan' is setting up now",
            "netifd: wan (10): Plugin pppoe.so loaded.",
            "pppd[10]: CHAP authentication failed: Passwd_Err subscriber-account",
            "pppd[10]: CHAP authentication failed",
            "pppd[10]: Connection terminated.",
            "pppd[15]: Timeout waiting for PADO packets",
            "netifd: voice (15): Timeout waiting for PADO packets",
        )
        self.assertEqual(dial, dict(state="down", reason="password-rejected",
                                    observedAt="Nov 15 2026 00:00:02", source="pppd"))

    def test_separate_discovery_and_authentication_failures(self):
        cases = {
            "Timeout waiting for PADO packets": "pado-timeout",
            "Timeout waiting for PADS packets": "pads-timeout",
            "PADS: System-Error: busy": "pads-rejected",
            "PAP authentication failed": "auth-rejected",
            "No response to PAP authenticate-requests": "auth-timeout",
            "CHAP authentication timed out": "auth-timeout",
            "PAP authentication failed due to protocol-reject": "auth-protocol",
            "LCP: timeout sending Config-Requests": "lcp-timeout",
            "Child process /lib/netifd/ppp-up (pid 35) terminated with signal 11": "hook-failed",
        }
        for message, reason in cases.items():
            with self.subTest(message=message):
                dial = self.dial("netifd: wan (10): Plugin pppoe.so loaded.",
                                 f"pppd[10]: {message}", "pppd[10]: Connection terminated.")
                self.assertEqual(dial["reason"], reason)

    def test_discovery_error_from_syslog_before_netifd_output(self):
        dial = self.dial("pppd[10]: PADS: Service-Name-Error: unavailable",
                         "netifd: wan (10): Timeout waiting for PADS packets")
        self.assertEqual(dial["reason"], "pads-rejected")

    def test_retry_uses_latest_failure_and_ignores_old_pid(self):
        dial = self.dial(
            "netifd: wan (10): Timeout waiting for PADO packets",
            "netifd: Interface 'wan' is setting up now",
            "netifd: wan (20): CHAP authentication failed",
            "netifd: wan (10): Timeout waiting for PADO packets",
            pending=True,
        )
        self.assertEqual((dial["state"], dial["reason"]), ("connecting", "auth-rejected"))
        dial = self.dial("netifd: wan (10): Timeout waiting for PADO packets",
                         "netifd: Interface 'wan' is setting up now", pending=True)
        self.assertEqual((dial["state"], dial["reason"]), ("connecting", "pado-timeout"))

    def test_recovery_discards_old_failure(self):
        lines = ("netifd: wan (10): Timeout waiting for PADO packets",
                 "netifd: Interface 'wan' is now up")
        self.assertEqual(self.dial(*lines, up=True)["state"], "online")
        self.assertEqual(self.dial(*lines)["reason"], "")

    def test_unknown_source_fallback_and_bridge(self):
        unrelated = "pppd[99]: PAP authentication failed"
        self.assertEqual(self.dial(unrelated)["reason"], "")
        self.assertEqual(self.dial(unrelated, error="AUTH_TOPEER_FAILED")["source"], "netifd")
        self.assertEqual(self.dial(error="AUTH_TOPEER_FAILED")["reason"], "auth-failed")
        self.assertEqual(self.dial("netifd: wan (10): Plugin pppoe.so loaded.",
                                   "pppd[10]: Connection terminated.",
                                   error="AUTH_TOPEER_FAILED")["reason"], "auth-failed")
        self.assertEqual(self.dial(logread_exit=1)["source"], "unavailable")
        self.assertEqual(self.dial(proto="dhcp")["state"], "not-pppoe")
        self.assertEqual(self.dial(proto="", mode="bridge", wan_status="")["state"], "bridge")
        self.assertEqual(self.dial(proto="", wan_status="")["state"], "unavailable")


if __name__ == "__main__":
    unittest.main()
