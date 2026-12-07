# Shared by build-macos.sh and build-windows.sh (sourced, not run): the FFmpeg release both apps ship, and a
# download step that refuses the source unless FFmpeg's release signing key signed it.
#
# The key comes from ffmpeg.org, but it is trusted only when its fingerprint is the one pinned below (published at
# https://ffmpeg.org/download.html). A changed tarball, signature or key therefore stops the build before anything is
# compiled. To move to a newer release, change VERSION; the signature check covers it with no other change.
VERSION="${FFMPEG_VERSION:-8.1.4}"
FFMPEG_KEY_FPR="FCF986EA15E6E293A5644F10B4322F04D67658D8"

# fetch_source WORKDIR: downloads, verifies and unpacks ffmpeg-$VERSION into WORKDIR/ffmpeg-$VERSION.
fetch_source() {
  local work="$1" tarball="ffmpeg-$VERSION.tar.xz"
  local url="https://ffmpeg.org/releases/$tarball"
  mkdir -p "$work"
  curl -fsSL --retry 3 "$url" -o "$work/$tarball"
  curl -fsSL --retry 3 "$url.asc" -o "$work/$tarball.asc"
  curl -fsSL --retry 3 "https://ffmpeg.org/ffmpeg-devel.asc" -o "$work/ffmpeg-devel.asc"

  local home status
  home="$(mktemp -d)"
  gpg --homedir "$home" --batch --quiet --import "$work/ffmpeg-devel.asc" 2>/dev/null || true
  status="$(gpg --homedir "$home" --batch --status-fd 1 --verify "$work/$tarball.asc" "$work/$tarball" 2>/dev/null || true)"
  gpgconf --homedir "$home" --kill all 2>/dev/null || true
  rm -rf "$home"
  # VALIDSIG <signing key fingerprint> ... <primary key fingerprint>: only a good signature by the pinned key passes.
  if ! printf '%s\n' "$status" | awk -v fpr="$FFMPEG_KEY_FPR" \
      '$1 == "[GNUPG:]" && $2 == "VALIDSIG" && ($3 == fpr || $NF == fpr) { ok = 1 } END { exit !ok }'; then
    echo "Not building: $tarball is not signed by FFmpeg's release signing key $FFMPEG_KEY_FPR." >&2
    printf '%s\n' "$status" >&2
    return 1
  fi
  echo "Verified $tarball: signed by FFmpeg's release signing key $FFMPEG_KEY_FPR"
  (cd "$work" && { sha256sum "$tarball" 2>/dev/null || shasum -a 256 "$tarball"; })

  rm -rf "$work/ffmpeg-$VERSION"
  tar -xf "$work/$tarball" -C "$work"
}
