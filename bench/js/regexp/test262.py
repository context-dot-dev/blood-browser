"""The test262 sample of this work on a jsprobe binary built before, and whether two reports fail the same tests.

    blood build jsprobe.main -o /tmp/new-probe
    python3 bench/js/regexp/test262.py run /tmp/new-probe /tmp/new.json        # 1.5 minutes with 4 jobs
    python3 bench/js/regexp/test262.py compare /tmp/main.json /tmp/new.json
"""
import json
import sys
from pathlib import Path

if sys.argv[1] == 'compare':
    a, b = (json.loads(Path(x).read_text()) for x in sys.argv[2:4])
    fails = [{(name, mode) for name, mode, *_ in r['failures']} for r in (a, b)]
    print(a['directories']['.'], b['directories']['.'])
    print('only the first fails', sorted(fails[0] - fails[1]))
    print('only the second fails', sorted(fails[1] - fails[0]))
    raise SystemExit(fails[0] != fails[1])

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'tests/test262'))
import run  # noqa: E402

run.ENGINE = Path(sys.argv[2])
paths = ['language/expressions', *('language/statements/' + x for x in ('for', 'if', 'while', 'class')), 'language/literals/regexp',
         'annexB/built-ins/RegExp', 'built-ins/RegExp', 'built-ins/RegExpStringIteratorPrototype', 'built-ins/Function', 'built-ins/Object',
         *('built-ins/Array/prototype/' + x for x in ('map', 'sort', 'filter')),
         *('built-ins/String/prototype/' + x for x in ('match', 'matchAll', 'replace', 'replaceAll', 'split', 'search'))]
sys.argv = ['run.py', '--no-build', '--report', sys.argv[3], '--jobs', '4', '--batch', '32', *paths]
raise SystemExit(run.main())
