#!/usr/bin/env bash
# Builds the FFmpeg that the Windows app ships, from the same signed FFmpeg release as the Mac one (see source.sh):
# LGPL only (no x264 or other GPL parts), with Windows' own Media Foundation H.264 encoder, as one static ffmpeg.exe
# that needs nothing but Windows' own DLLs. The build stops if the source signature does not check out.
# Output: vendor/ffmpeg/ffmpeg.exe, plus its licence and the exact source and options, as the LGPL asks.
# Usage: in an MSYS2 UCRT64 shell with make, diffutils, curl, gnupg and the mingw-w64-ucrt-x86_64 gcc, nasm,
# pkgconf and zlib packages: scripts/ffmpeg/build-windows.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
source "$HERE/source.sh"
OUT="$ROOT/vendor/ffmpeg"
WORK="${RUNNER_TEMP:-/tmp}/ffmpeg-build"
WORK="$(cygpath -u "$WORK" 2>/dev/null || echo "$WORK")"
rm -rf "$OUT" && mkdir -p "$WORK" "$OUT"
fetch_source "$WORK"
cd "$WORK"
OPTIONS=(
  --disable-gpl --disable-nonfree --disable-autodetect
  --enable-static --disable-shared --disable-doc --disable-debug --disable-ffplay --disable-ffprobe --disable-network
  --enable-zlib --enable-mediafoundation --enable-w32threads
  # FFmpeg 8.1's Media Foundation encoder uses Direct3D 11 types even for frames in memory, so it needs d3d11va
  # (Windows' own d3d11.dll, loaded when used).
  --enable-d3d11va
)
rm -rf build && mkdir build && cd build
"../ffmpeg-$VERSION/configure" --prefix="$WORK/out" "${OPTIONS[@]}" --pkg-config-flags=--static --extra-ldflags=-static \
  > configure.log || { tail -40 configure.log; exit 1; }
make -j"$(nproc)" > make.log 2>&1 || { tail -60 make.log; exit 1; }
cp ffmpeg.exe "$OUT/ffmpeg.exe"
cd ..
cp "ffmpeg-$VERSION/COPYING.LGPLv2.1" "$OUT/COPYING.LGPLv2.1"
cat > "$OUT/README.txt" <<TXT
FFmpeg $VERSION (https://ffmpeg.org), licensed under the GNU LGPL version 2.1 or later (COPYING.LGPLv2.1).
Noor runs it as a separate program to render stories. Source: https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz
(signature checked against FFmpeg's release signing key $FFMPEG_KEY_FPR)
Built with MSYS2 UCRT64 gcc, statically: ${OPTIONS[*]}
TXT
"$OUT/ffmpeg.exe" -hide_banner -version | head -1
"$OUT/ffmpeg.exe" -hide_banner -encoders | grep -E 'h264_mf|aac ' || true
# Only Windows' own DLLs, so the app needs nothing else installed.
objdump -p "$OUT/ffmpeg.exe" | grep -i 'DLL Name' || true
