#!/usr/bin/env bash
# Installs Music for the current user: the app, an entry in the app menu and the icon. No sudo.
# After that Music keeps itself up to date.
#   curl -fsSL https://raw.githubusercontent.com/stephankirchhoff/music/main/install.sh | bash
#   bash install.sh Music-x86_64.AppImage     install a file you already have
#   bash install.sh --remove                  take the app off again (music, tags and settings stay)
set -euo pipefail

main() {
  local id=com.stephankirchhoff.music from=https://github.com/stephankirchhoff/music/releases/latest/download
  local data="${XDG_DATA_HOME:-$HOME/.local/share}"
  local app="$data/music-app" entry="$data/applications/$id.desktop" icons="$data/icons/hicolor"

  [ -z "${SUDO_USER:-}" ] || stop "Please run this without sudo. Music is installed for your own user."
  # -x compares the whole name, so other programs with "music" in it are left alone
  if pgrep -u "$(id -u)" -x music >/dev/null 2>&1; then stop "Music is open. Please close it first, then run this again."; fi

  if [ "${1:-}" = "--remove" ]; then
    rm -rf "$app"; rm -f "$entry" "$icons/scalable/apps/$id.svg"
    refresh "$data"
    say "Music is removed. Your music, tags and settings were not touched."
    return
  fi

  [ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ] || stop "Music is built for Linux on 64-bit Intel and AMD computers."
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
  if [ -n "${1:-}" ]; then
    [ -f "$1" ] || stop "There is no file called $1."
    cp "$1" "$tmp/Music.AppImage"
  else
    say "Downloading the latest version"
    curl -fsSL "$from/latest-linux.yml" -o "$tmp/latest.yml" || stop "The download did not work. Check your internet connection and run this again. Nothing was changed."
    curl -fL --progress-bar "$from/Music-x86_64.AppImage" -o "$tmp/Music.AppImage" || stop "The download did not finish. Run this again. Nothing was changed."
    local want got
    want=$(sed -n 's/^sha512: *//p' "$tmp/latest.yml" | head -n 1)
    got=$(printf "$(sha512sum "$tmp/Music.AppImage" | cut -c1-128 | sed 's/../\\x&/g')" | base64 -w 0)
    if [ -z "$want" ] || [ "$want" != "$got" ]; then stop "The downloaded file is damaged. Run this again. Nothing was changed."; fi
  fi

  mkdir -p "$app" "$data/applications" "$icons/scalable/apps"
  chmod 755 "$tmp/Music.AppImage"
  cp "$tmp/Music.AppImage" "$app/Music.AppImage.new"
  mv -f "$app/Music.AppImage.new" "$app/Music.AppImage"
  cat > "$icons/scalable/apps/$id.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
  <rect x="2" y="2" width="44" height="44" rx="12" fill="#1e1633"/>
  <g transform="translate(11.4 11.4) scale(1.05)" fill="none" stroke="#a384f0" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 18V5l12-3v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="15" r="3"/>
  </g>
</svg>
SVG
  cat > "$entry" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Music
GenericName=Music Player
Comment=Music, podcasts and audiobooks
Exec="$app/Music.AppImage"
Icon=$id
Terminal=false
Categories=AudioVideo;Audio;Player;
Keywords=music;player;podcast;audiobook;mp3;flac;sync;
StartupNotify=true
StartupWMClass=$id
DESKTOP

  refresh "$data"

  say "Music is installed. Open it from your app menu. Updates arrive by themselves."
  local missing=() t
  for t in cdparanoia flac; do command -v "$t" >/dev/null || missing+=("$t"); done
  if [ ${#missing[@]} -gt 0 ]; then echo "Only for ripping CDs you also need: ${missing[*]}"; fi
}
say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }
refresh() {
  if command -v update-desktop-database >/dev/null; then update-desktop-database "$1/applications" 2>/dev/null || true; fi
  if command -v kbuildsycoca6 >/dev/null; then kbuildsycoca6 >/dev/null 2>&1 || true; fi
}
main "$@"
