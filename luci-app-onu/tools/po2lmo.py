#!/usr/bin/env python3
"""
po2lmo.py - compile a LuCI .po catalogue into the .lmo binary LuCI reads.

This is a faithful port of luci-base's src/po2lmo.c, written because the build
host here has no po2lmo and the .lmo is a build artefact that cannot be edited
in place: a stale .lmo is exactly why newly added strings keep showing up in
English on the device.

On-disk format (see luci-base/src/lib/lmo.c, lmo_open):

    [ translations, each NUL-terminated and zero-padded to 4 bytes ]
    [ index: key_id, val_id, offset, length - 4 x uint32, big endian,
      sorted by key_id ascending ]
    [ uint32 big endian: byte offset of the index ]

A key is hashed with sfh_hash() (Paul Hsieh's SuperFastHash) over the msgid,
with a context prefix and/or plural suffix; the reader binary-searches that hash. An
entry whose translation hashes to the same value as its key is dropped by the
C tool, which is why proper nouns such as "PPPoE" never appear in the .lmo.

Usage:
    po2lmo.py <input.po> <output.lmo>
"""

import struct
import sys


def sfh_get16(data, pos):
    return data[pos] | (data[pos + 1] << 8)


def sfh_hash(data, init):
    """uint32_t sfh_hash(const char *data, size_t len, uint32_t init)"""
    length = len(data)
    if length <= 0:
        return 0

    mask = 0xFFFFFFFF
    h = init & mask
    rem = length & 3
    length >>= 2
    pos = 0

    for _ in range(length):
        h = (h + sfh_get16(data, pos)) & mask
        tmp = ((sfh_get16(data, pos + 2) << 11) ^ h) & mask
        h = ((h << 16) ^ tmp) & mask
        pos += 4
        h = (h + (h >> 11)) & mask

    if rem == 3:
        h = (h + sfh_get16(data, pos)) & mask
        h ^= (h << 16) & mask
        signed = data[pos + 2] - 256 if data[pos + 2] > 127 else data[pos + 2]
        h ^= (signed << 18) & mask
        h = (h + (h >> 11)) & mask
    elif rem == 2:
        h = (h + sfh_get16(data, pos)) & mask
        h ^= (h << 11) & mask
        h = (h + (h >> 17)) & mask
    elif rem == 1:
        signed = data[pos] - 256 if data[pos] > 127 else data[pos]
        h = (h + signed) & mask
        h ^= (h << 10) & mask
        h = (h + (h >> 1)) & mask

    h ^= (h << 3) & mask
    h = (h + (h >> 5)) & mask
    h ^= (h << 4) & mask
    h = (h + (h >> 17)) & mask
    h ^= (h << 25) & mask
    h = (h + (h >> 6)) & mask
    return h & mask


def unescape(line):
    """Mimic extract_string(): only \\" and \\\\ are rewritten, other escape
    sequences are kept verbatim - the header parser relies on that."""
    start = line.find('"')
    if start < 0:
        return None
    out = []
    pending = False
    for ch in line[start + 1:]:
        if pending:
            out.append(ch)      # both '"' and '\\' end up as the char itself
            pending = False
        elif ch == '\\':
            out.append(ch)
            pending = True
        elif ch == '"':
            break
        else:
            out.append(ch)
    return ''.join(out)


def parse_po(path):
    """Return (header_str, [ (msgid_bytes, msgstr_bytes) ]) in file order."""
    with open(path, encoding='utf-8') as handle:
        lines = handle.read().splitlines()

    entries = []
    header = None
    cur = {'ctxt': None, 'id': None, 'id_plural': None, 'vals': {}}
    field = None

    def flush():
        nonlocal header
        mid = cur['id']
        val0 = cur['vals'].get(0, '')
        if cur['id_plural'] is not None:
            raise SystemExit('plural forms are not supported by this tool')
        if not mid and val0:
            header = val0
        elif mid and val0:
            key = cur['ctxt'] + '\x01' + mid if cur['ctxt'] is not None else mid
            entries.append((key.encode('utf-8'), val0.encode('utf-8')))

    for line in lines:
        if line.startswith('#'):
            continue
        if line.startswith('msgctxt "'):
            flush()
            cur = {'ctxt': unescape(line) or '', 'id': None, 'id_plural': None, 'vals': {}}
            field = 'ctxt'
        elif line.startswith('msgid "'):
            if cur['id'] is not None:
                flush()
                cur = {'ctxt': None, 'id': None, 'id_plural': None, 'vals': {}}
            field = 'id'
            cur['id'] = unescape(line) or ''
        elif line.startswith('msgstr "'):
            field = 'val'
            cur['vals'][0] = unescape(line) or ''
        elif line.startswith('msgid_plural "'):
            raise SystemExit('plural forms are not supported by this tool')
        elif line.startswith('"'):
            part = unescape(line) or ''
            if field == 'id':
                cur['id'] += part
            elif field == 'ctxt':
                cur['ctxt'] += part
            elif field == 'val':
                cur['vals'][0] = cur['vals'].get(0, '') + part
        else:
            field = None
    flush()
    return header, entries


def plural_field(header):
    """The tool stores the Plural-Forms value alone, key_id = 0."""
    for raw in header.split('\\n'):
        if raw.lower().startswith('plural-forms: '):
            return raw[len('plural-forms: '):]
    return None


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__.strip().splitlines()[-1].strip())

    header, entries = parse_po(sys.argv[1])

    blob = bytearray()
    index = []

    def add(value, key_id, val_id):
        offset = len(blob)
        blob.extend(value)
        blob.append(0)
        while len(blob) % 4:
            blob.append(0)
        index.append((key_id, val_id, offset, len(value)))

    if header:
        plural = plural_field(header)
        if plural is not None:
            add(plural.encode('utf-8'), 0, 0)

    for msgid, msgstr in entries:
        key_id = sfh_hash(msgid, len(msgid))
        val_id = sfh_hash(msgstr, len(msgstr))
        if key_id == val_id:
            continue        # the C tool skips these too
        add(msgstr, key_id, 1)

    if not blob:
        raise SystemExit('nothing to write')

    idx_offset = len(blob)
    for key_id, val_id, offset, length in sorted(index, key=lambda e: e[0]):
        blob.extend(struct.pack('>IIII', key_id, val_id, offset, length))
    blob.extend(struct.pack('>I', idx_offset))

    with open(sys.argv[2], 'wb') as handle:
        handle.write(blob)

    print('%s: %d entries, %d bytes' % (sys.argv[2], len(index), len(blob)))


if __name__ == '__main__':
    main()
