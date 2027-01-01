#!/bin/bash
# starts.sh BIN: disassemble a stripped binary to BIN.dis and guess where its functions start (BIN.fde), from call
# targets and padding. calls.py and profile.py need it; a build with --symbols takes more than 30 GB. Seconds.
set -euo pipefail
B=$1
# Under another name until it is whole: a part of it would be taken for all the next time.
trap 'rm -f "$B.dis.part" "$B.fde.part"' EXIT
if ! [ -s "$B.dis" ] || ! [ "$B.dis" -nt "$B" ]; then
  objdump -d --no-show-raw-insn "$B" > "$B.dis.part"
  mv "$B.dis.part" "$B.dis"
fi
python3 - "$B" <<'P'
import re, sys
B = sys.argv[1]
starts, last, pad = set(), 0, False
fill = ('int3', 'nop', 'nopw', 'nopl', 'cs', 'data16', 'xchg')
for line in open(B + '.dis'):
    m = re.match(r' +([0-9a-f]+):\s+(\S+)\s*(\S*)', line)
    if not m:
        continue
    last = int(m[1], 16)
    if m[2] == 'call' and re.fullmatch('[0-9a-f]+', m[3]):
        starts.add(int(m[3], 16))
    if pad and m[2] not in fill:
        if last % 16 == 0:
            starts.add(last)
        pad = False
    if m[2] in ('ret', 'jmp', 'ud2', 'int3'):
        pad = True
    elif m[2] not in fill:
        pad = False
if not starts:
    sys.exit(f'starts.sh: no functions in {B}')
starts = sorted(starts)
open(B + '.fde.part', 'w').write('\n'.join(f'{a:x} {b:x}' for a, b in zip(starts, starts[1:] + [last])))
print(len(starts), 'functions')
P
mv "$B.fde.part" "$B.fde"
