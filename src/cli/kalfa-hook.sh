#!/usr/bin/env bash
# kalfa-hook <harness> <event>: the fast path in front of `kalfa setup hook`. A hook
# fires on every tool call, so Node starts only when a handler can run here:
# the Core or a core Module handles the event (some only for a payload that
# matches its filter, which is built in too), or the event table lists it and the payload
# matches the table's filter for it, if it has one, or the session's context is
# at least the table's size for it (read by the Adapter's probe).
# The table: in a repository with kalfa.yaml, its own (the machine's Modules
# and the project's); elsewhere the machine's, which is there without machine
# settings too, since some Modules are on by default. A missing table, or one older than a file it is made
# from, starts Node, and Node writes it again (`-nt` compares whole seconds in
# bash 3.2, the bash of macOS; isTableFresh in core/fast-path.ts does too). The session's wake marker for
# the event (.kalfa/wake/<event>.<session>, set by a handler) starts Node once;
# the Dispatcher removes it. The Adapter's probe reads the session id; when it
# cannot (no jq, a harness without session ids), any marker for the event
# starts Node, and Node takes the right one. A prompt also starts Node while a
# result waits for this booster session, or for the Agent of this main session
# (core/waiting-results.ts): the file names alone say so, so a prompt with
# nothing waiting costs one look at a small folder and no process.
# A turn's end is for work that nobody waits for (the sync Module), and the
# harness waits for a hook and for whatever holds its output. So Node runs apart
# there: without the hook's input and output, and in a process group of its own,
# which goes on when the harness or its terminal ends. `set -m` gives it that
# group, since macOS has no setsid.
# On a machine that syncs, a prompt that the Operator typed makes this the
# machine in use (ADR 0004; modules/sync/machines.ts): its time is the time of one small file,
# which is written here, without Node and without a process. kalfa makes the
# file where it syncs, so elsewhere a prompt costs one look for it.
set -u
harness=${1:-}
event=${2:-}
input=$(cat)
# Not `dirname`: each process counts in a hook this frequent.
here=$(readlink -f "${BASH_SOURCE[0]}")
here=${here%/*}
# Not `printf | exec node`: in a pipeline exec runs in a subshell, and the
# shim would go on and could start Node a second time.
run() {
	if [[ $event == turn.end ]]; then
		set -m
		start "$@" > /dev/null 2>&1 &
		exit 0
	fi
	start "$@"
}
start() { exec "$here/kalfa-node" "$here/kalfa.mjs" setup hook "$@" < <(printf '%s' "$input"); }

probe() {
	local probe=$here/adapters/$harness/context-probe
	[[ -x $probe ]] && "$probe" "$1" <<< "$input" 2> /dev/null
}
woken() {
	local wakes=$root/.kalfa/wake marker session
	for marker in "$wakes/$event" "$wakes/$event".*; do
		[[ -e $marker ]] || continue
		session=$(probe session)
		[[ -z $session || -e $wakes/$event.${session//[^A-Za-z0-9_-]/_} ]]
		return
	done
	return 1
}

result_waits() {
	[[ $event == prompt.submit && -n ${BOOSTER_SESSION_ID:-} ]] || return 1
	local results=${XDG_CACHE_HOME:-$HOME/.cache}/kalfa/results file
	for file in "$results"/*.booster-"${BOOSTER_SESSION_ID//[^A-Za-z0-9_-]/_}".*; do [[ -e $file ]] && return; done
	[[ ${KALFA_AGENT_ROLE:-} == main && -n ${KALFA_AGENT:-} ]] || return 1
	for file in "$results/$KALFA_AGENT".*; do [[ -e $file ]] && return; done
	return 1
}

typed=${XDG_DATA_HOME:-$HOME/.local/share}/kalfa/memory-shared.sync/typed
# Which prompts nobody typed: core/typed-prompt.ts. Its text in quotes would be no pattern.
untyped='@UNTYPED_PROMPT@'
[[ $event == prompt.submit && -e $typed && ! $input =~ $untyped ]] && echo 2> /dev/null > "$typed"

case " @CORE_EVENTS@ " in *" $event "*) run "$@" ;; esac
# The events that the core Modules handle only for some payloads: lines of an event table, in quotes as above.
tab=$'\t'
core_filters=$'\n''@CORE_FILTERS@'
if [[ $core_filters == *$'\n'"$event$tab"* ]]; then
	filter=${core_filters#*$'\n'"$event$tab"}
	filter=${filter%%$'\n'*}
	[[ $input =~ $filter ]] && run "$@"
fi
config=${XDG_CONFIG_HOME:-$HOME/.config}/kalfa/config.yaml
root=$PWD
until [[ -e $root/.git || $root == / ]]; do
	root=${root%/*}
	root=${root:-/}
done
[[ -e $root/.git ]] && woken && run "$@"
result_waits && run "$@"
if [[ -e $root/.git && -f $root/kalfa.yaml ]]; then
	table=$root/.kalfa/events
	[[ $table -nt $root/kalfa.yaml ]] || run "$@"
else
	table=${XDG_CACHE_HOME:-$HOME/.cache}/kalfa/events
	[[ -f $table ]] || run "$@"
fi
[[ ! -f $config || $table -nt $config ]] || run "$@"
# The probe prints the context size, 0 when no Module acts on this session
# (a subagent), or nothing when it cannot tell; then Node decides.
context_from() {
	local size
	size=$(probe size)
	[[ -z $size ]] || ((size >= $1))
}
while IFS= read -r line; do
	[[ $line == "$event" ]] && run "$@"
	[[ $line == "$event$tab"* ]] || continue
	rest=${line#*"$tab"}
	filter=${rest%%"$tab"*}
	[[ -n $filter && $input =~ $filter ]] && run "$@"
	[[ $rest == *"$tab"* ]] && context_from "${rest#*"$tab"}" && run "$@"
	exit 0
done < "$table"
exit 0
