#!/usr/bin/env python3
"""Give every function that can reach JavaScript the row `needs { jsjit.RunGenerated }`.

Run it from the repository root, with the pinned `blood` on PATH:

    python3 tools/thread-generated.py

It fixes the tree or names what it could not fix, and exits 1 then. Running it
on a tree that is already right changes nothing. docs/generated-code-permission.md
has the rules it applies and what to do about the cases it reports.

    --check    change nothing; list what lacks a row (exit 1 if anything does)
"""
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import subprocess
import sys

SERVICE = 'jsjit.RunGenerated'
OFF = 'provide { jsjit.RunGenerated.Off } {'
ROOTS = ('pkg', 'tests', 'bench')
TABLE = Path('pkg/engine/js/native_modules.blood')
DECL = re.compile(r'^(?:@[\w().,: ]+ )*(?:(?:pub|priv) )?fn ([\w.]+)|^test ("(?:[^"\\]|\\.)*")')
counts = Counter()
problems = {}


def blood(*args):
    run = subprocess.run(['blood', *args], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    return run.returncode, run.stdout


def problem(where, why):
    problems.setdefault(str(where), why)


def sources():
    return [p for root in ROOTS for p in sorted(Path(root).rglob('*.blood'))
            if '.blood/' not in str(p) and 'node_modules' not in p.parts]


def providers():
    """Matches the beginning of a block under a layer of the service, in masked text."""
    names = {name for p in sources() for name in
             re.findall(r'^(?:(?:pub|priv) )?layer ([\w.]+)[^\n]*?: (?:jsjit\.)?RunGenerated\b', p.read_text(), re.M)}
    return re.compile(r'provide \{[^{}]*(?<![\w])(?:' + '|'.join(map(re.escape, sorted(names))) + r')(?![\w.])')


def register_natives():
    """Turn `NativeMod { f: x }` into the tag the static match has for `x`, and let the match see it."""
    arms = re.findall(r'^        \.(\w+) => (?:([\w.]+)\.)?(\w+)\(mut rt, id, base, argc\)', TABLE.read_text(), re.M)
    tags = {fn: tag for tag, _, fn in arms}
    outside = {(space, fn) for _, space, fn in arms if space}
    for path in sources():
        text = path.read_text()
        engine = path.parts[:2] == ('pkg', 'engine')
        space = re.search(r'^namespace (\S+)', text, re.M)

        def tag(m):
            if '//' in m[1]:
                return m[0]
            if engine and 'test' not in path.name and m[3] not in tags:
                problem(f'{path}: {m[3]}', 'a new native module: add a variant and an arm for it to ' + str(TABLE))
                return m[0]
            counts['registration'] += 1
            return m[1] + m[2] + (f'.{tags[m[3]]}' if m[3] in tags else f'.Custom({m[3]})')

        def show(m):
            return 'pub ' + m[1] if (space[1], m[2]) in outside else m[0]
        new = text if path == TABLE else re.sub(r'^(.*?)((?:js\.)?NativeMod) \{\s*f:\s*(\w+)\s*\}', tag, text, flags=re.M)
        if engine and space:
            new = re.sub(r'^priv (fn (\w+)\()', show, new, flags=re.M)
        if new != text:
            path.write_text(new)


def find(lines, line, name):
    """Index of the declaration `blood show` lists at `line`; its doc comment may come first."""
    for i in range(max(line - 1, 0), min(line + 400, len(lines))):
        m = DECL.match(lines[i])
        if m and (m[2] or name == m[1] or name.endswith('.' + m[1])):
            return i
        # An operation of a layer, or a method of a trait: indented, and cannot have a row.
        m = re.match(r'\s+(?:pub )?fn (\w+)', lines[i])
        if m and name.endswith('.' + m[1]):
            return None
    return None


RAW = re.compile(r'(?<!\w)r(#*)"')
CHAR = re.compile(r"'(?:\\.[^'\n]*|[^'\\\n])'")


def masked(text):
    """`text` with strings and comments blanked: what is left are the program's own words and braces.

    Blood has `//` comments and no block comments. Strings are "..", r"..", r#".."# and blocks between
    triple quotes; all but the raw ones hold code in `${..}`, which can hold strings again.
    """
    out, at, holes = list(text), 0, []

    def blank(a, b):
        for k in range(a, min(b, len(text))):
            if out[k] != '\n':
                out[k] = ' '
        return b

    def string(at, quote):
        """From inside a string to behind its end, or to the code of its next `${`."""
        start = at
        while at < len(text) and not text.startswith(quote, at):
            if text.startswith('${', at):
                holes.append([quote, 1])
                return blank(start, at + 2)
            at += 2 if text[at] == '\\' or text.startswith('$$', at) else 1
        return blank(start, at + len(quote))

    while at < len(text):
        c = text[at]
        if text.startswith('//', at):
            end = text.find('\n', at)
            at = blank(at, len(text) if end < 0 else end)
        elif c == 'r' and (raw := RAW.match(text, at)):
            end = text.find('"' + raw[1], raw.end())
            at = blank(at, len(text) if end < 0 else end + 1 + len(raw[1]))
        elif c == "'" and (char := CHAR.match(text, at)):
            at = blank(at, char.end())
        elif c == '"':
            quote = '"""' if text.startswith('"""', at) else '"'
            at = string(blank(at, at + len(quote)), quote)
        elif holes and c in '{}':
            holes[-1][1] += 1 if c == '{' else -1
            # Code of a `${..}` belongs to its string: no body and no provider begins there.
            at = blank(at, at + 1)
            if not holes[-1][1]:
                at = string(at, holes.pop()[0])
        else:
            at += 1
    return ''.join(out)


def closing(code, at):
    """Index of the brace that closes the one at `at`, in masked text."""
    depth = 0
    for k in range(at, len(code)):
        depth += (code[k] == '{') - (code[k] == '}')
        if not depth:
            return k
    raise ValueError('no end')


def opening(code):
    """Index of the brace that opens the body: not one of a clause (`needs { .. }`), nor one inside parentheses."""
    depth = at = 0
    while at < len(code):
        depth += (code[at] in '([') - (code[at] in ')]')
        if code[at] == '{' and not depth:
            if not re.search(r'\b(?:from|needs|fails)\s*$', code[:at]):
                return at
            at = closing(code, at)
        at += 1
    raise ValueError('no body')


def declaration(lines, i):
    """The top-level declaration that begins at line `i`: how many lines are taken, their text, the same
    masked, and where the braces of its body are. Lines behind the body may be among them."""
    end = i + 1
    while True:
        # Up to a line that may begin the next one. In a block string such a line says nothing: then go on.
        while end < len(lines) and re.match(r'[\s}/)]', lines[end]):
            end += 1
        text = ''.join(lines[i:end])
        code = masked(text)
        try:
            at = opening(code)
            return end - i, text, code, at, closing(code, at)
        except ValueError:
            if end == len(lines):
                raise
            end += 1


def give_row(lines, i):
    n, text, code, at, _ = declaration(lines, i)
    if m := re.search(r'\bneeds\s*\{\s*', code[:at]):
        new = text[:m.end()] + SERVICE + ', ' + text[m.end():]
    else:
        m = re.search(r'\bfails\s*\{[^}]*\}\s*$', code[:at])
        end = m.start() if m else at
        # Behind the signature's last word, which a comment may follow.
        last = len(code[:end].rstrip())
        gap = text[last:end].lstrip(' ') if text[last:end].strip() else ''
        new = text[:last] + ' needs { ' + SERVICE + ' } ' + gap + text[end:]
    lines[i:i+n] = new.splitlines(True)
    counts['row'] += 1


def give_provider(lines, i):
    n, text, code, at, end = declaration(lines, i)
    body = text[at+1:end]
    if '\n' not in body:
        new = text[:at] + '{\n    ' + OFF + '\n   ' + body.rstrip() + '\n    }\n' + text[end:]
    else:
        # A comment may share a line with a brace of the body; code there moves to a line of its own.
        first, rest = body.split('\n', 1)
        if code[at+1:at+1+len(first)].strip():
            first, rest = '', '    ' + first.strip() + '\n' + rest
        tail = rest.rfind('\n') + 1
        indent = rest[tail:]
        if indent.strip():
            rest, indent = rest.rstrip() + '\n', ''
        else:
            rest = rest[:tail]
        new = text[:at] + '{' + first + '\n    ' + OFF + '\n' + rest + '    }\n' + indent + text[end:]
    lines[i:i+n] = new.splitlines(True)
    counts['root'] += 1


def spans(wired, code, at, end):
    """The blocks of a body that run under a provider of the service: where each opens and closes, and its text."""
    found = []
    for m in wired.finditer(code, at, end):
        opens = code.index('{', code.index('}', m.end()))
        found.append((opens, closing(code, opens), m[0]))
    return found


def fix(places, change):
    """`places`: path -> {(line, name)} from the graph, or {(line, column)} from a diagnostic."""
    wired = providers()
    todo = []
    for path, refs in places.items():
        lines = path.read_text().splitlines(True)
        starts = defaultdict(list)
        for line, name in refs:
            if isinstance(name, int):
                i = line - 1
                while i >= 0 and not DECL.match(lines[i]) and not re.match(r'(?:pub |priv )?(?:layer|impl|trait|service)\b', lines[i]):
                    i -= 1
                if i < 0 or not DECL.match(lines[i]):
                    problem(f'{path}:{line}', 'an operation of a layer, or a trait method, reaches JavaScript: neither '
                            'can carry a row. Make it a plain function, or go through an operation of the service')
                    continue
                starts[i].append(sum(map(len, lines[i:line-1])) + name - 1)
            elif (i := find(lines, line, name)) is not None:
                starts[i]
        before = list(lines)
        # A plain callback of a test or a probe wires its own provider, as a root does.
        plain = set(re.findall(r'\.Custom\((\w+)\)', ''.join(lines)))
        for i in sorted(starts, reverse=True):
            m = DECL.match(lines[i])
            _, _, code, at, end = declaration(lines, i)
            if SERVICE in code[:at]:
                continue
            root = not m[1] or m[1] == 'main' or m[1].startswith('bench_') or m[1] in plain
            if blocks := spans(wired, code, at, end):
                # It provides the service for some of its body. The graph does not say where it reaches JavaScript,
                # so the compiler decides: a diagnostic names a place, and a place outside needs more.
                if all(any(a < spot < b for a, b, _ in blocks) for spot in starts[i]):
                    continue
                if root and any('RunGenerated.Off' not in block for _, _, block in blocks):
                    problem(f'{path}:{i+1}: {m[1] or m[2]}', 'reaches JavaScript outside the layer that it provides. '
                            'Move the call inside: another provider around all of it would be a second choice of layer')
                    continue
            todo.append(f'{path}:{i+1}: {m[1] or m[2]}')
            give_provider(lines, i) if root else give_row(lines, i)
        if change and lines != before:
            path.write_text(''.join(lines))
            manifest = next(d / 'package.blood' for d in path.parents if (d / 'package.blood').exists())
            text = manifest.read_text()
            if 'name: "jsjit"' not in text:
                if 'deps: [' not in text:
                    problem(manifest, 'add `deps: [Dep { name: "jsjit" }]` by hand')
                    continue
                manifest.write_text(text.replace('deps: [', 'deps: [Dep { name: "jsjit" }, ', 1).replace(', \n', ',\n'))
                counts['dependency'] += 1
    return todo


def reach():
    """Every caller, at any distance, of a function that runs bytecode or uses the service."""
    seeds = {'js.dispatch'}
    places = defaultdict(set)
    for path in sources():
        text = path.read_text()
        space = re.search(r'^namespace (\S+)', text, re.M)
        if path.parts[:2] != ('pkg', 'engine') or not space or f'{SERVICE}.' not in text and 'fn dispatch(' not in text:
            continue
        lines, at = text.splitlines(), None
        for n, line in enumerate(lines, 1):
            # One file may declare several namespaces. Qualify each
            # seed by the namespace in force at its declaration.
            if declaration := re.match(r'^namespace (\S+)', line):
                space, at = declaration, None
                continue
            if m := DECL.match(line):
                at = (n, m[1])
                if m[1] == 'dispatch' and space[1] == 'js':
                    places[path].add(at)
            elif re.match(r'(?:pub |priv )?(?:layer|service)\b', line):
                at = None
            if at and at[1] and re.search(re.escape(SERVICE) + r'\.[a-z]\w*\(', line):
                places[path].add(at)
                seeds.add(f'{space[1]}.{at[1]}')
    # About 1 GB each, so a few at a time.
    with ThreadPoolExecutor(3) as pool:
        graphs = list(pool.map(lambda seed: blood('show', '--callers', '--all', '--kind', 'calls', seed), sorted(seeds)))
    for code, out in graphs:
        if code:
            sys.exit(out)
        for name, path, line in re.findall(r'^  (.*?)  (\S+\.blood):(\d+) \(depth', out, re.M):
            places[Path(path)].add((int(line), name))
    return places


def refused(out):
    """Diagnostics about the service, and those the tool has no answer for."""
    places, other = defaultdict(set), []
    for msg in re.split(r'\n(?=\[)', out):
        first = msg.split('\n', 1)[0]
        at = re.search(r' at (\S+\.blood):(\d+):(\d+)', first)
        if 'service_wiring' in first and f'needs `{SERVICE}`' in first and at:
            places[Path(at[1])].add((int(at[2]), int(at[3])))
        elif 'second_class_closure' in first and 'declares `needs' in first:
            problem(at[0][4:] if at else first, 'a function with a row is stored as a plain `fn`, which would lose the '
                    'permission. A native: give its module a tag in ' + str(TABLE) + '. Another hook: wire '
                    '`' + OFF + ' .. }` inside it if no page script may run there, or make it an operation of the service')
        elif re.match(r'\[\w+\] ', first):
            other.append(first)
    return places, other


def generate(*args):
    run = subprocess.run([sys.executable, 'tools/idl/gen.py', *args], stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True)
    if run.returncode:
        problem(' '.join(['tools/idl/gen.py', *args]), run.stdout[-2000:])


def report():
    if problems:
        print('\nCould not fix:')
        for where, why in problems.items():
            print(f'  {where}\n    {why}')


def main():
    if sys.argv[1:] not in ([], ['--check']):
        sys.exit(__doc__)
    if sys.argv[1:]:
        missing = fix(reach(), False)
        # The graph names callers and not places, so only the compiler can tell about a function that provides the
        # service for part of its body.
        code, out = blood('check', '--all-errors')
        if code:
            places, other = refused(out)
            missing += [x for x in fix(places, False) if x not in missing]
            for msg in other or ([] if missing or problems else [out]):
                problem(msg, 'not about this service')
        print('\n'.join(missing) or 'every function that reaches JavaScript has its row')
        report()
        sys.exit(bool(missing or problems))
    # The IDL output comes first: its rows follow tools/idl/effects.txt, which is recorded again below.
    generate()
    register_natives()
    fix(reach(), True)
    while not problems:
        code, out = blood('check', '--all-errors')
        if not code:
            break
        places, other = refused(out)
        if not fix(places, True):
            for msg in other or ([] if problems else [out]):
                problem(msg, 'not about this service, or not something this tool can fix')
    if not problems:
        subprocess.run([sys.executable, 'tools/idl/effects.py'], check=True)
        generate('--check')
    print(', '.join(f'{n} {what}(s) added' for what, n in counts.items()) or 'nothing to add')
    report()
    sys.exit(bool(problems))


if __name__ == '__main__':
    main()
