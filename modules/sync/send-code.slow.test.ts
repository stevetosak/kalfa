// The unfinished code that a machine sends at the end of a turn (ADR 0004): one
// Code bundle for each checkout, in a ref that replaces itself, with its manifest
// beside what the machine says of itself; what stops one; and that nothing of a
// Local project is in any object that reaches the remote.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { putRecord } from '../../test/task-fixtures.ts';
import { commit, git, stateOf, write } from './bundle-fixtures.ts';
import { checkoutId, noteTurn, storedCheckouts } from './checkout-store.ts';
import { cloneAs, everyObject, originWith, type Place, twoPlaces } from './code-fixtures.ts';
import { forgetMachine, sendMachine } from './machine-ref.ts';
import { CODE, machinesOf, MACHINES } from './machines.ts';
import { githubToken } from './made-up-secrets.ts';
import { noteState, sentDir } from './sync-folder.ts';

/** A word that only the Local side has. */
const LOCAL = 'quokka';

const refsOf = (bare: string, prefix = CODE) => git(bare, 'for-each-ref', '--format=%(refname)', prefix).split('\n').filter(Boolean);
const commitAt = (bare: string, ref: string) => git(bare, 'rev-parse', ref);
const idOf = (place: Place, root = place.app) => checkoutId(place.home, root);
/** What the other machine knows of the code of `one` after its next fetch. */
const told = async (two: Place) => {
	await two.synced();
	return machinesOf(two.env)!.others.find(({ name }) => name === 'one')?.code ?? [];
};

test("the end of a turn sends the checkout's unfinished code: the manifest with what the machine says of itself, the code in a ref that no session start fetches", async () => {
	const { one, two, bare } = await twoPlaces();
	const tree = one.worktree('feat/x');
	putRecord(tree, { id: 'feat-x', header: { schema: 1, goal: 'The goal', status: 'open', started: '2026-12-14', branch: 'feat/x' }, sections: [] }, one.env);
	commit(tree, { 'a.txt': 'first\n' });
	write(tree, { 'b.txt': 'an edit\n', 'mine.txt': 'stays\n' });
	const before = stateOf(tree);
	assert.equal((await one.turn(tree)).outcome, 'sent');
	assert.deepEqual(stateOf(tree), before);

	const ref = `${CODE}one/${idOf(one, tree)}`;
	assert.deepEqual(refsOf(bare), [ref]);
	const [code, ...more] = await told(two);
	assert.deepEqual(more, []);
	const { branch, task, commits, untracked, head, edits } = code!.bundle!;
	assert.deepEqual([code!.checkout, branch, task, commits, untracked], [idOf(one, tree), 'feat/x', 'feat-x', 1, { names: ['mine.txt'], more: 0 }]);
	assert.equal(head, git(tree, 'rev-parse', 'HEAD'));
	// The session start of the other machine has the manifest and nothing of the code.
	assert.ok(!git(two.home, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').includes(git(bare, 'rev-parse', `${ref}:code.bundle`)));

	// The same code is not sent again; a change of it replaces the one commit there.
	const first = commitAt(bare, ref);
	assert.equal((await one.turn(tree)).outcome, 'same');
	write(tree, { 'more.txt': 'also stays\n' });
	assert.equal((await one.turn(tree)).outcome, 'sent');
	assert.deepEqual((await told(two))[0]!.bundle!.untracked.names, ['mine.txt', 'more.txt']);
	assert.equal(commitAt(bare, ref), first, 'the names of the files that stay go out without the code');
	write(tree, { 'b.txt': 'another edit\n' });
	assert.equal((await one.turn(tree)).outcome, 'sent');
	assert.notEqual(commitAt(bare, ref), first);
	assert.equal(git(bare, 'rev-list', '--count', ref), '1');
	const now = (await told(two))[0]!.bundle!;
	assert.deepEqual([now.head, now.edits === edits], [head, false]);
	// What was replaced is gone from this machine's own repository of the sync too.
	assert.equal(git(sentDir(one.home), 'cat-file', '--batch-all-objects', '--batch-check=%(objecttype)').split('\n').filter((type) => type === 'commit').length, 2);
});

test('each checkout has a bundle of its own: a turn in one keeps that of the other, and one goes when its work is pushed or its worktree is gone', async () => {
	const { one, two, bare } = await twoPlaces();
	const [x, y] = [one.worktree('feat/x'), one.worktree('feat/y')];
	write(x, { 'a.txt': 'x\n' });
	commit(y, { 'a.txt': 'y\n' });
	await one.turn(x);
	await one.turn(y);
	const [refX, refY] = [x, y].map((root) => `${CODE}one/${idOf(one, root)}`) as [string, string];
	assert.deepEqual(refsOf(bare), [refX, refY].sort());
	const before = commitAt(bare, refX);
	write(y, { 'b.txt': 'y\n' });
	await one.turn(y);
	assert.equal(commitAt(bare, refX), before);
	assert.deepEqual((await told(two)).map(({ bundle }) => bundle!.branch).sort(), ['feat/x', 'feat/y']);

	// A turn anywhere sees what became of the others.
	git(y, 'commit', '-qam', 'all');
	git(y, 'push', '-q', 'origin', 'feat/y');
	await one.turn();
	assert.deepEqual(refsOf(bare), [refX]);
	git(one.app, 'worktree', 'remove', '--force', x);
	await one.turn();
	assert.deepEqual(refsOf(bare), []);
	assert.deepEqual(await told(two), []);
	assert.deepEqual(storedCheckouts(one.home).map(({ path, state }) => [path, state!.code]).sort(), [[one.app, 'done'], [y, 'done']].sort());
	await sendMachine(one.env, { hostOf: () => undefined, all: true });
	assert.deepEqual(storedCheckouts(one.home), []);
});

test('a bundle that is stopped holds up no other one; the other machine hears that there is work and not why', async () => {
	const { one, two, bare, origin } = await twoPlaces();
	const [secret, detached, good] = [one.worktree('feat/secret'), one.worktree('feat/detached'), one.worktree('feat/good')];
	const token = githubToken();
	write(secret, { 'a.txt': `token = ${token}\n` });
	git(detached, 'switch', '-q', '--detach');
	write(detached, { 'a.txt': 'an edit\n' });
	write(good, { 'a.txt': 'an edit\n' });
	for (const root of [secret, detached]) noteTurn(one.home, root);
	assert.equal((await one.turn(good)).outcome, 'sent');
	assert.deepEqual(refsOf(bare), [`${CODE}one/${idOf(one, good)}`]);
	const code = await told(two);
	assert.deepEqual(code.flatMap(({ held }) => (held ? [[held.project, held.branch]] : [])).sort(), [['github.com/o/app', undefined], ['github.com/o/app', 'feat/secret']]);
	const states = new Map(storedCheckouts(one.home).map(({ path, state }) => [path, state!]));
	assert.match(states.get(secret)!.why!, /^the secret scan stopped it: a\.txt:1 \(/);
	assert.equal(states.get(detached)!.why, 'it is on no branch');
	const sent = everyObject(bare, origin);
	assert.ok(!sent.includes(token) && !sent.includes('secret scan') && !sent.includes('a.txt:1'));

	// A bundle that was out goes when a secret comes in, and comes again when it is gone.
	write(good, { 'b.txt': `token = ${token}\n` });
	await one.turn(good);
	assert.deepEqual(refsOf(bare), []);
	write(good, { 'b.txt': 'none\n' });
	await one.turn(good);
	assert.deepEqual(refsOf(bare), [`${CODE}one/${idOf(one, good)}`]);
});

test('nothing of a Local project is in any object or ref of the remote, whichever session sends and wherever its repository lies', async () => {
	const { root, one, two, bare, origin } = await twoPlaces();
	const local = cloneAs(originWith(root, LOCAL, { 'a.txt': `${LOCAL}\n` }), `git@github.com:me/${LOCAL}.git`, join(one.env.HOME!, 'work', LOCAL));
	const inside = cloneAs(`${origin.slice(0, -'app.git'.length)}${LOCAL}.git`, `git@github.com:me/${LOCAL}.git`, join(one.app, `${LOCAL}-inside`));
	for (const dir of [local, inside]) {
		commit(dir, { [`${LOCAL}.txt`]: `${LOCAL}\n` }, `work on ${LOCAL}`);
		write(dir, { 'a.txt': `an edit of ${LOCAL}\n`, [`${LOCAL}-new.txt`]: 'x\n' });
		putRecord(dir, { id: `feat-${LOCAL}`, header: { schema: 1, goal: LOCAL, status: 'open', started: '2026-12-14', branch: 'main' }, sections: [] }, one.env);
	}
	write(one.app, { 'a.txt': 'an edit\n', 'new.txt': 'x\n' });
	for (const dir of [local, inside, one.app]) await one.turn(dir);
	await sendMachine(one.env, { hostOf: () => undefined, all: true });
	assert.deepEqual((await told(two)).map(({ bundle }) => [bundle!.project, bundle!.untracked]), [['github.com/o/app', { names: ['new.txt'], more: 0 }]]);
	const all = everyObject(bare, origin);
	assert.match(all, /an edit/);
	assert.doesNotMatch(all, new RegExp(LOCAL, 'i'));
	// Nor is the place of a checkout on this machine, a Shared one's too.
	assert.ok(!all.includes(one.env.HOME!) && !all.includes(join('work', 'app')));
	assert.deepEqual(storedCheckouts(one.home).map(({ path }) => path), [one.app]);
});

test('a project that goes off the sync list takes its code off the remote with the next run, and what is kept of it here', async () => {
	const { one, two, bare } = await twoPlaces();
	write(one.app, { 'a.txt': 'an edit\n' });
	await one.turn();
	assert.equal(refsOf(bare).length, 1);
	const settings = join(one.env.HOME!, '.config/kalfa/config.yaml');
	writeFileSync(settings, readFileSync(settings, 'utf8').replace('sync-list: [github.com/o/*]', "sync-list: [github.com/o/*, '!github.com/o/app']"));
	assert.equal((await sendMachine(one.env, { hostOf: () => undefined })).outcome, 'sent');
	assert.deepEqual([refsOf(bare), await told(two), storedCheckouts(one.home)], [[], [], []]);
});

test('large code goes out after the rest, and a push that did not end takes nothing with it', async () => {
	const { one, two, bare } = await twoPlaces();
	const log = join(bare, 'pushes');
	const hook = (name: string, text: string) => writeFileSync(join(bare, 'hooks', name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
	hook('post-receive', `sed 's/.* //' | tr '\\n' ' ' >> '${log}'; echo >> '${log}'`);
	write(one.app, { 'b.txt': 'small\n' });
	await one.turn();
	const [machine, code] = [`${MACHINES}one`, `${CODE}one/${idOf(one)}`];
	commit(one.app, { 'large.dat': randomBytes(2 * 1024 * 1024) });
	// The same state in the same second is the same commit, and there is nothing to send then.
	noteState(one.home, { synced: '2026-12-01T10:00:00.000Z' });
	await one.turn(one.app, { branchSent: true });
	assert.deepEqual(readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => line.trim().split(' ').sort()), [[code, machine], [machine], [code, machine]]);
	assert.equal((await told(two))[0]!.bundle!.commits, 1);

	// The remote takes the state and refuses the code: the manifest still names what is there.
	const before = [commitAt(bare, code), (await told(two))[0]!.bundle!.head];
	hook('pre-receive', 'while read -r _ _ ref; do case "$ref" in refs/kalfa/code/*) exit 1 ;; esac; done');
	commit(one.app, { 'large.dat': randomBytes(2 * 1024 * 1024) });
	assert.equal((await one.turn(one.app, { branchSent: true })).outcome, 'held');
	assert.deepEqual([commitAt(bare, code), (await told(two))[0]!.bundle!.head], before);
	rmSync(join(bare, 'hooks/pre-receive'));
	assert.equal((await one.turn()).outcome, 'sent');
	assert.equal((await told(two))[0]!.bundle!.head, git(one.app, 'rev-parse', 'HEAD'));
});

test('a push whose answer was lost is made up for, and a machine that is forgotten goes with its code and comes back with it', async () => {
	const { root, one, two, bare } = await twoPlaces();
	write(one.app, { 'a.txt': 'first\n' });
	await one.turn();
	const before = join(root, 'before');
	cpSync(sentDir(one.home), before, { recursive: true });
	const other = one.worktree('feat/x');
	write(other, { 'a.txt': 'second\n' });
	await one.turn(other);
	rmSync(sentDir(one.home), { recursive: true });
	renameSync(before, sentDir(one.home));
	write(one.app, { 'a.txt': 'third\n' });
	git(one.app, 'worktree', 'remove', '--force', other);
	assert.equal((await one.turn()).outcome, 'sent');
	assert.deepEqual(refsOf(bare), [`${CODE}one/${idOf(one)}`]);

	await two.synced();
	await forgetMachine(two.env, 'one', 10_000);
	assert.deepEqual([refsOf(bare), refsOf(bare, MACHINES)], [[], []]);
	write(one.app, { 'a.txt': 'fourth\n' });
	assert.equal((await one.turn()).outcome, 'sent');
	assert.equal((await told(two)).length, 1);
});

test('turns that end at the same moment in two checkouts send both, also when one finds the other at work', async () => {
	const { one, two, bare } = await twoPlaces();
	const [x, y] = [one.worktree('feat/x'), one.worktree('feat/y')];
	for (const root of [x, y]) write(root, { 'a.txt': 'an edit\n' });
	const outcomes = await Promise.all([one.turn(x, { waitMs: 20_000 }), one.turn(y, { waitMs: 20_000 })]);
	assert.ok(outcomes.every(({ outcome }) => outcome === 'sent' || outcome === 'same'), JSON.stringify(outcomes));
	assert.equal(refsOf(bare).length, 2);
	assert.equal((await told(two)).length, 2);
	assert.ok(existsSync(sentDir(one.home)));
});
