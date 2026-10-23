#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Rebuild resources/onu-oui/vendors.json from the IEEE registries.

    python3 tools/build-oui.py oui.csv oui28/mam.csv oui36/oui36.csv

Inputs are the three IEEE assignment exports (MA-L 24-bit, MA-M 28-bit, MA-S
36-bit); download them from

    https://standards-oui.ieee.org/oui/oui.csv
    https://standards-oui.ieee.org/oui28/mam.csv
    https://standards-oui.ieee.org/oui36/oui36.csv

Output keeps the schema the bundled oui.js expects: {"vendors": [[slug, name]],
"prefixes": {"<hex>": <index>}}. "slug" is the icon file name in this directory,
or "computer" for a vendor we have no artwork for - the tooltip still names the
company, which is the point of carrying the registry at all.

Prefix lengths matter: the loader probes 9, 7 then 6 hex digits, so an MA-S
assignment (9) wins over the MA-L block (6) it lives in.

Only vendors we can name are kept: a brand with artwork, or an organization with
at least MIN_PREFIXES assignments in the registry. Everything else would render
exactly like a MAC that is not in the table at all ("generic device, unknown
vendor"), so carrying ~35k anonymous prefixes would only cost transfer time. The
threshold covers the ODMs behind most laptops and phones while keeping the file
around a third of the full export.
"""

import csv
import json
import re
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / 'htdocs/luci-static/resources/onu-oui/vendors.json'

# An organization is named when it owns at least this many assignments.
MIN_PREFIXES = 10

# The MA-M / MA-S parent blocks are registered to the IEEE itself; they are the
# containers the specific assignments live in, not a vendor.
ANONYMOUS = re.compile(r'^ieee( registration authority)?$|^ieee registration authority', re.I)

# slug -> (display name, patterns matched against the IEEE organization name).
# Only slugs that exist as <slug>.svg in this directory may appear here.
BRANDS = {
	'apple':       ('Apple',       r'apple'),
	'asus':        ('ASUS',        r'asus|asustek'),
	'acer':        ('Acer',        r'\bacer\b|acer inc'),
	'msi':         ('MSI',         r'micro-star|\bmsi\b'),
	'dell':        ('Dell',        r'\bdell\b'),
	'hp':          ('HP',          r'hewlett|hp inc|\bhp\b'),
	'lenovo':      ('Lenovo',      r'lenovo'),
	'samsung':     ('Samsung',     r'samsung'),
	'huawei':      ('Huawei',      r'huawei|hi silicon|hisilicon'),
	'honor':       ('HONOR',       r'honor device|^honor'),
	'xiaomi':      ('Xiaomi',      r'xiaomi'),
	'oppo':        ('OPPO',        r'\boppo\b'),
	'vivo':        ('vivo',        r'\bvivo\b'),
	'oneplus':     ('OnePlus',     r'oneplus'),
	'motorola':    ('Motorola',    r'motorola'),
	'nokia':       ('Nokia',       r'nokia|hmd global'),
	'sony':        ('Sony',        r'sony'),
	'lg':          ('LG',          r'^lg |lg electronics|lg innotek|lg uplus'),
	'google':      ('Google',      r'google'),
	'microsoft':   ('Microsoft',   r'microsoft'),
	'intel':       ('Intel',       r'intel'),
	'nvidia':      ('NVIDIA',      r'nvidia'),
	'broadcom':    ('Broadcom',    r'broadcom|avago'),
	'mediatek':    ('MediaTek',    r'mediatek'),
	'amd':         ('AMD',         r'advanced micro devices|^amd'),
	'qualcomm':    ('Qualcomm',    r'qualcomm|atheros'),
	'cisco':       ('Cisco',       r'cisco'),
	'junipernetworks': ('Juniper', r'juniper'),
	'fortinet':    ('Fortinet',    r'fortinet'),
	'fujitsu':     ('Fujitsu',     r'fujitsu'),
	'toshiba':     ('Toshiba',     r'toshiba'),
	'panasonic':   ('Panasonic',   r'panasonic'),
	'sharp':       ('Sharp',       r'sharp corporation|^sharp'),
	'raspberrypi': ('Raspberry Pi',r'raspberry pi'),
	'framework':   ('Framework',   r'framework computer'),
	'amazon':      ('Amazon',      r'amazon'),
	'tplink':      ('TP-Link',     r'tp-link|tp link'),
	'ubiquiti':    ('Ubiquiti',    r'ubiquiti'),
	'netgear':     ('NETGEAR',     r'netgear'),
	'linksys':     ('Linksys',     r'linksys|belkin'),
	'synology':    ('Synology',    r'synology'),
	'qnap':        ('QNAP',        r'qnap'),
	'seagate':     ('Seagate',     r'seagate'),
	'espressif':   ('Espressif',   r'espressif'),
	'midea':       ('Midea',       r'midea'),
	'tcl':         ('TCL',         r'^tcl|tcl king|tcl technology'),
	'gigabyte':    ('Gigabyte',    r'gigabyte|giga-byte'),
	'vmware':      ('VMware',      r'vmware'),
	'haier':       ('Haier',       r'haier'),
	'meizu':       ('Meizu',       r'meizu'),
	'epson':       ('Epson',       r'seiko epson|epson'),
	'roku':        ('Roku',        r'roku'),
	'sonos':       ('Sonos',       r'sonos'),
	'garmin':      ('Garmin',      r'garmin'),
	'playstation': ('PlayStation', r'sony interactive|sony computer entertainment'),
	'steam':       ('Steam',       r'valve'),
	'shelly':      ('Shelly',      r'shelly|allterco'),
	'arm':         ('Arm',         r'^arm ltd|arm limited'),
}

SUFFIXES = re.compile(
	r'[,\.]?\s*(co\.?,?\s*ltd\.?|company limited|corporation|corp\.?|inc\.?|incorporated|'
	r'gmbh|s\.?a\.?|s\.?p\.?a\.?|b\.?v\.?|pte\.?\s*ltd\.?|limited|ltd\.?|llc|plc|ag|oy|ab|'
	r'k\.?k\.?|s\.?r\.?l\.?|international|holdings?)\s*$', re.I)

ACRONYMS = { 'zte': 'ZTE', 'h3c': 'H3C', 'tcl': 'TCL', 'lg': 'LG', 'hp': 'HP', 'ibm': 'IBM',
	'nec': 'NEC', 'amd': 'AMD', 'sgi': 'SGI', 'oki': 'OKI', 'kem': 'KEM' }


def clean(name: str) -> str:
	name = ' '.join(name.split())
	for _ in range(3):
		stripped = SUFFIXES.sub('', name).strip(' ,.')
		if stripped == name or not stripped:
			break
		name = stripped

	words = []
	for word in name.split(' '):
		low = word.lower()
		if low in ACRONYMS:
			words.append(ACRONYMS[low])
		elif word.isupper() and 2 <= len(word) <= 5:
			words.append(word)            # keep ZTE, H3C, TPLINK style acronyms
		else:
			words.append(word.capitalize())

	text = ' '.join(words).strip(' ,.')
	return (text or 'Unknown vendor')[:44]


def counts(paths):
	"""Assignments per organization, across all three registries."""
	total = {}

	for path in paths:
		with open(path, encoding='utf-8', newline='') as handle:
			for row in csv.DictReader(handle):
				org = (row.get('Organization Name') or '').strip()
				total[org] = total.get(org, 0) + 1

	return total


def main(paths):
	compiled = { slug: (name, re.compile(pat, re.I)) for slug, (name, pat) in BRANDS.items() }
	totals = counts(paths)
	vendors, index = [], {}
	prefixes = {}

	for path in paths:
		with open(path, encoding='utf-8', newline='') as handle:
			for row in csv.DictReader(handle):
				assignment = (row.get('Assignment') or '').strip().upper()
				org = (row.get('Organization Name') or '').strip()

				if not assignment or not org or not re.fullmatch(r'[0-9A-F]{6,9}', assignment):
					continue

				slug, display = 'computer', None

				for candidate, (brand, pattern) in compiled.items():
					# Only claim a brand when the artwork is actually shipped: a slug
					# without <slug>.svg would fail to load and the fallback would
					# replace the vendor name with "Unknown vendor" in the tooltip.
					if pattern.search(org) and (OUT.parent / (candidate + '.svg')).exists():
						slug, display = candidate, brand
						break

				if display is None:
					# No artwork: name it only if the organization is big enough to
					# be worth a row (and is not the IEEE container block).
					if len(org) == 0 or ANONYMOUS.search(org) or totals.get(org, 0) < MIN_PREFIXES:
						continue

					display = clean(org)

				key = (slug, display)

				if key not in index:
					index[key] = len(vendors)
					vendors.append([ slug, display ])

				prefixes[assignment] = index[key]

	OUT.parent.mkdir(parents=True, exist_ok=True)
	payload = { 'vendors': vendors, 'prefixes': dict(sorted(prefixes.items())) }
	text = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
	OUT.write_text(text, encoding='utf-8')

	print(f'{len(prefixes)} prefixes, {len(vendors)} vendors, {len(text)} bytes -> {OUT}')


if __name__ == '__main__':
	if len(sys.argv) < 2:
		sys.exit(__doc__)

	main(sys.argv[1:])
