// Work that goes to another machine and comes back: what a checkout that still
// has the code of before does with a newer Code bundle of it.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type AppliedCode, applyCodeBundle, dropOldKept, KEPT } from './apply-bundle.ts';
import { commit, git, type Machines, machines, stateOf, statusOf, write } from './bundle-fixtures.ts';
import { type CodeBundle, gitBundlePath, hasCode, readCodeBundle } from './code-bundle.ts';
import { makeCodeBundle, type MakeOptions } from './make-bundle.ts';
import { finishMove, gitDirOf } from './move-worktree.ts';
import { noteMove, pickedOn } from './pickup-note.ts';
import { gitIn } from './git-run.ts';

type Name = 'one' | 'two';
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

/** The bundle of a machine's checkout, with the code it went on from, as a send makes it. */
async function bundleOf(m: Machines, name: Name, options: MakeOptions = {}): Promise<CodeBundle> {
	const picked = pickedOn(gitDirOf(gitIn(m[name])), 'feat/x');
	const from = picked && { machine: picked.machine, head: picked.head, ...(picked.edits && { edits: picked.edits }) };
	const result = await makeCodeBundle(m[name], join(m.bundle, name), { from, ...options });
	assert.equal(result.state, 'made', JSON.stringify(result));
	return readCodeBundle(join(m.bundle, name))!;
}

/** Puts what the machine `from` has on the checkout of `to`. */
const pickup = (m: Machines, from: Name, to: Name): AppliedCode => applyCodeBundle(m[to], join(m.bundle, from), readCodeBundle(join(m.bundle, from))!, { machine: from, checkout: `app-${from}` });

const contentOf = (root: string) => Object.entries(stateOf(root)).filter(([path]) => !path.startsWith('.git/') || path.startsWith('.git/refs/') || path === '.git/index');

/** One machine starts the work, and the other one has it as it was there. */
async function wentOver(files?: Record<string, string>): Promise<Machines> {
	const m = machines(files);
	commit(m.one, { 'a.txt': 'first\n' });
	write(m.one, { 'new.txt': 'new\n', 'sub/b.txt': 'staged\n' });
	git(m.one, 'add', 'new.txt', 'sub/b.txt');
	write(m.one, { 'sub/b.txt': 'then changed\n' });
	await bundleOf(m, 'one');
	pickup(m, 'one', 'two');
	return m;
}

test('work that comes back goes on where the first machine left it, and what was there stays under a ref of kalfa', async () => {
	const m = await wentOver();
	commit(m.two, { 'a.txt': 'second\n' });
	write(m.two, { 'new.txt': 'changed on two\n', 'sub/b.txt': 'changed on two\n' });
	const back = await bundleOf(m, 'two');
	assert.deepEqual(back.from, { machine: 'one', head: git(m.one, 'rev-parse', 'HEAD'), edits: readCodeBundle(join(m.bundle, 'one'))!.edits });

	const before = git(m.one, 'rev-parse', 'HEAD');
	const { kept, ...applied } = pickup(m, 'two', 'one');
	assert.deepEqual(applied, { commits: 1, edits: true });
	assert.deepEqual([read(m.one, 'a.txt'), read(m.one, 'new.txt'), read(m.one, 'sub/b.txt')], ['second\n', 'changed on two\n', 'changed on two\n']);
	assert.deepEqual(statusOf(m.one), [' A new.txt', ' M sub/b.txt']);
	assert.equal(git(m.one, 'rev-parse', 'feat/x'), back.head);

	// What was there is a stash to git, with the index too.
	assert.match(kept!, /^refs\/kalfa\/kept\/feat\/x\/\w+Z$/);
	assert.equal(git(m.one, 'show', `${kept}:sub/b.txt`), 'then changed');
	assert.equal(git(m.one, 'show', `${kept}^2:sub/b.txt`), 'staged');
	git(m.one, 'reset', '-q', '--hard', before);
	git(m.one, 'stash', 'apply', '-q', '--index', kept!);
	assert.deepEqual([read(m.one, 'new.txt'), read(m.one, 'sub/b.txt')], ['new\n', 'then changed\n']);
});

test('the work goes there and back more than once, and a machine that changed nothing is no end of it', async () => {
	const m = await wentOver();
	for (const [from, to, n] of [['two', 'one', 1], ['one', 'two', 2], ['two', 'one', 3]] as const) {
		write(m[from], { 'new.txt': `round ${n}\n`, [`of-${n}.txt`]: `${n}\n` });
		git(m[from], 'add', `of-${n}.txt`);
		if (n === 2) git(m[from], 'commit', '-qam', 'all so far');
		await bundleOf(m, from);
		// In the last round the first machine has commits only, which are a part of what comes.
		assert.equal(pickup(m, from, to).kept !== undefined, n < 3, `round ${n}`);
		assert.equal(read(m[to], 'new.txt'), `round ${n}\n`);
		assert.equal(read(m[to], `of-${n}.txt`), `${n}\n`);
	}
	// The second machine goes on once more. It went on from what it had itself, not from this machine, which changed nothing since.
	write(m.two, { 'new.txt': 'again\n' });
	await bundleOf(m, 'two');
	assert.ok(pickup(m, 'two', 'one').kept);
	assert.equal(read(m.one, 'new.txt'), 'again\n');
	// With the same bundle once more there is nothing to do.
	assert.deepEqual(pickup(m, 'two', 'one'), { commits: 0, edits: true });
});

test('a checkout that changed since is refused, and stays as it is', async (t) => {
	const cases: Record<string, { reason: RegExp; change: (one: string) => void }> = {
		'an edit in a file of the bundle': { reason: /changes of its own that are not committed: new\.txt, sub\/b\.txt; commit them/, change: (one) => write(one, { 'new.txt': 'mine\n' }) },
		'an edit in another file': { reason: /changes of its own that are not committed: \.gitignore, new\.txt/, change: (one) => write(one, { '.gitignore': 'mine\n' }) },
		'a commit': {
			reason: /the branch feat\/x went on here: it has 1 commit\(s\)/,
			change: (one) => git(one, 'commit', '-qam', 'mine'),
		},
		'a file that git does not know, where the bundle has one': { reason: /files that git does not know and the Code bundle brings: later\.txt; move them away/, change: (one) => write(one, { 'later.txt': 'mine\n' }) },
		'one that git ignores': { reason: /files that git does not know and the Code bundle brings: later\.txt; move them away/, change: (one) => write(one, { 'later.txt': 'mine\n', '.git/info/exclude': 'later.txt\n' }) },
		'a stopped merge': { reason: /has an unfinished merge/, change: (one) => writeFileSync(join(one, '.git/MERGE_HEAD'), `${git(one, 'rev-parse', 'HEAD')}\n`) },
	};
	for (const [name, { reason, change }] of Object.entries(cases)) {
		await t.test(name, async () => {
			const m = await wentOver();
			commit(m.two, { 'later.txt': 'later\n' });
			await bundleOf(m, 'two');
			change(m.one);
			const before = contentOf(m.one);
			assert.throws(() => pickup(m, 'two', 'one'), reason);
			assert.deepEqual(contentOf(m.one), before);
		});
	}
});

test('files that git does not know stay where they are, and one that the bundle brings with the same content is no hindrance', async () => {
	const m = await wentOver();
	write(m.one, { 'mine.txt': 'mine\n', 'same.txt': 'same\n', 'ignored/x': 'x' });
	commit(m.two, { 'same.txt': 'same\n' });
	await bundleOf(m, 'two');
	assert.equal(pickup(m, 'two', 'one').commits, 1);
	assert.deepEqual([read(m.one, 'mine.txt'), read(m.one, 'same.txt'), read(m.one, 'ignored/x')], ['mine\n', 'same\n', 'x']);
	assert.deepEqual(statusOf(m.one), [' A new.txt', ' M sub/b.txt', '?? mine.txt']);
});

test('an edit that no bundle can hold stays in its file, and stops the way back only where the other machine changed that file', async () => {
	const m = await wentOver({ 'large.dat': 'small\n', 'other.dat': 'small\n' });
	const large = 'x'.repeat(11 * 1024 * 1024);
	write(m.one, { 'large.dat': large });
	write(m.two, { 'new.txt': 'changed on two\n' });
	await bundleOf(m, 'two');
	assert.ok(pickup(m, 'two', 'one').kept);
	assert.equal(read(m.one, 'large.dat'), large);
	assert.equal(read(m.one, 'new.txt'), 'changed on two\n');

	write(m.two, { 'large.dat': 'changed on two\n' });
	await bundleOf(m, 'two');
	assert.throws(() => pickup(m, 'two', 'one'), /has changes that are in no Code bundle, in files that the Code bundle changes: large\.dat/);
	assert.equal(read(m.one, 'large.dat'), large);
});

test('only pushed commits are left on the other machine: a manifest without code, and the first one moves on to origin', async () => {
	const m = await wentOver();
	git(m.two, 'commit', '-qam', 'done');
	git(m.two, 'push', '-q', 'origin', 'feat/x');
	assert.equal((await makeCodeBundle(m.two, join(m.bundle, 'two'))).state, 'nothing');
	const bundle = await bundleOf(m, 'two', { evenPushed: true });
	assert.deepEqual([hasCode(bundle), bundle.base, existsSync(gitBundlePath(join(m.bundle, 'two')))], [false, [bundle.head], false]);
	assert.throws(() => pickup(m, 'two', 'one'), /stands on commits that are not here/);
	git(m.one, 'fetch', '-q', 'origin');
	const { kept, ...applied } = pickup(m, 'two', 'one');
	assert.deepEqual(applied, { commits: 1, edits: false });
	assert.ok(kept);
	assert.deepEqual([git(m.one, 'rev-parse', 'HEAD'), statusOf(m.one)], [bundle.head, []]);
});

test('commits that were changed on the other machine take the place of those here, which stay under the ref', async () => {
	const m = await wentOver();
	const before = git(m.one, 'rev-parse', 'HEAD');
	git(m.two, 'commit', '-q', '--amend', '-m', 'in other words');
	await bundleOf(m, 'two');
	const { kept } = pickup(m, 'two', 'one');
	assert.equal(git(m.one, 'log', '-1', '--format=%s'), 'in other words');
	assert.equal(git(m.one, 'rev-parse', `${kept}^1`), before);
});

test('files of each kind come and go on the way back: modes, links, folders for files, names in other letters, attributes', async () => {
	const m = await wentOver({ 'folder/in.txt': 'in\n', 'Name.txt': 'name\n', 'dos.txt': 'one\ntwo\n', 'deep/er/one.txt': '1\n' });
	git(m.two, 'mv', 'Name.txt', 'name.txt');
	git(m.two, 'rm', '-q', '-r', 'folder', 'gone.txt', 'deep');
	write(m.two, { folder: 'a file\n', 'gone.txt/in.txt': 'a folder\n', 'run.sh': '#!/bin/sh\n', '.gitattributes': 'dos.txt text eol=crlf\n', 'dos.txt': 'one\r\ntwo\r\nthree\r\n' });
	chmodSync(join(m.two, 'run.sh'), 0o755);
	git(m.two, 'add', 'folder', 'gone.txt/in.txt', 'run.sh', '.gitattributes', 'dos.txt');
	const bundle = await bundleOf(m, 'two');
	assert.ok(pickup(m, 'two', 'one').kept);
	assert.deepEqual(['folder', 'gone.txt/in.txt', 'name.txt', 'dos.txt'].map((path) => read(m.one, path)), ['a file\n', 'a folder\n', 'name\n', 'one\r\ntwo\r\nthree\r\n']);
	assert.ok(!existsSync(join(m.one, 'deep')));
	// The same code to the last bit, so the edits are the same commit.
	assert.equal((await bundleOf(m, 'one')).edits, bundle.edits);

	// And back to what was there, with the names as they were.
	git(m.one, 'reset', '-q', '--hard');
	git(m.one, 'mv', 'a.txt', 'A.txt');
	await bundleOf(m, 'one');
	pickup(m, 'one', 'two');
	assert.equal((await bundleOf(m, 'two')).edits, readCodeBundle(join(m.bundle, 'one'))!.edits);
	assert.deepEqual(['folder/in.txt', 'Name.txt', 'A.txt', 'dos.txt'].map((path) => read(m.two, path)), ['in\n', 'name\n', 'first\n', 'one\ntwo\n']);
});

test('a file whose name changed in case alone moves with its new text, also when the move was stopped after it was written', async () => {
	const m = await wentOver({ 'Name.txt': 'name\n' });
	const old = { head: git(m.one, 'rev-parse', 'HEAD'), edits: readCodeBundle(join(m.bundle, 'one'))!.edits! };
	git(m.two, 'mv', 'Name.txt', 'name.txt');
	write(m.two, { 'name.txt': 'another text\n' });
	const bundle = await bundleOf(m, 'two');
	pickup(m, 'two', 'one');
	assert.equal((await bundleOf(m, 'one')).edits, bundle.edits);
	noteMove(gitDirOf(gitIn(m.one)), { branch: 'feat/x', old, to: { machine: 'two', checkout: 'app-two', head: bundle.head, edits: bundle.edits! } });
	assert.ok(finishMove(m.one));
	assert.ok(readdirSync(m.one).includes('name.txt') && !readdirSync(m.one).includes('Name.txt'));
	assert.equal((await bundleOf(m, 'one')).edits, bundle.edits);
});

test('a move that was stopped half way is finished, a file that changed meanwhile stops it, and a branch that went on by hand ends it', async () => {
	const prepared = async () => {
		const m = await wentOver();
		write(m.two, { 'new.txt': `${'a long text\n'.repeat(1000)}`, 'sub/b.txt': 'changed on two\n' });
		const bundle = await bundleOf(m, 'two');
		const old = { head: git(m.one, 'rev-parse', 'HEAD'), edits: readCodeBundle(join(m.bundle, 'one'))!.edits! };
		const to = { machine: 'two', checkout: 'app-two', head: bundle.head, edits: bundle.edits! };
		pickup(m, 'two', 'one');
		// Half way: one file is written to a part, and the other one is as before.
		write(m.one, { 'new.txt': 'a long text\na lo', 'sub/b.txt': 'then changed\n' });
		noteMove(gitDirOf(gitIn(m.one)), { branch: 'feat/x', old, to });
		return m;
	};
	const m = await prepared();
	const refused = await makeCodeBundle(m.one, join(m.bundle, 'one'));
	assert.match(refused.state === 'stopped' ? refused.reason : '', /a kalfa sync pickup was stopped half way there; kalfa sync pickup feat\/x finishes it/);
	assert.ok(finishMove(m.one));
	assert.equal(read(m.one, 'new.txt'), 'a long text\n'.repeat(1000));
	assert.equal(read(m.one, 'sub/b.txt'), 'changed on two\n');
	assert.equal(finishMove(m.one), undefined);

	const changed = await prepared();
	write(changed.one, { 'new.txt': 'mine\n' });
	assert.throws(() => finishMove(changed.one), /changed since a kalfa sync pickup was stopped half way there: new\.txt; move them away, and the same command finishes it/);
	assert.equal(read(changed.one, 'sub/b.txt'), 'then changed\n');
	rmSync(join(changed.one, 'new.txt'));
	assert.ok(finishMove(changed.one));
	assert.equal(read(changed.one, 'new.txt'), 'a long text\n'.repeat(1000));

	const left = await prepared();
	git(left.one, 'commit', '-qam', 'mine');
	assert.equal(finishMove(left.one), undefined);
	assert.equal((await makeCodeBundle(left.one, join(left.bundle, 'one'))).state, 'made');
});

test('what was kept goes after 30 days', async () => {
	const m = await wentOver();
	write(m.two, { 'new.txt': 'changed on two\n' });
	await bundleOf(m, 'two');
	const kept = pickup(m, 'two', 'one').kept!;
	const days = (n: number) => new Date(Date.now() + n * 24 * 3_600_000);
	dropOldKept(m.one, days(29));
	assert.equal(git(m.one, 'for-each-ref', '--format=%(refname)', KEPT), kept);
	dropOldKept(m.one, days(31));
	assert.equal(git(m.one, 'for-each-ref', KEPT), '');
});
