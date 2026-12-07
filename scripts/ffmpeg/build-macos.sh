#!/usr/bin/env bash
# Builds the FFmpeg that the macOS app ships: LGPL only (no x264 or other GPL parts), with Apple's own
# VideoToolbox H.264 encoder and AudioToolbox, for Apple silicon and Intel, joined into one universal binary.
# Output: vendor/ffmpeg/ffmpeg, plus its licence and the exact source and options, as the LGPL asks.
# Usage: scripts/ffmpeg/build-macos.sh   (needs Xcode command line tools; nasm for the Intel half)
set -euo pipefail
VERSION="${FFMPEG_VERSION:-8.1}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/vendor/ffmpeg"
WORK="${RUNNER_TEMP:-/tmp}/ffmpeg-build"
mkdir -p "$WORK" "$OUT"
cd "$WORK"
if [ ! -d "ffmpeg-$VERSION" ]; then
  curl -fsSL "https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz" -o "ffmpeg-$VERSION.tar.xz"
  tar xf "ffmpeg-$VERSION.tar.xz"
fi
OPTIONS=(
  --disable-gpl --disable-nonfree --disable-autodetect
  --enable-static --disable-shared --disable-doc --disable-debug --disable-ffplay --disable-ffprobe --disable-network
  --enable-zlib --enable-videotoolbox --enable-audiotoolbox --enable-pthreads
)
build() {
  local arch="$1"; shift
  rm -rf "build-$arch" && mkdir "build-$arch" && cd "build-$arch"
  "../ffmpeg-$VERSION/configure" --prefix="$WORK/out-$arch" "${OPTIONS[@]}" "$@" > configure.log || { tail -40 configure.log; exit 1; }
  make -j"$(sysctl -n hw.ncpu)" > make.log 2>&1 || { tail -60 make.log; exit 1; }
  cp ffmpeg "$WORK/ffmpeg-$arch"
  cd ..
}
build arm64 --arch=arm64 --extra-cflags="-arch arm64 -mmacosx-version-min=12.0" --extra-ldflags="-arch arm64 -mmacosx-version-min=12.0"
build x86_64 --arch=x86_64 --enable-cross-compile --target-os=darwin --cc="clang -arch x86_64" \
  --extra-cflags="-arch x86_64 -mmacosx-version-min=12.0" --extra-ldflags="-arch x86_64 -mmacosx-version-min=12.0"
lipo -create -output "$OUT/ffmpeg" "$WORK/ffmpeg-arm64" "$WORK/ffmpeg-x86_64"
chmod +x "$OUT/ffmpeg"
cp "ffmpeg-$VERSION/COPYING.LGPLv2.1" "$OUT/COPYING.LGPLv2.1"
cat > "$OUT/README.txt" <<TXT
FFmpeg $VERSION (https://ffmpeg.org), licensed under the GNU LGPL version 2.1 or later (COPYING.LGPLv2.1).
Noor runs it as a separate program to render stories. Source: https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz
Built with: ${OPTIONS[*]} (arm64 and x86_64, joined with lipo)
TXT
"$OUT/ffmpeg" -hide_banner -version | head -1
"$OUT/ffmpeg" -hide_banner -encoders | grep -E 'videotoolbox|aac ' || true
lipo -info "$OUT/ffmpeg"
