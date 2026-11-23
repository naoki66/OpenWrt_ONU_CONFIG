#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Check the invariants shared by the PON views.

Run before committing:

    python3 tools/check-duplicates.py

The views deliberately stay self-contained: there is no shared runtime module
and therefore no `require` dependency between pages. That choice means a few
short helpers are duplicated on purpose. This script is what keeps those
duplicates honest - it fails instead of letting one copy drift.

Checks:
  1. every ensureStylesheet() is byte-identical
  2. every toggleModeSections() is byte-identical
  3. every STYLESHEET_REV uses the same cache key (bump all of them together
     whenever onu.css changes)
  4. the component namespace is onu-* only (no pon-* class selectors or
     data-pon-* attributes left in the views)
  5. every onu-* token referenced by a view resolves to a real CSS class or
     a documented non-class identifier

Exit code is 0 on success, 1 on any violation.
"""

import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VIEW = os.path.join(ROOT, "htdocs", "luci-static", "resources", "view", "onu")
CSS = os.path.join(VIEW, "onu.css")

JS_FILES = sorted(
    os.path.join(VIEW, f) for f in os.listdir(VIEW) if f.endswith(".js")
)
SOURCES = {os.path.basename(p): io.open(p, encoding="utf-8").read()
           for p in JS_FILES}
CSS_SOURCE = io.open(CSS, encoding="utf-8").read()

failures = []
notes = []


def fail(message):
    failures.append(message)


def function_body(src, name):
    """Return the full text of `function name(...) { ... }`, or None."""
    m = re.search(r"function\s+" + re.escape(name) + r"\s*\([^)]*\)\s*\{", src)
    if not m:
        return None
    start = m.end() - 1
    depth = 0
    for i in range(start, len(src)):
        if src[i] == "{":
            depth += 1
        elif src[i] == "}":
            depth -= 1
            if depth == 0:
                return src[m.start():i + 1]
    return None


def check_identical(name, minimum):
    bodies = {}
    for fname, src in SOURCES.items():
        body = function_body(src, name)
        if body is not None:
            bodies[fname] = body
    if len(bodies) < minimum:
        fail("%s found in %d views, expected at least %d" %
             (name, len(bodies), minimum))
        return
    groups = {}
    for fname, body in bodies.items():
        groups.setdefault(body, []).append(fname)
    if len(groups) != 1:
        fail("%s has %d different implementations: %s" %
             (name, len(groups),
              " | ".join("/".join(v) for v in groups.values())))
        return
    notes.append("%s: %d identical copies (%d chars)" %
                 (name, len(bodies), len(next(iter(groups)))))


def check_rev():
    revs = {}
    for fname, src in SOURCES.items():
        m = re.search(r"var\s+STYLESHEET_REV\s*=\s*'([^']+)'", src)
        if m:
            revs[fname] = m.group(1)
    if len(revs) < 6:
        fail("STYLESHEET_REV declared in only %d views, expected 6" % len(revs))
        return
    if len(set(revs.values())) != 1:
        fail("STYLESHEET_REV differs: %s" %
             ", ".join("%s=%s" % kv for kv in sorted(revs.items())))
        return
    notes.append("STYLESHEET_REV: %d views -> %s" %
                 (len(revs), next(iter(revs.values()))))


def check_namespace():
    # Strip comments so prose about the old palette does not count as a class.
    clean = re.sub(r"/\*.*?\*/", "", CSS_SOURCE, flags=re.S)
    old = sorted(set(re.findall(r"\.(pon-[A-Za-z0-9_-]+)", clean)))
    new = set(re.findall(r"\.(onu-[A-Za-z0-9_-]+)", clean))
    if old:
        fail("onu.css still defines pon-* classes: %s" % ", ".join(old))
    elif len(new) < 50:
        # A sanity floor, not an exact count: dead rules may be removed.
        fail("onu.css defines only %d onu-* classes (expected >= 50)" % len(new))
    else:
        notes.append("component prefix: %d onu-* classes, 0 pon-* classes" %
                     len(new))

    stale = []
    for fname, src in SOURCES.items():
        if re.search(r"data-pon-", src):
            stale.append(fname)
    if stale:
        fail("data-pon-* attributes still referenced in: %s" %
             ", ".join(stale))
    else:
        notes.append("data attributes: 0 data-pon-* references")


def check_class_refs():
    """Every onu-* token used by a view must either be a real CSS class or a
    known non-class identifier. Catches a renamed class that was only changed
    on one side of the JS/CSS boundary."""
    clean = re.sub(r"/\*.*?\*/", "", CSS_SOURCE, flags=re.S)
    defined = set(re.findall(r"\.(onu-[A-Za-z0-9_-]+)", clean))
    # UCI packages, helper paths, LuCI-generated cbi ids, comment fragments,
    # animation/custom-property names, and the tails of data-onu-* attributes.
    allowed = set("""
        onu-internet onu-iptv onu-voice onu-vlan-scan onu-voice-
        onu-iptv-config-igmp_snooping onu-voice-config-protocol
        onu-voice-network-mode onu-details onu-focus onu-stylesheet
        onu-tile-accent onu-scan-sheen onu-scan-sheen-rtl onu-icon
    """.split())
    used = set()
    for src in SOURCES.values():
        used |= set(re.findall(r"onu-[A-Za-z0-9_-]+", src))
    unknown = sorted(t for t in used
                     if t not in defined and t not in allowed
                     and not t.startswith("data-onu-"))
    if unknown:
        fail("JS references onu-* tokens with no CSS class: %s" %
             ", ".join(unknown))
    else:
        notes.append("class references: %d CSS classes, 0 unresolved tokens" %
                     len(defined))


check_identical("ensureStylesheet", 6)
check_identical("toggleModeSections", 2)
check_rev()
check_namespace()
check_class_refs()

for line in notes:
    print("OK   " + line)
if failures:
    for line in failures:
        print("FAIL " + line)
    sys.exit(1)
print("\nall view invariants hold")
