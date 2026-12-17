#!/bin/sh
# Builds dist/opencode-claude-voice_<version>_amd64.deb from the repository.
# usage: packaging/build-deb.sh <version>     (run from the repository root, after building bin/rec)
set -eu

version="${1:?usage: packaging/build-deb.sh <version>}"
name=opencode-claude-voice
root="$(pwd)"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

[ -x "$root/bin/rec" ] || { echo "bin/rec is missing: build it first (gcc -O2 -o bin/rec src/rec-linux.c -lasound)" >&2; exit 1; }

lib="$stage/usr/lib/$name"
install -d "$lib/lib" "$lib/bin" "$stage/usr/bin" "$stage/usr/share/doc/$name" "$stage/DEBIAN"
install -m 644 "$root/tui.js" "$root/package.json" "$lib/"
install -m 644 "$root"/lib/*.js "$lib/lib/"
install -m 755 "$root/bin/rec" "$lib/bin/rec"
install -m 755 "$root/packaging/$name" "$stage/usr/bin/$name"
install -m 644 "$root/README.md" "$stage/usr/share/doc/$name/README.md"

size="$(du -sk "$stage/usr" | cut -f1)"
cat > "$stage/DEBIAN/control" <<EOF
Package: $name
Version: $version
Section: utils
Priority: optional
Architecture: amd64
Depends: libc6, libasound2t64 | libasound2, python3
Recommends: libasound2-plugins
Installed-Size: $size
Maintainer: tkirkland <18052612+tkirkland@users.noreply.github.com>
Homepage: https://github.com/tkirkland/opencode-claude-voice
Description: Voice dictation for the OpenCode terminal UI
 Hold the spacebar in the OpenCode prompt to dictate. Audio is transcribed by
 the speech service Claude Code uses, with the claude.ai login Claude Code
 keeps on the machine. Unofficial; needs OpenCode 2.x and Claude Code.
 .
 After installing, each user runs "opencode-claude-voice enable" once.
EOF

cat > "$stage/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
if [ "$1" = "configure" ] && [ -z "$2" ]; then
  echo "opencode-claude-voice: run 'opencode-claude-voice enable' as each user who wants it, then restart OpenCode."
fi
EOF
chmod 755 "$stage/DEBIAN/postinst"

mkdir -p "$root/dist"
out="$root/dist/${name}_${version}_amd64.deb"
dpkg-deb --build --root-owner-group "$stage" "$out" >/dev/null
echo "$out"
