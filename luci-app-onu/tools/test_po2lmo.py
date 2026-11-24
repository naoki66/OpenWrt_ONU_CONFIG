#!/usr/bin/env python3
"""Regression coverage for contextual LuCI translations in the deployed LMO."""
import pathlib
import struct
import subprocess
import sys
import tempfile
import unittest

from po2lmo import parse_po, sfh_hash


class ContextTranslations(unittest.TestCase):
    def test_context_keys_stay_distinct_in_the_binary_catalogue(self):
        with tempfile.TemporaryDirectory() as directory:
            po = pathlib.Path(directory) / 'context.po'
            lmo = pathlib.Path(directory) / 'context.lmo'
            po.write_text('''msgid "Enabled"
msgstr "plain"

msgctxt "PON "
"status boolean"
msgid "Enabled"
msgstr "state"

msgctxt "PON service"
msgid "Enabled"
msgstr "service"

msgid "Disabled"
msgstr "off"
''', encoding='utf-8', newline='\n')
            _, entries = parse_po(po)
            self.assertEqual(dict(entries), {
                b'Enabled': b'plain',
                b'PON status boolean\x01Enabled': b'state',
                b'PON service\x01Enabled': b'service',
                b'Disabled': b'off',
            })
            subprocess.run([sys.executable, str(pathlib.Path(__file__).with_name('po2lmo.py')),
                            str(po), str(lmo)], check=True, capture_output=True)
            binary = lmo.read_bytes()
            index_offset, = struct.unpack('>I', binary[-4:])
            values = {}
            for key, _, offset, length in struct.iter_unpack('>IIII', binary[index_offset:-4]):
                values[key] = binary[offset:offset + length]
            for key, translation in entries:
                self.assertEqual(values[sfh_hash(key, len(key))], translation)


if __name__ == '__main__':
    unittest.main()
