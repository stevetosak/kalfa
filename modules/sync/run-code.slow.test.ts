// The unfinished code that `kalfa sync run` sends (ADR 0004): with --code also of
// a checkout where no turn ended, such as one that a person edits in, and what
// the quick look before it must not miss (glance.ts).
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import type { SyncStateJson } from '../../src/cli/json.ts';
import { captureIo, tempDir } from '../../test/helpers.ts';
import { putRecord } from '../../test/task-fixtures.ts';
import { commit, git } from './bundle-fixtures.ts';
import { type CheckoutState, noteTurn, storedCheckouts } from './checkout-store.ts';
import { type Place, twoPlaces } from './code-fixtures.ts';
import { codeThere } from './code-words.ts';
import { githubToken } from './made-up-secrets.ts';
import { glanceAt } from './glance.ts';
import { lookAtCheckouts } from './look.ts';
import { run, state } from './run-command.ts';
import { refusedRead } from './sync-fixtures.ts';
import { syncView } from './view.ts';

// The session host of the machine that runs the tests is not asked.
const bin = tempDir();
writeFileSync(join(bin, 'booster'), "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

async function says(command: typeof run, { env, app }: Place, ...args: string[]): Promise<string> {
	const io = captureIo(tempDir(), env);
	assert.equal(await command(args, io, { threadsOf: () => [], outsideOf: () => [], sharedCheckouts: () => [app], writeRules: () => [], hostOf: () => undefined, ask: refusedRead }), 0);
	assert.deepEqual(io.stderr, []);
	return io.stdout.join('\n');
}
const runs = async (place: Place, ...args: string[]): Promise<SyncStateJson> => JSON.parse(await says(run, place, ...args, '--json'));
const stateOf = async (place: Place): Promise<SyncStateJson> => JSON.parse(await says(state, place, '--json'));

/** The unfinished code that the machine hears of, by its branch. */
const heard = ({ env }: Place) => codeThere(env).map(({ bundle }) => bundle!.branch).sort();
const stateIn = ({ home }: Place, path: string): CheckoutState | undefined => storedCheckouts(home).find((checkout) => checkout.path === path)?.state;

test('code that was edited by hand where no turn ended arrives with --code, and without it not', async () => {
	const { one, two } = await twoPlaces();
	const [x, y] = [one.worktree('feat/x'), one.worktree('feat/y')];
	writeFileSync(join(x, 'a.txt'), 'by hand\n');
	commit(y, { 'b.txt': 'a commit by hand\n' }, 'by hand');
	assert.equal((await runs(one)).state, 'in-step');
	await runs(two);
	assert.deepEqual(heard(two), []);
	await runs(one, '--code');
	await runs(two);
	assert.deepEqual(heard(two), ['feat/x', 'feat/y']);

	// From here on they are known as unfinished, so each run takes what changes in them.
	const before = stateIn(one, x)!.has;
	writeFileSync(join(x, 'a.txt'), 'By hand\n');
	await runs(one);
	assert.notDeepEqual(stateIn(one, x)!.has, before);
	git(y, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/y');
	git(y, 'fetch', '-q', 'origin');
	await runs(one);
	await runs(two);
	assert.deepEqual(heard(two), ['feat/x']);
});

test('a checkout that nobody touched is not looked at in full again, and a change of any kind is seen', async () => {
	const { one } = await twoPlaces();
	const tree = one.worktree('feat/x');
	const path = join(tree, 'a.txt');
	const mark = async () => (await glanceAt(tree))!.mark;
	const seen = new Set<string>();
	const isNew = async (what: string) => {
		const now = await mark();
		assert.ok(!seen.has(now), what);
		seen.add(now);
		assert.equal(await mark(), now, `${what}: it stays while nothing changes`);
	};
	assert.equal((await glanceAt(tree))!.isFinished, true);
	await isNew('nothing unfinished');
	writeFileSync(path, 'One\ntwo\nthree\n');
	assert.equal((await glanceAt(tree))!.isFinished, false);
	await isNew('an edit');
	const { atime, mtime } = statSync(path);
	writeFileSync(path, 'Two\ntwo\nthree\n');
	utimesSync(path, atime, mtime);
	await isNew('an edit of the same size, with the time put back');
	git(tree, 'add', 'a.txt');
	await isNew('a staged file');
	writeFileSync(join(tree, 'new.txt'), 'new\n');
	await isNew('a file that git does not know');
	commit(tree, { 'b.txt': 'b2\n' }, 'more');
	await isNew('a commit');
	rmSync(join(tree, 'b.txt'));
	await isNew('a file that is gone');
	git(tree, 'checkout', '-q', '--', 'b.txt');
	git(tree, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/x');
	git(tree, 'fetch', '-q', 'origin');
	await isNew('all of it on origin');

	await runs(one, '--code');
	const first = stateIn(one, tree)!;
	assert.equal(first.code, 'done');
	writeFileSync(path, 'More\n');
	await runs(one, '--code');
	const { mark: marked, has } = stateIn(one, tree)!;
	assert.ok(marked && has);
	const dir = storedCheckouts(one.home).find((checkout) => checkout.path === tree)!.dir;
	const written = statSync(join(dir, 'checkout.json')).mtimeMs;
	await runs(one, '--code');
	assert.equal(statSync(join(dir, 'checkout.json')).mtimeMs, written, 'no full look');
	// A bundle that is gone is made again.
	renameSync(join(dir, 'code.bundle'), join(dir, 'gone'));
	rmSync(join(dir, 'bundle.yaml'));
	await runs(one, '--code');
	assert.deepEqual([stateIn(one, tree)!.has, readFileSync(join(dir, 'code.bundle')).length > 0], [has, true]);
});

test('without the time for a look the code counts as the last look found it, and the turn waits for the next send', async () => {
	const { one } = await twoPlaces();
	const [known, fresh] = [one.worktree('feat/known'), one.worktree('feat/fresh')];
	appendFileSync(join(known, 'a.txt'), 'more\n');
	await runs(one, '--code');
	const before = stateIn(one, known)!;
	appendFileSync(join(known, 'a.txt'), 'and more\n');
	appendFileSync(join(fresh, 'a.txt'), 'more\n');
	for (const path of [known, fresh]) noteTurn(one.home, path);
	const looks = (until?: number) => lookAtCheckouts(one.home, one.env, [], { until });
	assert.deepEqual((await looks(Date.now() + 100)).map(({ manifest }) => [manifest!.branch, manifest!.edits]), [['feat/known', before.has!.edits]]);
	assert.deepEqual(storedCheckouts(one.home).filter(({ hasTurn }) => hasTurn).map(({ path }) => path).sort(), [fresh, known].sort());
	assert.deepEqual((await looks()).map(({ manifest }) => manifest!.branch).sort(), ['feat/fresh', 'feat/known']);
	assert.notDeepEqual(stateIn(one, known)!.has, before.has);
});

test('code that cannot go out is in the document with its reason, in the words of a session start, until it goes or its checkout is gone', async () => {
	const { one, two } = await twoPlaces();
	const [secret, loose, gone, fine] = ['feat/secret', 'feat/loose', 'feat/gone', 'feat/fine'].map((branch) => one.worktree(branch)) as [string, string, string, string];
	const token = githubToken();
	writeFileSync(join(secret, 'a.txt'), `one\n${token}\n`);
	putRecord(secret, { id: 'the-task', header: { schema: 1, goal: 'A goal', status: 'open', started: '2026-12-20', branch: 'feat/secret' }, sections: [] }, one.env);
	git(loose, 'checkout', '-q', '--detach');
	for (const path of [loose, gone, fine]) appendFileSync(join(path, 'a.txt'), 'more\n');
	git(gone, 'checkout', '-q', '--detach');
	assert.deepEqual((await runs(one))['code-held'], [], 'nobody has looked there yet');

	const { state: standing, block, 'code-held': held } = await runs(one, '--code');
	assert.deepEqual([standing, block], ['in-step', undefined]);
	const project = 'github.com/o/app';
	const ofSecret = { project, path: secret, branch: 'feat/secret', task: 'the-task', reason: 'the secret scan stopped it: a.txt:2 (github)' };
	const ofLoose = { project, path: loose, reason: 'it is on no branch' };
	const byPath = (list: SyncStateJson['code-held']) => [...list!].sort((a, b) => a.path.localeCompare(b.path));
	assert.deepEqual(byPath(held), byPath([ofSecret, ofLoose, { ...ofLoose, path: gone }]));
	assert.deepEqual((await stateOf(one))['code-held'], held);
	const text = await says(state, one);
	for (const line of syncView(one.env).held!) assert.ok(text.includes(line), line);
	assert.equal(text.split('\n').length, 1 + held!.length);
	assert.ok(![text, JSON.stringify(held)].some((said) => said.includes(token)));
	assert.deepEqual((await runs(two))['code-held'], [], 'the others hear of it by themselves');

	git(one.app, 'worktree', 'remove', '--force', gone);
	assert.deepEqual(byPath((await stateOf(one))['code-held']), byPath([ofSecret, ofLoose]), 'at once, without a look');
	mkdirSync(gone);
	assert.equal((await stateOf(one))['code-held']!.length, 2, 'a folder is no checkout');
	writeFileSync(join(secret, 'a.txt'), 'one\n');
	git(loose, 'checkout', '-q', '--', 'a.txt');
	assert.deepEqual((await runs(one))['code-held'], [], 'each run looks again at what it holds');
	await runs(two);
	assert.deepEqual(heard(two), ['feat/fine', 'feat/secret']);
});
