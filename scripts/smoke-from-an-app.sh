#!/bin/bash
# A session host opened from Finder, such as booster, has the PATH of an app,
# asks the login shell for its environment once, and gives that to kalfa and to
# the sessions. The profile gets the line that `kalfa setup link` prints, and
# Node's folder, as a package manager adds it.
#
#   HOME=<a scratch folder> scripts/smoke-from-an-app.sh <node>     from the root of a built checkout
set -euo pipefail
node=$1
real_home=$(eval echo "~$(id -un)")
if [ "$(cd "$HOME" && pwd -P)" = "$(cd "$real_home" && pwd -P)" ]; then
	echo 'smoke-from-an-app: HOME is the real home, whose profile and links this would change' >&2
	exit 1
fi
app_path=/usr/bin:/bin:/usr/sbin:/sbin
linked=$(PATH=$app_path "$node" dist/kalfa.mjs setup link)
echo "$linked"
grep -o 'export PATH="[^"]*"' <<<"$linked" >>"$HOME/.zprofile"
echo "export PATH=\"${node%/*}:\$PATH\"" >>"$HOME/.zprofile"
found=$(env -i HOME="$HOME" USER="$USER" SHELL=/bin/zsh TMPDIR="$TMPDIR" PATH=$app_path \
	/bin/zsh -l -i -c 'command -v kalfa node && kalfa setup doctor --smoke')
echo "$found"
grep -qxF "$HOME/.local/bin/kalfa" <<<"$found"
grep -qxF "$node" <<<"$found"
