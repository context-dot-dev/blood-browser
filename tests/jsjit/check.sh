#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
cd "$(dirname "$0")"
clang -O2 -Wall -Werror kernel.c -o "$d/native"
"$d/native"
clang -O2 -DBB_NO_JIT kernel.c -o "$d/off"
"$d/off"
clang -O2 -DTEST_DENY kernel.c -o "$d/denied"
"$d/denied"
clang -O2 -Wall -Werror -pthread process.c -o "$d/process"
"$d/process"
clang -O2 -Wall -Werror -DBB_NO_JIT process.c -o "$d/process-off"
"$d/process-off"
# The Windows release compiles both files with Clang's MSVC target on
# Linux. MinGW is for the link; no Windows SDK headers are available.
if [ "$(uname -s)" = Linux ]; then
    for src in kernel process; do
        clang -c -O3 -march=x86-64-v3 -fms-runtime-lib=dll --target=x86_64-pc-windows-msvc \
            -fms-omit-default-lib -nostdlibinc "../../pkg/jsjit/$src.c" -o "$d/$src.obj"
    done
fi
# Compare the checked-in stubs, including both search variants, with
# the reference assembly. The PR validation lane installs binutils.
if command -v clang >/dev/null && command -v objdump >/dev/null; then
    python3 ../../bench/js/abi/templates.py
fi
