"""Offline cross-check; pass --write after changing the template sources."""
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent
output = root.parents[2] / 'pkg/jsjit/frames.blood'
header = output.read_text().split('pub fn X64.native_stub')[0]
result = [header]
with tempfile.TemporaryDirectory() as work:
    obj = Path(work) / 'frame.o'
    for name, source, *extra in [('native', 'native.s'), ('return', 'return.s'), ('search', 'search.s', '-mrelax-all'), ('find', 'search.s', '-mrelax-all', '-Wa,-defsym,FIND=1')]:
        # The sources are x86-64 whatever the host is; objdump has to read such an object.
        subprocess.run(['clang', '--target=x86_64-unknown-linux-gnu', '-c', *extra, root / source, '-o', obj], check=True)
        lines = subprocess.check_output(['objdump','-Mintel','--insn-width=16','-d',obj], text=True)
        result.append(f'pub fn X64.{name}_stub(mut m:X64) {{\n')
        for line in lines.splitlines():
            if '\t' not in line:
                continue
            address, data, op = line.split('\t')
            blob = ','.join('0x'+v for v in data.split())
            result.append(f'    m.emit([{blob}]) // {address.strip()} {op}\n')
        result.append('}\n\n')
text = ''.join(result).rstrip() + '\n'
if '--write' in sys.argv:
    output.write_text(text)
else:
    assert text == output.read_text(), 'frames.blood differs from reference'
