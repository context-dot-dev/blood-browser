#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
cd "$(dirname "$0")"
clang -O2 -Wall -Werror -pthread process.c -o "$d/process"
"$d/process"
clang -O2 -Wall -Werror -DBB_NO_JIT process.c -o "$d/process-off"
"$d/process-off"
# The Windows release compiles this file with Clang's MSVC target on
# Linux. MinGW is for the link; no Windows SDK headers are available.
if [ "$(uname -s)" = Linux ]; then
    clang -c -O3 -march=x86-64-v3 -fms-runtime-lib=dll --target=x86_64-pc-windows-msvc \
        -fms-omit-default-lib -nostdlibinc ../../pkg/jsjit/process.c -o "$d/process.obj"
fi
# Compare the checked-in stubs, including both search variants, with
# the reference assembly. The PR validation lane installs binutils.
# The stubs are x86-64 on every host: run this only where clang can
# assemble for that target and objdump can read the object it makes.
if command -v objdump >/dev/null && objdump -i 2>/dev/null | grep -q elf64-x86-64 &&
    printf 'ret\n' | clang --target=x86_64-unknown-linux-gnu -c -x assembler - -o "$d/probe.o" 2>/dev/null; then
    python3 ../../bench/js/abi/templates.py
fi
