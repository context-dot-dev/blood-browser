"""The assembler's forms against clang, on Linux x86-64.

    python3 bench/js/encodings.py            check: clang must reproduce the table
    python3 bench/js/encodings.py --refresh  rewrite the table and its Blood test

FORMS and RESOLVED pair calls of pkg/jsjit/x64.blood with reference
assembly. clang assembles each one; the bytes go to pkg/jsjit/x64.tsv and to
pkg/jsjit/x64_forms_tests.blood, which makes every call and compares.
The last check keeps raw bytes out of the compiler: baseline.blood may
only use the named operations.
"""
from pathlib import Path
import re, subprocess as sp, sys, tempfile

root = Path(__file__).resolve().parents[2]
table = root/'pkg/jsjit/x64.tsv'
test = root/'pkg/jsjit/x64_forms_tests.blood'
R = 'rax rcx rdx rbx rsp rbp rsi rdi r8 r9 r10 r11 r12 r13 r14 r15'.split()
D = 'eax ecx edx ebx esp ebp esi edi'.split() + [f'r{i}d' for i in range(8, 16)]
CC = 'o no b ae e ne be a s ns p np l ge le g'.split()
FORMS = []

def add(call, asm): FORMS.append((call, asm))
def name(r, wide): return '%' + (R if wide else D)[r]
def b(wide): return 'true' if wide else 'false'

# Every addressing shape: none, 8 and 32 bits of displacement, the bases
# whose encoding is special (RSP, RBP, R12, R13), and scaled indexes.
def mem(base, disp=0, index=None, far=False):
    text = f'({",".join(["%"+R[base]] + (["%"+R[index], "8"] if index is not None else []))})'
    bits = disp & 0xffffffff
    call = f'at({base},{bits})' if index is None else f'indexed{"_far" if far else ""}({base},{index},{bits})'
    return call, (str(disp) if disp or far else '') + text, '{disp32} ' if far else ''
MEMS = [mem(7, 24), mem(7, 256), mem(9, 0), mem(9, 336), mem(4, 24), mem(5, 0), mem(12, 0), mem(12, 200), mem(13, 0), mem(0, 28),
        mem(2, 0, 0), mem(2, 5, 0), mem(2, 1000, 0), mem(2, 0, 10), mem(2, 8, 6), mem(2, 0, 11), mem(7, 0, 6), mem(2, 16, 0, True), mem(13, 0, 9)]
PAIRS = [(0, 6), (6, 0), (10, 0), (0, 8), (11, 10), (1, 2)]
SOME = [MEMS[i] for i in (0, 3, 9, 10, 13)]

for w in (True, False):
    q = 'q' if w else 'l'
    for d, s in PAIRS:
        add(f'm.mov({b(w)},{d},{s})', f'mov{q} {name(s,w)},{name(d,w)}')
        add(f'm.test({b(w)},{d},{s})', f'test{q} {name(s,w)},{name(d,w)}')
        add(f'm.mul({b(w)},{d},{s})', f'imul{q} {name(s,w)},{name(d,w)}')
        for op, n in enumerate('add or adc sbb and sub xor cmp'.split()):
            if n in ('adc', 'sbb'): continue
            add(f'm.alu({op},{b(w)},{d},{s})', f'{n}{q} {name(s,w)},{name(d,w)}')
        for cc in (2, 4, 5, 15):
            add(f'm.move_if({cc},{b(w)},{d},{s})', f'cmov{CC[cc]}{q} {name(s,w)},{name(d,w)}')
    for r in (0, 6, 10):
        for c, a, f in MEMS:
            add(f'm.load({b(w)},{r},{c})', f'{f}mov{q} {a},{name(r,w)}')
            add(f'm.store({b(w)},{c},{r})', f'{f}mov{q} {name(r,w)},{a}')
        for c, a, f in SOME:
            for op, n in ((0, 'add'), (4, 'and'), (7, 'cmp')):
                add(f'm.alu_load({op},{b(w)},{r},{c})', f'{n}{q} {a},{name(r,w)}')
                add(f'm.alu_store({op},{b(w)},{c},{r})', f'{n}{q} {name(r,w)},{a}')
    if w:
        for r in (0, 6, 8, 10, 11, 15):
            for n in (0, 15, 16, 200):
                add(f'm.slot(true,{r},{n})', f'{"" if n else "{disp8} "}movq {n*8}(%rdi),{name(r,w)}')
                add(f'm.slot(false,{r},{n})', f'{"" if n else "{disp8} "}movq {name(r,w)},{n*8}(%rdi)')
    for r in (0, 6, 8, 11):
        add(f'm.inc({b(w)},{r})', f'inc{q} {name(r,w)}')
        add(f'm.dec({b(w)},{r})', f'dec{q} {name(r,w)}')
        add(f'm.not({b(w)},{r})', f'not{q} {name(r,w)}')
        add(f'm.neg({b(w)},{r})', f'neg{q} {name(r,w)}')
        for op, n in ((4, 'shl'), (5, 'shr'), (7, 'sar')):
            add(f'm.shift({op},{b(w)},{r},{31 if not w else 48})', f'{n}{q} ${31 if not w else 48},{name(r,w)}')
            add(f'm.shift_cl({op},{b(w)},{r})', f'{n}{q} %cl,{name(r,w)}')
        for op, n in ((0, 'add'), (1, 'or'), (4, 'and'), (5, 'sub'), (6, 'xor'), (7, 'cmp')):
            for x in (1, 127, 128, 0x7fffffff, 0xffffff80, 0xfffffff0):
                signed = x - (1 << 32) if x >> 31 else x
                add(f'm.alu_imm({op},{b(w)},{r},{x})', f'{n}{q} ${signed},{name(r,w)}')
        for x in (56, 300): add(f'm.mul_imm({b(w)},{r},0,{x})', f'imul{q} ${x},{name(0,w)},{name(r,w)}')
    for c, a, f in SOME:
        add(f'm.inc_mem({b(w)},{c})', f'inc{q} {a}')
        add(f'm.dec_mem({b(w)},{c})', f'dec{q} {a}')
        for op, n in ((0, 'add'), (7, 'cmp')):
            for x in (0, 3, 1000): add(f'm.alu_mem({op},{b(w)},{c},{x})', f'{n}{q} ${x},{a}')
for c, a, f in SOME:
    add(f'm.store_imm({c},4660)', f'movl $4660,{a}')
    add(f'm.cmp_id({c},4660)', f'cmpl $4660,{a}')
    add(f'm.cmp_byte({c},18)', f'cmpb $18,{a}')
    add(f'm.test_byte({c},4)', f'testb $4,{a}')
    add(f'm.lea(10,{c})', f'leaq {a},%r10')
    add(f'm.load_byte(6,{c})', f'movzbl {a},%esi')
    add(f'm.load_half(6,{c})', f'movzwl {a},%esi')
    add(f'm.jump_mem({c})', f'jmpq *{a}')
for r in (0, 1, 6, 10, 11):
    add(f'm.imm32({r},4660)', f'movl $4660,{name(r,False)}')
    add(f'm.push({r})', f'pushq %{R[r]}'); add(f'm.pop({r})', f'popq %{R[r]}')
    add(f'm.jump_reg({r})', f'jmpq *%{R[r]}')
for r in (0, 6, 10): add(f'm.imm({r},0x1122334455667788)', f'movabsq $0x1122334455667788,%{R[r]}')
for r in (6, 10): add(f'm.div({r})', f'divl {name(r,False)}')
for i in range(16): add(f'm.set({i},0)', f'set{CC[i]} %al')
for r, n in ((0, 'al'), (1, 'cl')): add(f'm.imm8({r},77)', f'movb $77,%{n}')
add('m.zero_extend(0,0)', 'movzbl %al,%eax'); add('m.zero_extend(6,1)', 'movzbl %cl,%esi'); add('m.or_al(2)', 'orb $2,%al')
for n, x in (('add', 0x58), ('mul', 0x59), ('sub', 0x5c), ('div', 0x5e)): add(f'm.scalar({x})', f'{n}sd %xmm1,%xmm0')
for x in (0, 1):
    for r in (0, 6, 10):
        for w in (True, False):
            add(f'm.int_to_double({b(w)},{x},{r})', f'cvtsi2sd{"q" if w else "l"} {name(r,w)},%xmm{x}')
            add(f'm.double_to_int({b(w)},{r},{x})', f'cvttsd2si %xmm{x},{name(r,w)}')
        add(f'm.to_double({x},{r})', f'movq %{R[r]},%xmm{x}')
        add(f'm.from_double({r},{x})', f'movq %xmm{x},%{R[r]}')
    for y in (0, 1): add(f'm.compare_double({y},{x})', f'ucomisd %xmm{x},%xmm{y}')
    add(f'm.sqrt(0,{x})', f'sqrtsd %xmm{x},%xmm0')
    add(f'm.clear_double({x})', f'xorps %xmm{x},%xmm{x}')
add('m.ret()', 'retq'); add('m.stc()', 'stc'); add('m.compare_bytes()', 'repe cmpsb')
for w in (True, False):
    for r in (0, 10):
        add(f'm.bit({b(w)},{r},30)', f'bt{"q" if w else "l"} $30,{name(r,w)}')
        add(f'm.flip_bit({b(w)},{r},31)', f'btc{"q" if w else "l"} $31,{name(r,w)}')
for r in (0, 6, 10): add(f'm.test_imm({r},4660)', f'testl $4660,{name(r,False)}')

# Exercise all three REX extensions at once. RSP means no index; R12
# shares its low bits but is a real index. RBP and R13 need disp8 at zero.
edges = (-(1 << 31), -129, -128, -1, 0, 127, 128, (1 << 31) - 1)
for base in (4, 5, 12, 13):
    for index in (None, 12):
        c, a, _ = mem(base, 0, index)
        add(f'm.load(true,15,{c})', f'movq {a},%r15')
        add(f'm.store(false,{c},14)', f'movl %r14d,{a}')
for disp in edges:
    c, a, _ = mem(13, disp, 12)
    bits = disp & 0xffffffff
    add(f'm.load_byte(15,{c})', f'movzbl {a},%r15d')
    add(f'm.load_half(8,{c})', f'movzwl {a},%r8d')
    add(f'm.lea(15,{c})', f'leaq {a},%r15')
    add(f'm.store_imm({c},{bits})', f'movl ${disp},{a}')
    add(f'm.jump_mem({c})', f'jmpq *{a}')
    add(f'm.alu_load(6,true,15,{c})', f'xorq {a},%r15')
    add(f'm.alu_store(5,false,{c},14)', f'subl %r14d,{a}')
    for w in (True, False):
        q = 'q' if w else 'l'
        for r in (0, 15):
            add(f'm.alu_imm(7,{b(w)},{r},{bits})', f'cmp{q} ${disp},{name(r,w)}')
        add(f'm.alu_mem(0,{b(w)},{c},{bits})', f'add{q} ${disp},{a}')
        add(f'm.mul_imm({b(w)},15,12,{bits})', f'imul{q} ${disp},{name(12,w)},{name(15,w)}')
    add(f'm.imm32(15,{bits})', f'movl ${disp},%r15d')
    add(f'm.test_imm(15,{bits})', f'testl ${disp},%r15d')
for imm in (-(1 << 31), -129, 128, (1 << 31) - 1):
    add(f'm.cmp_id(at(13,0),{imm & 0xffffffff})', f'cmpl ${imm},(%r13)')
for disp in (0, -128, 127):
    c, a, f = mem(12, disp, 15, True)
    add(f'm.load(true,13,{c})', f'{f}movq {a},%r13')
for r, n in enumerate(('al', 'cl', 'dl', 'bl')):
    add(f'm.imm8({r},255)', f'movb $255,%{n}')
    add(f'm.set(5,{r})', f'setne %{n}')
    add(f'm.zero_extend(15,{r})', f'movzbl %{n},%r15d')
add('m.imm(15,0xffffffffffffffff)', 'movabsq $-1,%r15')
add('m.slot(true,15,268435455)', 'movq 2147483640(%rdi),%r15')
add('m.to_double(15,12)', 'movq %r12,%xmm15')
add('m.from_double(13,14)', 'movq %xmm14,%r13')
add('m.int_to_double(true,8,15)', 'cvtsi2sdq %r15,%xmm8')
add('m.double_to_int(false,15,8)', 'cvttsd2si %xmm8,%r15d')
add('m.compare_double(9,14)', 'ucomisd %xmm14,%xmm9')
add('m.sqrt(12,13)', 'sqrtsd %xmm13,%xmm12')
add('m.clear_double(15)', 'xorps %xmm15,%xmm15')
add('m.quad(0x8877665544332211)', '.quad 0x8877665544332211')

# Bind next immediately after the form and link at address 0. RIP points
# past the immediate as well as the displacement.
RESOLVED = [
    ('m.store_imm(pooled(next),4660)', 'movl $4660,(%rip)'),
    ('m.alu_mem(0,true,pooled(next),127)', 'addq $127,(%rip)'),
    ('m.alu_mem(5,false,pooled(next),128)', 'subl $128,(%rip)'),
    ('m.cmp_id(pooled(next),4660)', 'cmpl $4660,(%rip)'),
    ('m.cmp_byte(pooled(next),255)', 'cmpb $255,(%rip)'),
    ('m.test_byte(pooled(next),1)', 'testb $1,(%rip)'),
    ('m.lea_label(15,next)', 'leaq (%rip),%r15'),
    ('m.hop(EQUAL,next)', 'je 1f; 1:'),
    ('m.hop(ALWAYS,next)', 'jmp 1f; 1:'),
    ('m.jump(NOT_EQUAL,next)', '{disp32} jne 1f; 1:'),
    ('m.jump(ALWAYS,next)', '{disp32} jmp 1f; 1:'),
    ('m.call(next)', 'callq 1f; 1:'),
    ('m.call_out(0)', 'callq .'),
    ('m.jump_out(0)', '{disp32} jmp .'),
    ('m.stamp(288)', 'pushq %rax; pushq %rdx; lfence; rdtsc; shlq $32,%rdx; orq %rdx,%rax; movq %rax,288(%r9); popq %rdx; popq %rax'),
]

def assemble(forms):
    """clang's bytes for each instruction, separated by labels."""
    with tempfile.TemporaryDirectory() as d:
        o = Path(d)/'o'
        text = '\n'.join(f'f{i}: {asm}' for i, (_, asm) in enumerate(forms))
        sp.run(['clang', '-c', '-x', 'assembler', '-', '-o', o], input=text+'\nend:\n', text=True, check=True)
        at = {n: int(a, 16) for a, _, n in (l.split() for l in sp.check_output(['nm', o], text=True).splitlines())}
        raw = Path(d)/'raw'
        sp.run(['objcopy', '-O', 'binary', '-j', '.text', o, raw], check=True)
        data = raw.read_bytes()
    ends = [at[f'f{i}'] for i in range(len(forms))] + [at['end']]
    return [data[ends[i]:ends[i+1]] for i in range(len(forms))]

# The boundary cases overlap the register matrix. Count each pair once.
FORMS = list(dict.fromkeys(FORMS))
forms = FORMS + RESOLVED
code = assemble(forms)
lines = [f'{x.hex()}\t{asm}\t{call}' for x, (call, asm) in zip(code, forms)]
blood = ['namespace jsjit', '', '/// Generated alongside x64.tsv by bench/js/encodings.py --refresh.', '/// Compare the assembler with the bytes clang gives for each form.',
         'priv fn same(mut m:X64, low:u64, high:u64, n:u64) -> bool {', '    if m.pos != n { return false }', '    for i in 0..n {',
         '        let x = if i < 8 { low>>(8*i) } else { high>>(8*(i-8)) }', '        if m.code[i] != x.to_u8() { return false }', '    }', '    m.pos = 0', '    true', '}']
for part in range(0, len(FORMS), 120):
    blood += ['', f'test "clang encodings, forms {part+1} to {min(part+120,len(FORMS))}" {{', '    let m = X64.new()']
    for x, (call, asm) in list(zip(code, FORMS))[part:part+120]:
        v = int.from_bytes(x, 'little')
        blood.append(f'    {call}; assert same(mut m,{hex(v&(2**64-1))},{hex(v>>64)},{len(x)}) // {asm}')
    blood.append('}')
for x, (call, asm) in zip(code[len(FORMS):], RESOLVED):
    expected = ','.join(hex(v) for v in x)
    blood += ['', f'test "clang encoding: {asm}" {{', '    let m = X64.new()', '    let next = m.label()',
              f'    {call}', '    m.bind(next)', '    assert m.resolve() && m.link(0)',
              f'    let expected:[u8;{len(x)}] = [{expected}]', '    assert m.bytes.len() == expected.len()',
              '    for i in 0..expected.len() { assert m.bytes[i] == expected[i] }', '}']

def check(path, lines):
    expected = ('\n'.join(lines)+'\n').encode()
    if '--refresh' in sys.argv:
        path.write_bytes(expected)
    if not path.exists() or path.read_bytes() != expected:
        sys.exit(f'{path.name} differs from clang output; regenerate with --refresh')

check(table, lines)
check(test, blood)
source = (root/'pkg/engine/js/baseline.blood').read_text()
raw = [l.strip() for l in source.splitlines() if re.search(r'\bm\.(emit|word|bytes)\b', l)]
if raw: sys.exit(f'raw bytes in the compiler: {raw}')
# Only buffer and label management are left to the handwritten tests.
ops = set(re.findall(r'^pub fn X64\.(\w+)', (root/'pkg/jsjit/x64.blood').read_text(), re.M))
ops -= set('emit word label bind resolve new used reserve_plan keep link'.split())
missing = ops - {re.match(r'm\.(\w+)', c)[1] for c, _ in forms}
if missing: sys.exit(f'no form listed for {sorted(missing)}')
print(len(forms), 'forms passed')
