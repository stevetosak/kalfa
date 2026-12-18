// A `kalfa sync pickup` that is killed, at each command of git that changes the
// checkout or its repository for good: the same command again finishes it, and nothing of the first run is left. git is a
// program in front of the real one that ends kalfa before one of its commands,
// or in the middle of one that writes files.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { commit, git, statusOf, write } from './bundle-fixtures.ts';
import { type Place, twoPlaces } from './code-fixtures.ts';
import { moveIn } from './pickup-note.ts';
import { makingPath, pickupDir } from './sync-folder.ts';

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

/** kalfa, with its own id where the git in front finds it; it starts no send. */
const PICKUP = `
import { pickup } from ${JSON.stringify(new URL('./pickup.ts', import.meta.url).href)};
const [main, ...args] = process.argv.slice(1);
const io = { cwd: main, env: process.env, out: console.log, err: console.error };
const deps = { threadsOf: () => [], outsideOf: () => [], sharedCheckouts: () => [main], writeRules: () => [], hostOf: () => undefined, startSend: () => {} };
await pickup(args, io, deps);
`;

/**
 * Counts the commands that kalfa runs itself and that change more than the
 * objects of git and the index of a moment. At the one that
 * "at" names it ends kalfa: before it, or while the filter of z.txt runs in it.
 */
const GIT = `#!/bin/sh
real=$(cat "$KALFA_TEST_KILL/git")
[ "$PPID" = "$(cat "$KALFA_TEST_KILL/pid")" ] || exec "$real" "$@"
case "$* $GIT_INDEX_FILE" in
	*"worktree add "*) word=worktree ;;
	*"checkout-index "*) word=checkout-index ;;
	*"update-ref "*) word=update-ref ;;
	*"read-tree "*index.kalfa | *"reset "*index.kalfa | *"update-index "*index.kalfa) word=index ;;
	*) exec "$real" "$@" ;;
esac
echo "$word" >> "$KALFA_TEST_KILL/calls"
at=$(wc -l < "$KALFA_TEST_KILL/calls")
if [ "$((at))" = "$(cat "$KALFA_TEST_KILL/at")" ]; then
	if [ "$(cat "$KALFA_TEST_KILL/mode")" = within ]; then exec "$real" -c "filter.stop.smudge=$KALFA_TEST_KILL/stop" "$@"; fi
	kill -9 "$PPID"
	exit 1
fi
exec "$real" "$@"
`;

/** The filter: it ends kalfa, then each git below it. */
const STOP = `#!/bin/sh
top=$(cat "$KALFA_TEST_KILL/pid")
all=
pid=$PPID
while [ "$pid" != "$top" ] && [ "$pid" -gt 1 ]; do all="$all $pid"; pid=$(ps -o ppid= -p "$pid" | tr -d ' '); done
kill -9 "$top" $all
`;

interface Kill {
	/** The command of git, counted from 1; 0 for none. */
	at: number;
	mode: 'before' | 'within';
}

/** Runs `kalfa sync pickup feat/x` on machines that stay as they are for each run. */
function killer(root: string, { env, app }: Place) {
	const dir = join(root, 'kill');
	const bin = join(dir, 'bin');
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(dir, 'git'), execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim());
	writeFileSync(join(bin, 'git'), GIT, { mode: 0o755 });
	writeFileSync(join(dir, 'stop'), STOP, { mode: 0o755 });
	const copy = join(root, 'as-before');
	cpSync(env.HOME!, copy, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
	return {
		run({ at, mode }: Kill = { at: 0, mode: 'before' }) {
			for (const [name, text] of Object.entries({ at: `${at}\n`, mode: `${mode}\n`, calls: '' })) writeFileSync(join(dir, name), text);
			const { signal, status, stdout, stderr } = spawnSync('sh', ['-c', 'echo $$ > "$KALFA_TEST_KILL/pid"; exec "$@"', 'sh', process.execPath, '--input-type=module', '-e', PICKUP, app, 'feat/x'], {
				// The machine's own environment alone: what runs the tests can name another place for the settings.
				env: { ...env, PATH: `${bin}${delimiter}${process.env.PATH}`, KALFA_TEST_KILL: dir },
				encoding: 'utf8',
			});
			return { killed: signal === 'SIGKILL', status, stdout, stderr, calls: readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean) };
		},
		/** The machine as it was before the first run. */
		back() {
			rmSync(env.HOME!, { recursive: true, force: true });
			cpSync(copy, env.HOME!, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
		},
	};
}

/** Kills the pickup at each command that writes, and looks at what the same command makes of it. */
function killsEverywhere(root: string, place: Place, holds: (after: string) => void): void {
	const { run, back } = killer(root, place);
	const whole = run();
	assert.deepEqual([whole.status, whole.stderr], [0, '']);
	holds('a run that nothing stopped');
	// The index is made beside the one that is there, so what is between the first and the last step of it is one case.
	const isBetween = (word: string, at: number) => word === 'index' && at !== whole.calls.indexOf('index') && at !== whole.calls.lastIndexOf('index');
	const kills = whole.calls.flatMap((word, at): (Kill & { word: string })[] => isBetween(word, at) ? [] : [{ at: at + 1, mode: 'before', word }, ...(['worktree', 'checkout-index'].includes(word) ? [{ at: at + 1, mode: 'within', word } as const] : [])]);
	assert.deepEqual(new Set(whole.calls).size, whole.calls.includes('worktree') ? 4 : 3, whole.calls.join(' '));
	let within = 0;
	for (const { word, ...kill } of kills) {
		back();
		const what = `killed ${kill.mode} git ${word}, command ${kill.at}`;
		const first = run(kill);
		// A command that writes no z.txt has no middle that the filter sees.
		if (kill.mode === 'within' && !first.killed) continue;
		if (kill.mode === 'within') within++;
		assert.ok(first.killed, `${what}: ${first.stderr}`);
		const again = run();
		assert.deepEqual([again.status, again.stderr], [0, ''], what);
		holds(what);
	}
	assert.ok(within > 0, 'one was killed while it wrote files');
}

/** Nothing of a run is left in the folder of the sync or in the checkout. */
function checkClean({ home }: Place, root: string, what: string): void {
	const gitDir = git(root, 'rev-parse', '--absolute-git-dir');
	assert.equal(moveIn(gitDir, { branch: 'feat/x', head: git(root, 'rev-parse', 'HEAD') }), undefined, what);
	assert.deepEqual([makingPath(home), pickupDir(home), join(gitDir, 'index.lock'), join(gitDir, 'index.kalfa'), join(gitDir, 'locked')].filter(existsSync), [], what);
}

const FILES = { '.gitattributes': 'z.txt filter=stop\n', 'z.txt': 'z\n' };

/** A machine with commits and edits on `feat/x`, all of it sent. */
async function started(place: Place): Promise<string> {
	const tree = place.worktree('feat/x');
	commit(tree, { 'a.txt': 'first\n', 'made/c.txt': 'c\n' });
	git(tree, 'rm', '-q', '--cached', 'b.txt');
	rmSync(join(tree, 'b.txt'));
	write(tree, { 'new.txt': 'new\n', 'z.txt': 'edited\n' });
	git(tree, 'add', 'new.txt');
	assert.equal((await place.turn(tree)).outcome, 'sent');
	return tree;
}

test('a pickup into a new worktree that is killed at any command is finished by the same one', async () => {
	const { root, one, two } = await twoPlaces(FILES);
	const from = await started(one);
	await two.synced();
	const tree = join(dirname(two.app), 'app.worktrees', 'feat-x');
	killsEverywhere(root, two, (what) => {
		assert.equal(git(tree, 'rev-parse', 'HEAD'), git(from, 'rev-parse', 'HEAD'), what);
		assert.deepEqual(['a.txt', 'new.txt', 'z.txt', 'made/c.txt'].map((path) => read(tree, path)), ['first\n', 'new\n', 'edited\n', 'c\n'], what);
		assert.ok(!existsSync(join(tree, 'b.txt')), what);
		assert.deepEqual(statusOf(tree).sort(), [' A new.txt', ' D b.txt', ' M z.txt'], what);
		checkClean(two, tree, what);
	});
});

test('a pickup that takes the work back is finished by the same command too, and what was there before is kept', async () => {
	const { root, one, two } = await twoPlaces(FILES);
	const first = await started(one);
	await two.synced();
	assert.equal(killer(join(root, 'there'), two).run().status, 0);
	const there = join(dirname(two.app), 'app.worktrees', 'feat-x');
	commit(there, { 'a.txt': 'second\n' });
	write(there, { 'new.txt': 'changed there\n', 'z.txt': 'edited there\n' });
	assert.equal((await two.turn(there)).outcome, 'sent');
	await one.synced();
	killsEverywhere(root, one, (what) => {
		assert.equal(git(first, 'rev-parse', 'HEAD'), git(there, 'rev-parse', 'HEAD'), what);
		assert.deepEqual(['a.txt', 'new.txt', 'z.txt'].map((path) => read(first, path)), ['second\n', 'changed there\n', 'edited there\n'], what);
		checkClean(one, first, what);
		const kept = git(one.app, 'for-each-ref', '--format=%(refname)', 'refs/kalfa/kept').split('\n').filter(Boolean);
		assert.ok(kept.length >= 1, what);
		for (const ref of kept) assert.deepEqual(['a.txt', 'new.txt', 'z.txt'].map((path) => git(one.app, 'show', `${ref}:${path}`)), ['first', 'new', 'edited'], what);
	});
});
