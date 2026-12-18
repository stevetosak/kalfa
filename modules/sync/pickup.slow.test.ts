// `kalfa sync pickup` on two machines with a clone each of one origin and one memory
// remote (ADR 0004): the unfinished code of one goes on on the other and comes
// back, where the code goes, and what stands in its way. What a killed pickup
// leaves is in pickup-killed.slow.test.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { adapters } from '../../src/adapters/index.ts';
import { main } from '../../src/cli/main.ts';
import type { HostAgentSession } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { sessionHere } from '../../src/core/host-session.ts';
import { writeLine } from '../../src/core/line-of-work.ts';
import { HOME_FORMAT } from '../../src/core/memory/home-format.ts';
import { tryFileLock } from '../../src/core/memory/home-lock.ts';
import type { TaskHeader } from '../../src/core/task-record.ts';
import { captureIo, tempDir } from '../../test/helpers.ts';
import { fakeHost, inSession, named } from '../../test/request-fixtures.ts';
import { putRecord } from '../../test/task-fixtures.ts';
import { commit, git, stateOf, statusOf, write } from './bundle-fixtures.ts';
import { noteTurn } from './checkout-store.ts';
import { cloneAs, type Place, twoPlaces } from './code-fixtures.ts';
import { BUNDLES, CODE, MACHINES } from './machines.ts';
import { pickup } from './pickup.ts';
import { KEY } from './sync-fixtures.ts';
import { noteState, pickupLockPath } from './sync-folder.ts';
import { homeSync, syncView } from './view.ts';

// The session host of the machine that runs the tests is not asked.
const bin = tempDir();
writeFileSync(join(bin, 'booster'), "#!/bin/sh\ncase \"$*\" in *project*) echo '{\"projects\":[]}' ;; *) echo '[]' ;; esac\n", { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');
const headOf = (root: string) => git(root, 'rev-parse', 'HEAD');

interface Options {
	sessions?: HostAgentSession[];
	env?: NodeJS.ProcessEnv;
	/** The main checkouts that kalfa knows here. */
	mains?: string[];
}

/** `kalfa sync pickup …` on a machine: what it says, the error it ends with, and the checkouts whose code it sends after. */
async function picks({ env, app }: Place, args: string[], { sessions = [], env: more = {}, mains = [app] }: Options = {}) {
	const io = captureIo(app, { ...env, ...more });
	const sends: string[] = [];
	const deps = { threadsOf: () => [], outsideOf: () => [], sharedCheckouts: () => mains, writeRules: () => [], project: KEY, adapters, hostOf: () => fakeHost(sessions).host, startSend: (checkout: string) => void sends.push(checkout) };
	try {
		await pickup(args, io, deps);
		return { out: io.stdout.join('\n'), err: io.stderr.join('\n'), sends };
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { out: io.stdout.join('\n'), err: error.message, sends };
	}
}

/** The lines on unfinished code that a session start shows after a fetch. */
async function linesOf(place: Place): Promise<string[]> {
	await place.synced();
	return (syncView(place.env).machines ?? []).filter((line) => !line.startsWith('Machine '));
}

const worktreeOf = ({ app }: Place, name = 'feat-x') => join(dirname(app), 'app.worktrees', name);

function task({ env }: Place, root: string, id: string, more: Partial<TaskHeader> = {}): void {
	putRecord(root, { id, header: { schema: 1, goal: `The goal of ${id}`, status: 'open', started: '2026-12-14', ...more }, sections: [] }, env);
}

/** A machine with a commit, edits, a new file and a file that git does not know on `feat/x`, all of it sent. */
async function started(place: Place): Promise<string> {
	const tree = place.worktree('feat/x');
	commit(tree, { 'a.txt': 'first\n' });
	write(tree, { 'b.txt': 'an edit\n', 'new.txt': 'new\n', 'mine.txt': 'stays\n' });
	git(tree, 'add', 'new.txt');
	assert.equal((await place.turn(tree)).outcome, 'sent');
	return tree;
}

test('the code of one machine goes on in a new worktree of the other, and comes back when the work went on there', async () => {
	const { one, two } = await twoPlaces();
	const first = await started(one);
	const [line, ...more] = await linesOf(two);
	assert.deepEqual(more, []);
	assert.match(line!, /^Unfinished code on one: app, branch feat\/x: 1 commit that origin does not have and edits, as of this minute; 1 file that git does not know is there alone\. To go on with it here: kalfa sync pickup feat\/x$/);
	assert.equal((await picks(two, [])).out, line, 'without a name it lists what there is');

	const there = worktreeOf(two);
	const { out, err, sends } = await picks(two, ['feat/x']);
	assert.equal(err, '');
	assert.equal(headOf(there), headOf(first));
	assert.deepEqual([read(there, 'a.txt'), read(there, 'b.txt'), read(there, 'new.txt')], ['first\n', 'an edit\n', 'new\n']);
	assert.deepEqual(statusOf(there).sort(), [' A new.txt', ' M b.txt']);
	assert.ok(!existsSync(join(there, 'mine.txt')));
	assert.match(out, /^Worktree .*feat-x on the new branch feat\/x from /);
	assert.match(out, /^These files stayed on one, since git does not know them there: mine\.txt$/m);
	assert.ok(out.endsWith(`\nGo on in ${there}`), out);
	assert.deepEqual(sends, [there]);
	assert.deepEqual(await linesOf(two), [], 'what is here is no news');
	await two.turn(there);
	assert.deepEqual(await linesOf(one), [], 'nor is it news where it came from');

	// It goes on there, and comes back to the checkout that still has the code of before.
	commit(there, { 'a.txt': 'second\n' });
	write(there, { 'b.txt': 'edited on two\n' });
	await two.turn(there);
	assert.match((await linesOf(one))[0]!, /^Unfinished code on two: app, branch feat\/x: 2 commits that origin does not have and edits, /);
	const back = await picks(one, ['feat/x']);
	assert.equal(back.err, '');
	assert.deepEqual([read(first, 'a.txt'), read(first, 'b.txt'), read(first, 'mine.txt')], ['second\n', 'edited on two\n', 'stays\n']);
	const kept = git(one.app, 'for-each-ref', '--format=%(refname)', 'refs/kalfa/kept');
	assert.ok(back.out.includes(`What was here before is kept for 30 days under ${kept}; git stash apply ${kept} puts its edits on a checkout, and git log ${kept}^1 shows its commits`), back.out);
	assert.equal(git(one.app, 'show', `${kept}:b.txt`), 'an edit');

	// There again, and the rest of it is pushed there: origin has it all, and the checkout here still comes to it.
	await one.turn(first);
	write(first, { 'b.txt': 'edited on one again\n' });
	await one.turn(first);
	await two.synced();
	assert.equal((await picks(two, ['feat/x'])).err, '');
	assert.equal(read(there, 'b.txt'), 'edited on one again\n');
	git(there, 'add', 'b.txt', 'new.txt');
	git(there, 'commit', '-q', '-m', 'the end');
	git(there, 'push', '-q', 'origin', 'feat/x');
	await two.turn(there);
	assert.match((await linesOf(one))[0]!, /^The work here on app, branch feat\/x went on on two, and origin has all of it\. To bring the checkout here up to it: kalfa sync pickup feat\/x$/);
	const last = await picks(one, ['feat/x']);
	assert.equal(last.err, '');
	assert.equal(headOf(first), headOf(there));
	assert.deepEqual(statusOf(first), ['?? mine.txt']);
	await one.turn(first);
	await two.turn(there);
	for (const place of [one, two]) assert.deepEqual(await linesOf(place), []);
	assert.equal((await picks(one, [])).out, 'No other machine has unfinished code that is not here');
});

test('the code of the branch of the main checkout goes to the main checkout, and never to one that another session works in', async () => {
	const { one, two } = await twoPlaces();
	write(one.app, { 'a.txt': 'edited on main\n' });
	await one.turn();
	const before = stateOf(two.app);
	const at = (id: string, more: Partial<HostAgentSession> = {}): HostAgentSession => ({ id, dir: join(two.app, 'sub'), ...more });
	const refused = await picks(two, ['main'], { sessions: [at('s1', { role: 'main' }), at('s2')] });
	assert.equal(refused.err, `booster session s1 (main) and booster session s2 work in ${two.app}, so nothing was changed there; end them first`);
	assert.deepEqual([stateOf(two.app), refused.sends], [before, []]);
	// The session that runs the command, a shell, and a session in another checkout are in no way of it.
	const own = { env: inSession({}, 's1'), sessions: [at('s1', { role: 'main' }), at('s3', { shell: true }), at('s4', { dir: two.worktree('feat/other') })] };
	const { out, err } = await picks(two, ['main'], own);
	assert.equal(err, '');
	assert.equal(out, `app, branch main, from one as of this minute: edits, in ${two.app}\nGo on in ${two.app}`);
	assert.equal(read(two.app, 'a.txt'), 'edited on main\n');
});

test('a host that does not say where its sessions work is a reason to change no checkout that is there', async () => {
	const { one, two } = await twoPlaces();
	write(one.app, { 'a.txt': 'edited\n' });
	await one.turn();
	const io = captureIo(two.app, two.env);
	const host = { ...fakeHost().host, sessions: () => { throw new KalfaError('booster does not answer'); } };
	await assert.rejects(pickup(['main'], io, { threadsOf: () => [], outsideOf: () => [], sharedCheckouts: () => [two.app], writeRules: () => [], hostOf: () => host }), /whether a session works in .* is not known, so nothing was changed there: booster does not answer/);
	assert.equal(read(two.app, 'a.txt'), 'one\ntwo\nthree\n');
});

test('what origin has and this clone does not is fetched first, and commits that origin lost are told with nothing made', async () => {
	const { one, two, origin } = await twoPlaces();
	const tree = one.worktree('feat/x');
	commit(tree, { 'a.txt': 'pushed\n' });
	git(tree, 'push', '-q', 'origin', 'feat/x');
	write(tree, { 'b.txt': 'an edit\n' });
	await one.turn(tree);
	await two.synced();
	git(origin, 'update-ref', '-d', 'refs/heads/feat/x');
	const lost = await picks(two, ['feat/x']);
	assert.equal(lost.err, `the code stands on commits that are not here (${headOf(tree).slice(0, 10)}), and origin has them no more; push feat/x on one`);
	assert.ok(!existsSync(worktreeOf(two)));
	git(tree, 'push', '-q', 'origin', 'feat/x');
	const { out, err } = await picks(two, ['feat/x']);
	assert.equal(err, '');
	assert.match(out, /^Worktree .* on feat\/x, tracking origin\/feat\/x/);
	assert.deepEqual([headOf(worktreeOf(two)), read(worktreeOf(two), 'b.txt')], [headOf(tree), 'an edit\n']);
});

test('a repository without an origin sends nothing and says so; one whose origin is empty sends all of it', async () => {
	const { root, one, two } = await twoPlaces();
	git(one.app, 'remote', 'rename', 'origin', 'elsewhere');
	write(one.app, { 'a.txt': 'edited\n' });
	await one.turn();
	// Without an origin the project has the name of its folder, which is on no sync list.
	assert.deepEqual(syncView(one.env).held ?? [], []);
	assert.deepEqual(await linesOf(two), []);

	const empty = join(root, 'fresh.git');
	git(root, 'init', '-q', '--bare', '-b', 'main', empty);
	const [from, to] = [one, two].map(({ env }) => cloneAs(empty, 'git@github.com:o/fresh.git', join(env.HOME!, 'work', 'fresh'))) as [string, string];
	commit(from, { 'a.txt': 'the first commit\n' });
	await one.turn(from);
	const unborn = await picks(two, ['main'], { mains: [to] });
	assert.equal(unborn.err, `main has no commit yet in ${to}; push it on one, and pull it here first`);
	git(from, 'switch', '-q', '-c', 'feat/first');
	write(from, { 'a.txt': 'and an edit\n' });
	await one.turn(from);
	await two.synced();
	assert.equal((await picks(two, ['feat/first'], { mains: [to] })).err, '');
	const made = join(dirname(to), 'fresh.worktrees', 'feat-first');
	assert.deepEqual([headOf(made), read(made, 'a.txt')], [headOf(from), 'and an edit\n']);
});

test('a project that has no checkout here is named, with what to do', async () => {
	const { one, two } = await twoPlaces();
	await started(one);
	assert.equal((await picks(two, ['feat/x'], { mains: [] })).err, `no checkout of ${KEY} is known on this machine: clone it, then run this command in it`);
	assert.equal((await picks(two, ['feat/y'])).err, "no other machine sent unfinished code of 'feat/y', as far as this machine knows; kalfa sync pickup lists what there is");
	assert.equal((await picks(two, ['feat/x', '--from', 'four'])).err, 'no other machine is named four (kalfa sync machines)');
});

test('one branch on two machines is chosen with --from, and one that went on from the other needs no choice', async () => {
	const { one, two, place } = await twoPlaces();
	const three = place('three');
	const [first, second] = [await started(one), two.worktree('feat/x')];
	write(second, { 'a.txt': 'of two\n' });
	await two.turn(second);
	await three.synced();
	const { err } = await picks(three, ['feat/x']);
	assert.match(err, /^more than one machine has unfinished code of 'feat\/x': one \(as of .*\), two \(as of .*\); choose one with --from <machine>$/);
	assert.ok(!existsSync(worktreeOf(three)));
	assert.equal((await picks(three, ['feat/x', '--from', 'two'])).err, '');
	assert.equal(read(worktreeOf(three), 'a.txt'), 'of two\n');

	// What went on from it on a third machine is the newer one of the two.
	write(worktreeOf(three), { 'a.txt': 'of two, then three\n' });
	await three.turn(worktreeOf(three));
	git(one.app, 'worktree', 'remove', '--force', first);
	await one.turn();
	await one.synced();
	assert.equal((await picks(one, ['feat/x'])).err, `the branch feat/x went on here: it has 1 commit(s) that the Code bundle does not have; join the two by hand`);
	git(one.app, 'branch', '-D', 'feat/x');
	const { out } = await picks(one, ['feat/x']);
	assert.match(out, /from three as of/);
	assert.equal(read(first, 'a.txt'), 'of two, then three\n');
});

test('a branch that went on here and a checkout with changes of its own stay as they are', async () => {
	const { one, two } = await twoPlaces();
	await started(one);
	const tree = two.worktree('feat/x');
	write(tree, { 'a.txt': 'of this machine\n' });
	let before = stateOf(tree);
	const changed = await picks(two, ['feat/x']);
	assert.equal(changed.err, `${tree} has changes of its own that are not committed: a.txt; commit them, or put them away, first`);
	assert.deepEqual([stateOf(tree), changed.sends], [before, []]);
	commit(tree, { 'a.txt': 'of this machine\n' });
	before = stateOf(tree);
	const wentOn = 'the branch feat/x went on here: it has 1 commit(s) that the Code bundle does not have; join the two by hand';
	assert.equal((await picks(two, ['feat/x'])).err, wentOn);
	assert.deepEqual(stateOf(tree), before);
	// A branch without a checkout: no worktree is made for a bundle that it cannot take.
	git(two.app, 'worktree', 'remove', tree);
	assert.equal((await picks(two, ['feat/x'])).err, wentOn);
	assert.ok(!existsSync(tree));
});

test('the result names the Task, and the command that starts the worker of one', async () => {
	const { one, two } = await twoPlaces();
	const tree = one.worktree('feat/x');
	write(tree, { 'a.txt': 'an edit\n' });
	task(one, tree, 'the-task', { branch: 'feat/x', starter: named('m1') });
	writeLine(one.env, sessionHere('booster', 'w1', one.env), { task: 'the-task', repo: tree });
	await one.turn(tree, { hostOf: () => fakeHost([{ id: 'w1', dir: tree, agent: 'app', role: 'worker' }]).host });
	const early = await picks(two, ['the-task']);
	assert.ok(early.out.endsWith(`Go on in ${worktreeOf(two)}, when the record of Task the-task is here too: kalfa sync now brings it`), early.out);
	assert.match(early.out, /^one said last that a worker on Task the-task \(app\) is in work there; /m);
	await one.synced();
	await two.synced();
	const { out } = await picks(two, ['the-task']);
	assert.match(out, /^app, branch feat\/x \(Task the-task\), from one as of this minute: edits, in /m);
	assert.ok(out.endsWith('\nTask the-task is of a worker session. To go on with it here: kalfa agents worker --branch feat/x --here'), out);
});

test('code that did not go out is named with the machine that says why, and one of a project that is not shared here is not', async () => {
	const { one, two } = await twoPlaces();
	const tree = one.worktree('feat/x');
	commit(tree, { 'a.txt': 'x\n' });
	git(tree, 'checkout', '-q', '--detach');
	writeFileSync(join(tree, 'a.txt'), 'y\n');
	await one.turn(tree);
	assert.deepEqual(syncView(one.env).held, [`Unfinished code here that does not go to the other machines: app, on no branch, in ${tree}: it is on no branch.`]);
	assert.deepEqual(await linesOf(two), ['Unfinished code on one that did not go out: app, on no branch. kalfa sync away on one says why.']);
	git(tree, 'checkout', '-q', '-B', 'feat/x');
	assert.equal((await one.turn(tree)).outcome, 'sent');
	assert.match((await linesOf(two))[0]!, /^Unfinished code on one: app, branch feat\/x: /);

	const config = join(two.env.HOME!, '.config/kalfa/config.yaml');
	writeFileSync(config, readFileSync(config, 'utf8').replace('sync-list: [github.com/o/*]', 'sync-list: ["github.com/o/*", "!github.com/o/app"]'));
	assert.deepEqual((syncView(two.env).machines ?? []).filter((line) => line.startsWith('Unfinished')), []);
	assert.match((await picks(two, ['feat/x'])).err, /^no other machine sent unfinished code of 'feat\/x'/);
});

test('a session start with ten large bundles waiting brings none of them in and names the ones of its own project first', async () => {
	const { one, two, root, bare } = await twoPlaces();
	const tool = cloneAs(join(root, 'app.git'), 'git@github.com:o/tool.git', join(one.env.HOME!, 'work', 'tool'));
	write(tool, { 'a.txt': 'an edit of the tool\n' });
	// The oldest of them, and the one of the session's own project.
	assert.equal((await one.turn(tool)).outcome, 'sent');
	for (let n = 0; n < 10; n++) {
		const tree = one.worktree(`feat/${n}`);
		commit(tree, { 'large.bin': randomBytes(1_500_000) });
		noteTurn(one.home, tree);
	}
	assert.equal((await one.turn(tool)).outcome, 'sent');
	assert.equal(git(bare, 'for-each-ref', '--format=%(refname)', CODE).split('\n').length, 11);

	noteState(two.home, { tried: new Date(Date.now() - 3 * 60_000).toISOString() });
	const { line, machines = [], code = [] } = await homeSync(two.env).arrive({ project: 'github.com/o/tool', withOperator: true });
	// A start that has to give up after its 4 seconds says so.
	assert.equal(line, 'Shared home: last synced this minute; nothing waits here.');
	const told = machines.filter((text) => !text.startsWith('Machine '));
	assert.match(told[0]!, /^Unfinished code on one: tool, branch main: edits, /);
	assert.equal(told.filter((text) => text.startsWith('Unfinished code on one: app, branch feat/')).length, 3);
	assert.deepEqual([told.length, told.at(-1)], [5, '… and 7 more: kalfa sync pickup']);
	assert.equal(code.length, 11, 'a Task whose branch is not here hears of each');
	const sizes = git(two.home, 'cat-file', '--batch-all-objects', '--batch-check=%(objectsize)').split('\n').map(Number);
	assert.ok(Math.max(...sizes) < 10_000, 'the code stays on the remote');
	assert.equal((await picks(two, [])).out.split('\n').length, 11, 'kalfa sync pickup lists every one');
});

test('kalfa sync pickup of the command line sends what this machine has from now on, with no one waiting for it', async () => {
	const { one, two, bare } = await twoPlaces();
	const first = await started(one);
	await two.synced();
	assert.equal((await picks(two, ['feat/x'])).err, '');
	write(worktreeOf(two), { 'b.txt': 'edited on two\n' });
	await two.turn(worktreeOf(two));
	await one.synced();
	assert.equal((await picks(one, ['feat/x'])).err, '');
	write(first, { 'b.txt': 'edited on one\n' });
	await one.turn(first);
	const sentBy = (name: string) => git(bare, 'for-each-ref', '--format=%(refname)', `${CODE}${name}`);
	assert.notEqual(sentBy('two'), '', 'the code that the first machine went on from');

	const io = captureIo(two.app, two.env);
	assert.equal(await main(['sync', 'pickup', 'feat/x'], io), 0, io.stderr.join('\n'));
	assert.equal(read(worktreeOf(two), 'b.txt'), 'edited on one\n');
	for (const end = Date.now() + 30_000; sentBy('two') !== ''; await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < end, 'the code of before leaves the remote');
	assert.notEqual(sentBy('one'), '');
});

test('what a newer kalfa says of its code is named and left alone', async () => {
	const { one, two, bare } = await twoPlaces();
	await started(one);
	const ref = `${MACHINES}one`;
	/** Puts another text in place of one file of what the machine says. */
	const change = (path: string, from: RegExp, to: string) => {
		const index = { ...process.env, GIT_INDEX_FILE: join(tempDir(), 'index') };
		const run = (args: string[], input?: string) => execFileSync('git', ['-C', bare, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env: index, input, encoding: 'utf8' }).trim();
		run(['read-tree', ref]);
		const text = git(bare, 'cat-file', 'blob', `${ref}:${path}`);
		assert.match(text, from);
		run(['update-index', '--cacheinfo', `100644,${run(['hash-object', '-w', '--stdin'], `${text.replace(from, to)}\n`)},${path}`]);
		run(['update-ref', ref, run(['commit-tree', '-m', 'one', run(['write-tree'])])]);
	};
	const manifest = git(bare, 'ls-tree', '-r', '--name-only', ref, `${BUNDLES}/`);
	change(manifest, /^schema: 1$/m, 'schema: 2');
	const [line, ...more] = await linesOf(two);
	assert.deepEqual(more, []);
	assert.match(line!, /^Unfinished code on one cannot be read here: bundle\.yaml.*(?:newer|upgrade)/);
	assert.match((await picks(two, ['feat/x'])).err, /^no other machine sent unfinished code of 'feat\/x', as far as this machine knows; Unfinished code on one cannot be read here: /);

	change('format.yaml', /^format: \d+$/m, `format: ${HOME_FORMAT + 1}`);
	await two.synced();
	const unread = /Machine one: what it says of itself cannot be read here: its format \d+ is newer than this kalfa knows .*upgrade kalfa/;
	assert.match((await picks(two, [])).out, unread);
	assert.match((await picks(two, ['feat/x'])).err, unread);
	assert.ok(!existsSync(worktreeOf(two)));
});

test('a new worktree gets the files of the harness from the code that came, and one pickup runs at a time', async () => {
	const { one, two } = await twoPlaces();
	const tree = one.worktree('feat/x');
	commit(tree, { 'kalfa.yaml': 'schema: 1\nmodules: []\n', '.gitignore': '.kalfa/\n' });
	await one.turn(tree);
	const lock = tryFileLock(pickupLockPath(two.home))!;
	assert.equal((await picks(two, ['feat/x'])).err, 'another kalfa sync pickup is at work on this machine; try again when it is done');
	lock.release();
	const { out, err } = await picks(two, ['feat/x']);
	assert.equal(err, '');
	// The commit that the worktree began at has no kalfa.yaml, and nothing is built without one.
	assert.match(out, /^kalfa setup build there: /m);
	assert.deepEqual(statusOf(worktreeOf(two)), []);
});
