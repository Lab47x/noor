#!/usr/bin/env bash
# Fetches the FFmpeg that the Windows app ships: BtbN's LGPL build (no x264 or other GPL parts), which encodes
# H.264 with Windows' own Media Foundation encoder. Output: vendor/ffmpeg/ffmpeg.exe and its licence.
# Usage (Git Bash): scripts/ffmpeg/fetch-windows.sh
set -euo pipefail
VERSION="${FFMPEG_VERSION:-8.1}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/vendor/ffmpeg"
WORK="${RUNNER_TEMP:-/tmp}/ffmpeg-fetch"
NAME="ffmpeg-n$VERSION-latest-win64-lgpl-$VERSION"
mkdir -p "$WORK" "$OUT"
curl -fsSL "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/$NAME.zip" -o "$WORK/$NAME.zip"
unzip -q -o "$WORK/$NAME.zip" -d "$WORK"
cp "$WORK/$NAME/bin/ffmpeg.exe" "$OUT/ffmpeg.exe"
cp "$WORK/$NAME/LICENSE.txt" "$OUT/LICENSE.txt" 2>/dev/null || true
cat > "$OUT/README.txt" <<TXT
FFmpeg $VERSION (https://ffmpeg.org), LGPL build by https://github.com/BtbN/FFmpeg-Builds ($NAME),
licensed under the GNU LGPL version 2.1 or later (LICENSE.txt). Noor runs it as a separate program to render
stories. Source: https://ffmpeg.org/releases/ and the build scripts at https://github.com/BtbN/FFmpeg-Builds
TXT
"$OUT/ffmpeg.exe" -hide_banner -version | head -1
"$OUT/ffmpeg.exe" -hide_banner -encoders | grep -E 'h264_mf|openh264|aac ' || true
