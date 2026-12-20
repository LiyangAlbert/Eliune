#!/bin/sh
# Build docs/Eliune.html with src/build.py first. Cross-compile with Zig 0.14.1.
set -eu
cd "$(dirname "$0")"
: "${ZIG:=zig}"
r=$(mktemp -d)
trap 'rm -f "$r/Eliune.res"; rmdir "$r"' EXIT
"$ZIG" rc /:no-preprocess /fo "$r/Eliune.res" Eliune.rc
"$ZIG" cc -target x86_64-windows-gnu -std=c11 -Os -s -Wall -Wextra -Werror \
    -Wl,--subsystem,windows -municode main.c "$r/Eliune.res" -lshell32 -lshlwapi -lole32 -luser32 \
    -o ../../docs/Eliune-0.5.1-x64.exe
