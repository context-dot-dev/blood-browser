"""python3 -B tools/thread_generated_test.py: thread-generated.py on small declarations, without a compiler."""
import importlib.util
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('thread_generated', here / 'thread-generated.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

SERVICE = '''namespace jsjit
pub layer RunGenerated.Off: RunGenerated {
    fn enter() -> bool { false }
}
'''
PAGE = '''namespace app
priv layer Page: jsjit.RunGenerated needs { Machine } {
    fn enter() -> bool { true }
}
'''


def body(text):
    """The text between the braces of the first declaration of `text`."""
    _, text, _, at, end = tool.declaration(text.splitlines(True), 0)
    return text[at+1:end]


def row(text):
    lines = text.splitlines(True)
    tool.give_row(lines, 0)
    return ''.join(lines)


def provider(text):
    lines = text.splitlines(True)
    tool.give_provider(lines, 0)
    return ''.join(lines)


class Ends(unittest.TestCase):
    """Where a declaration's body is, whatever follows it or looks like a brace."""
    NEXT = 'fn next() {\n    other()\n}\n'

    def check(self, text, want):
        self.assertEqual(body(text + self.NEXT), want)

    def test_one_line(self):
        self.check('test "x" { run() }\n', ' run() ')

    def test_comment_after_the_end(self):
        self.check('test "x" { run() } // note\n', ' run() ')
        self.check('test "x" { run() } // a brace } and another {\n', ' run() ')
        self.check('fn x() {\n    run()\n} // note\n', '\n    run()\n')

    def test_strings(self):
        self.check('fn x() { say("} // {") } // note\n', ' say("} // {") ')
        self.check(r'fn x() { say("\" }") }' + '\n', r' say("\" }") ')
        self.check('fn x() { say("${name("}")} {") }\n', ' say("${name("}")} {") ')
        self.check('fn x() { say("$${ {") }\n', ' say("$${ {") ')
        self.check('fn x() { say(r#"a " } "#, r"\\", \'"\', \'{\') }\n', ' say(r#"a " } "#, r"\\", \'"\', \'{\') ')

    def test_block_string_with_lines_like_declarations(self):
        self.check('fn x() {\n    say("""\nfn y() { " }\n}\n    """)\n}\n', '\n    say("""\nfn y() { " }\n}\n    """)\n')

    def test_comments_inside(self):
        # Blood refuses /* */, so its marks mean nothing, in a line comment and elsewhere.
        self.check('fn x() {\n    // it\'s a } and a "\n    run() // /* {\n    // */\n}\n',
                   '\n    // it\'s a } and a "\n    run() // /* {\n    // */\n')

    def test_signatures(self):
        self.check('fn x(\n    a: u32,  // the { first\n    f: fn(u32) -> u32,\n) -> u32 needs { A, B } fails { C } {\n    1\n}\n', '\n    1\n')
        self.check('fn x(s: str) -> view str from { s } { s }\n', ' s ')


class Rows(unittest.TestCase):
    def test_places(self):
        for old, new in [
            ('fn x() { }\n', 'fn x() needs { jsjit.RunGenerated } { }\n'),
            ('fn x() -> u32 { 1 } // note {\n', 'fn x() -> u32 needs { jsjit.RunGenerated } { 1 } // note {\n'),
            ('fn x() fails { T } { }\n', 'fn x() needs { jsjit.RunGenerated } fails { T } { }\n'),
            ('fn x() needs { A } fails { T } { }\n', 'fn x() needs { jsjit.RunGenerated, A } fails { T } { }\n'),
            ('fn x(s: str) -> str from { s } { s }\n', 'fn x(s: str) -> str from { s } needs { jsjit.RunGenerated } { s }\n'),
            ('fn x(\n    a: u32,\n) -> u32\n    fails { T } {\n    a\n}\n',
             'fn x(\n    a: u32,\n) -> u32 needs { jsjit.RunGenerated } fails { T } {\n    a\n}\n'),
            ('fn x(\n    a: u32, // needs { A }\n) -> u32 // why\n{\n    a\n}\n',
             'fn x(\n    a: u32, // needs { A }\n) -> u32 needs { jsjit.RunGenerated } // why\n{\n    a\n}\n'),
        ]:
            self.assertEqual(row(old), new)


class Providers(unittest.TestCase):
    OFF = '    provide { jsjit.RunGenerated.Off } {\n'

    def test_one_line_with_a_comment(self):
        after = 'test "y" {\n    other()\n}\n'
        self.assertEqual(provider('test "x" { run() } // note\n' + after),
                         'test "x" {\n' + self.OFF + '    run()\n    }\n} // note\n' + after)

    def test_lines(self):
        self.assertEqual(provider('test "x" { // why\n    run()\n}\n'), 'test "x" { // why\n' + self.OFF + '    run()\n    }\n}\n')

    def test_code_beside_the_braces_is_covered(self):
        self.assertEqual(provider('test "x" { let a = 1\n    run(a) }\n'),
                         'test "x" {\n' + self.OFF + '    let a = 1\n    run(a)\n    }\n}\n')


class Fix(unittest.TestCase):
    """`fix` on a small tree: what it adds for a function that the graph names, and for a diagnostic."""

    def setUp(self):
        tool.counts.clear()
        tool.problems.clear()
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(folder.name)
        self.path = Path('pkg/a/a.blood')
        for path, text in {'pkg/engine/js/generated.blood': SERVICE, 'pkg/app/generated.blood': PAGE,
                           'pkg/a/package.blood': 'Package { name: "a", deps: [Dep { name: "jsjit" }] }\n'}.items():
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text(text)

    def write(self, text):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(text)

    def graph(self, text, name, change=True):
        self.write(text)
        return tool.fix({self.path: {(1, name)}}, change)

    def diagnostic(self, text, spot, change=True):
        """A diagnostic at the place of `spot` in `text`, as the compiler would print it."""
        self.write(text)
        before = text[:text.index(spot)]
        at = f'{before.count(chr(10)) + 1}:{len(before) - before.rfind(chr(10))}'
        places, other = tool.refused(f'[check] rejected service_wiring: this call needs `{tool.SERVICE}`, which the '
                                     f'enclosing definition does not hold (a.x) at {self.path}:{at} (expr 1)\n')
        self.assertEqual(other, [])
        return tool.fix(places, change)

    PARTLY = '''fn x(mut rt: js.Runtime) {
    provide { jsjit.RunGenerated.Off } {
        rt.inside()
    }
    rt.outside()
}
'''

    def test_rows_from_the_graph(self):
        self.assertEqual(self.graph('fn x() { run() } // note\n', 'a.x'), ['pkg/a/a.blood:1: x'])
        self.assertEqual(self.path.read_text(), 'fn x() needs { jsjit.RunGenerated } { run() } // note\n')

    def test_check_changes_nothing(self):
        self.assertEqual(self.graph('fn x() { run() }\n', 'a.x', change=False), ['pkg/a/a.blood:1: x'])
        self.assertEqual(self.path.read_text(), 'fn x() { run() }\n')

    def test_a_block_does_not_cover_what_is_outside(self):
        self.assertEqual(self.diagnostic(self.PARTLY, 'rt.outside', change=False), ['pkg/a/a.blood:1: x'])
        self.diagnostic(self.PARTLY, 'rt.outside')
        self.assertEqual(self.path.read_text(), self.PARTLY.replace(') {', ') needs { jsjit.RunGenerated } {', 1))

    def test_on_the_line_of_the_block(self):
        text = 'fn x() { provide { jsjit.RunGenerated.Off } { inside() }; outside() }\n'
        self.assertEqual(self.diagnostic(text, 'inside'), [])
        self.assertEqual(self.diagnostic(text, 'outside'), ['pkg/a/a.blood:1: x'])

    def test_a_block_covers_what_is_inside(self):
        self.assertEqual(self.diagnostic(self.PARTLY, 'rt.inside'), [])
        # The graph names the function and no place; the compiler is asked next.
        self.assertEqual(self.graph(self.PARTLY, 'a.x'), [])
        self.assertEqual(self.path.read_text(), self.PARTLY)

    def test_the_service_in_a_comment_or_a_string_is_neither_row_nor_provider(self):
        for text in ('fn x() { // provide { jsjit.RunGenerated.Off } {\n    run()\n}\n',
                     'fn x() { run("provide { jsjit.RunGenerated.Off } {") }\n',
                     'fn x( // jsjit.RunGenerated\n) { run() }\n'):
            self.assertEqual(len(self.graph(text, 'a.x')), 1, text)

    def test_a_test_with_a_block_gets_one_around_all(self):
        text = 'test "x" {\n    provide { jsjit.RunGenerated.Off } { inside() }\n    outside()\n}\n'
        self.diagnostic(text, 'outside')
        self.assertEqual(self.path.read_text().count(tool.OFF), 2)
        self.assertEqual(self.diagnostic(self.path.read_text(), 'outside'), [])

    def test_a_root_keeps_its_choice_of_layer(self):
        text = 'fn main() {\n    provide { Page } { inside() }\n    outside()\n}\n'
        self.assertEqual(self.diagnostic(text, 'outside'), [])
        self.assertEqual(self.path.read_text(), text)
        self.assertIn('outside the layer that it provides', ' '.join(tool.problems.values()))

    def test_check_asks_the_compiler_about_the_rest(self):
        self.write(self.PARTLY)
        said = f'[check] rejected service_wiring: this call needs `{tool.SERVICE}`, which .. at {self.path}:5:8 (expr 1)\n'
        with patch.object(tool, 'reach', lambda: {self.path: {(1, 'a.x')}}), patch.object(tool, 'blood', lambda *a: (1, said)), \
                patch('sys.argv', ['tool', '--check']), patch('builtins.print') as out:
            with self.assertRaises(SystemExit) as end:
                tool.main()
        self.assertTrue(end.exception.code)
        out.assert_any_call('pkg/a/a.blood:1: x')


if __name__ == '__main__':
    unittest.main()
