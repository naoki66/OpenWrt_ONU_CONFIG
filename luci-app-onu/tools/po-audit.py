#!/usr/bin/env python3
"""Audit LuCI view translations against po/zh_Hans/onu.po.

Collects every _('...') / _('...', 'context') call from the view sources,
unescapes it the way a JS engine would, and compares it with the catalogue.
Also reports catalogue entries that no source mentions any more, so a removed
feature does not leave its strings behind.
"""
import io
import os
import re
import sys
import datetime

VIEWS = 'htdocs/luci-static/resources/view/onu'
PO = 'po/zh_Hans/onu.po'
MENU = 'root/usr/share/luci/menu.d/luci-app-onu.json'


def unescape(s):
    out = []
    i = 0
    while i < len(s):
        if s[i] == '\\' and i + 1 < len(s):
            n = s[i + 1]
            out.append({'n': '\n', 't': '\t', 'r': '\r', '"': '"', "'": "'", '\\': '\\'}.get(n, n))
            i += 2
        else:
            out.append(s[i])
            i += 1
    return ''.join(out)


def parse_po(path):
    entries = {}
    text = io.open(path, encoding='utf-8').read()
    for block in re.split(r'\n\s*\n', text):
        ctx = re.search(r'^msgctxt\s+"((?:[^"\\]|\\.)*)"', block, re.M)
        mid = re.search(r'^msgid\s+"((?:[^"\\]|\\.)*)"', block, re.M)
        if not mid:
            continue
        ms = re.search(r'^msgstr\s+"((?:[^"\\]|\\.)*)"', block, re.M)
        key = (unescape(ctx.group(1)) if ctx else None, unescape(mid.group(1)))
        entries[key] = unescape(ms.group(1)) if ms else ''
    return entries


def calls(src):
    """Yield (text, context) for every _(...) call, quote-aware."""
    for m in re.finditer(r"(?<![\w.$])_\(", src):
        # a mention inside a comment is not a call (status.js explains the rule)
        prefix = src[src.rfind('\n', 0, m.start()) + 1:m.start()]
        if '//' in prefix or prefix.lstrip().startswith('*'):
            continue
        i = m.end()
        depth = 1
        args = []
        buf = []
        while i < len(src) and depth:
            c = src[i]
            if c in '\'"':
                q = c
                j = i + 1
                while j < len(src):
                    if src[j] == '\\':
                        j += 2
                        continue
                    if src[j] == q:
                        break
                    j += 1
                buf.append(src[i:j + 1])
                i = j + 1
                continue
            if c in '([{':
                depth_inner = c
                # account for nested brackets so a comma inside them is not a split
                close = {'(': ')', '[': ']', '{': '}'}[c]
                j = i + 1
                lvl = 1
                while j < len(src) and lvl:
                    if src[j] in '\'"':
                        q = src[j]
                        k = j + 1
                        while k < len(src):
                            if src[k] == '\\':
                                k += 2
                                continue
                            if src[k] == q:
                                break
                            k += 1
                        j = k + 1
                        continue
                    if src[j] == c:
                        lvl += 1
                    elif src[j] == close:
                        lvl -= 1
                    j += 1
                buf.append(src[i:j])
                i = j
                continue
            if c == ',' and depth == 1:
                args.append(''.join(buf))
                buf = []
                i += 1
                continue
            if c == ')':
                depth -= 1
                if depth == 0:
                    args.append(''.join(buf))
                    break
                buf.append(c)
                i += 1
                continue
            buf.append(c)
            i += 1
        if not args:
            continue
        literals = re.findall(r"'((?:[^'\\]|\\.)*)'|\"((?:[^\"\\]|\\.)*)\"", args[0])
        # Dynamic translation keys such as _(mode[1]) are not empty literals.
        if not literals:
            continue
        text = ''.join(a or b for a, b in literals)
        ctx = None
        if len(args) > 1:
            cm = re.search(r"'((?:[^'\\]|\\.)*)'|\"((?:[^\"\\]|\\.)*)\"", args[1])
            if cm:
                ctx = unescape(cm.group(1) or cm.group(2))
        yield unescape(text), ctx


def block_key(block):
    ctx = re.search(r'^msgctxt\s+"((?:[^"\\]|\\.)*)"', block, re.M)
    mid = re.search(r'^msgid\s+"((?:[^"\\]|\\.)*)"', block, re.M)
    if not mid:
        return None
    return (unescape(ctx.group(1)) if ctx else None, unescape(mid.group(1)))


def prune(orphans, stamp):
    """Drop the blocks nothing references, keeping every other line verbatim."""
    text = io.open(PO, encoding='utf-8').read()
    kept, removed = [], 0

    for block in re.split(r'\n\s*\n', text):
        if not block.strip():
            continue
        key = block_key(block)
        if key is not None and key[1] and key in orphans:
            removed += 1
            continue
        kept.append(block.rstrip('\n'))

    # nothing to do: leave the file (and its revision date) untouched
    if not removed:
        return 0

    kept = [
        # a function replacement keeps re.sub from reading the \n as an escape
        re.sub(r'^"PO-Revision-Date:.*$', lambda m: '"PO-Revision-Date: %s\\n"' % stamp, block, flags=re.M)
            if block_key(block) == (None, '') else block
        for block in kept
    ]

    io.open(PO, 'w', encoding='utf-8', newline='\n').write('\n\n'.join(kept) + '\n')
    return removed


def main():
    entries = parse_po(PO)
    sources = {}

    for name in sorted(os.listdir(VIEWS)):
        if not name.endswith('.js'):
            continue
        src = io.open(os.path.join(VIEWS, name), encoding='utf-8').read()
        sources.setdefault(name, []).extend(calls(src))

    # menu titles go through the same catalogue
    if os.path.exists(MENU):
        j = io.open(MENU, encoding='utf-8').read()
        sources.setdefault('menu.d', []).extend(
            (unescape(t), None) for t in re.findall(r'"title":\s*"([^"]+)"', j))

    total = 0
    missing = []
    empty = []
    for name, items in sources.items():
        total += len(items)
        miss = [s for s in items if (s[1], s[0]) not in entries]
        emp = [s for s in items if (s[1], s[0]) in entries and not entries[(s[1], s[0])]]
        print('%-16s 文案 %3d  缺词条 %3d  空译文 %3d' % (name, len(items), len(miss), len(emp)))
        missing += [(name, s) for s in miss]
        empty += [(name, s) for s in emp]

    print('\n合计文案 %d | 缺词条 %d | 空译文 %d' % (total, len(missing), len(empty)))
    for name, s in missing:
        print('  MISSING [%s] ctx=%r: %s' % (name, s[1], s[0][:110]))
    for name, s in empty:
        print('  EMPTY   [%s]: %s' % (name, s[0][:110]))

    # catalogue entries nothing references any more
    used = set()
    for items in sources.values():
        used.update((s[1], s[0]) for s in items)
    orphans = set(k for k in entries if k[1] and k not in used)
    print('\n未被引用的词条 %d' % len(orphans))

    if '--prune' in sys.argv:
        stamp = datetime.datetime.now().strftime('%Y-%m-%d %H:%M+0800')
        removed = prune(orphans, stamp)
        print('已删除 %d 条，剩余 %d 条' % (removed, len(parse_po(PO))))
        return 0

    for ctx, mid in sorted(orphans, key=lambda k: k[1].lower())[:40]:
        print('  ORPHAN ctx=%r: %s' % (ctx, mid[:100]))

    return 1 if (missing or empty) else 0


if __name__ == '__main__':
    sys.exit(main())
