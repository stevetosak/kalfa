#!/bin/sh
# kalfa-node <arguments>: the Node that kalfa's hooks run, for the hook shim and
# the agent's git hooks. KALFA_NODE names it, else it is the one on PATH. A
# harness that an app started has the system's PATH, which on macOS has no Node:
# then it is the one `kalfa setup install` recorded (src/core/hook-node.ts).
node=${KALFA_NODE:-node}
if [ -z "${KALFA_NODE:-}" ] && ! command -v node > /dev/null; then
	record=${XDG_CONFIG_HOME:-$HOME/.config}/kalfa/node
	if [ -f "$record" ]; then
		while read -r known; do
			[ -x "$known" ] && node=$known && break
		done < "$record"
	fi
	if [ "$node" = node ]; then
		echo "kalfa: no Node for this hook: PATH has none ($PATH), and $record names none that is there. Run kalfa setup install in a shell that finds node." >&2
		exit 127
	fi
fi
exec "$node" "$@"
