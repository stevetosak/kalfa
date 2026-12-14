import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { KalfaError } from '../../src/core/errors.ts';
import { prepareWorktree } from '../../src/core/worktree.ts';
import { tempDir } from '../../test/helpers.ts';
import { applyCodeBundle, missingBase } from './apply-bundle.ts';
import { commit, git, type Machines, machines, stateOf, statusOf, withEnv, write } from './bundle-fixtures.ts';
import { type CodeBundle, manifestPath, readCodeBundle, writeCodeBundle } from './code-bundle.ts';
import { githubToken } from './made-up-secrets.ts';
import { makeCodeBundle, type MakeOptions } from './make-bundle.ts';

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

async function made(m: Machines, options?: MakeOptions, checkout = m.one): Promise<CodeBundle> {
	const result = await makeCodeBundle(checkout, m.bundle, options);
	assert.equal(result.state, 'made', JSON.stringify(result));
	return readCodeBundle(m.bundle)!;
}

async function stopped(m: Machines, options?: MakeOptions): Promise<string> {
	const before = stateOf(m.one);
	const result = await makeCodeBundle(m.one, m.bundle, options);
	assert.equal(result.state, 'stopped', JSON.stringify(result));
	assert.deepEqual(stateOf(m.one), before);
	assert.ok(!existsSync(m.bundle));
	return result.state === 'stopped' ? result.reason : '';
}

/** Where the bundles of these tests come from; the way back, which asks for it, has its own (way-back.slow.test.ts). */
const SOURCE = { machine: 'one', checkout: 'app' };
const apply = (m: Machines, bundle = readCodeBundle(m.bundle)!) => applyCodeBundle(m.two, m.bundle, bundle, SOURCE);

/** Commits and edits of each kind: a changed, a staged, a removed, a new, an executable and a linked file, and a name that is no ASCII. */
function unfinished(root: string): void {
	commit(root, { 'a.txt': 'one\ntwo\nthree\nfour\n' }, 'the first');
	commit(root, { 'c.txt': 'c\n' }, 'the second');
	write(root, { 'a.txt': 'one\n2\nthree\nfour\n', 'sub/b.txt': 'staged\n', 'new file ü.txt': 'new\n', 'run.sh': '#!/bin/sh\n' });
	chmodSync(join(root, 'run.sh'), 0o755);
	symlinkSync('a.txt', join(root, 'link'));
	git(root, 'add', 'sub/b.txt', 'new file ü.txt', 'run.sh', 'link');
	write(root, { 'sub/b.txt': 'staged, then changed\n' });
	rmSync(join(root, 'gone.txt'));
}

test('a Code bundle brings the commits as commits and the edits as edits, and the checkout it is of stays byte for byte', async () => {
	const m = machines();
	unfinished(m.one);
	write(m.one, { 'untracked.txt': 'stays\n', 'ignored/x': 'x', 'local.env': 'x' });
	const before = stateOf(m.one);
	const bundle = await made(m, { task: 'feat-x', now: new Date('2026-12-13T10:00:00Z') });
	assert.deepEqual(stateOf(m.one), before);

	const { head, edits, 'head-at': headAt, ...rest } = bundle;
	assert.equal(head, git(m.one, 'rev-parse', 'HEAD'));
	assert.ok(edits && Date.parse(headAt));
	assert.deepEqual(rest, {
		schema: 1,
		project: 'local/app',
		branch: 'feat/x',
		commits: 2,
		base: [git(m.one, 'rev-parse', 'origin/main')],
		task: 'feat-x',
		made: '2026-12-13T10:00:00.000Z',
		untracked: { names: ['untracked.txt'], more: 0 },
		'left-out': [],
	});

	assert.deepEqual(apply(m), { commits: 2, edits: true });
	assert.equal(git(m.two, 'rev-parse', 'feat/x'), head);
	assert.equal(git(m.two, 'log', '--format=%s', 'origin/main..'), 'the second\nthe first');
	for (const path of ['a.txt', 'sub/b.txt', 'c.txt', 'new file ü.txt', 'run.sh', 'link']) assert.equal(read(m.two, path), read(m.one, path), path);
	assert.ok(!existsSync(join(m.two, 'gone.txt')) && !existsSync(join(m.two, 'untracked.txt')));
	// Nothing is staged, and git knows the new files, so the next bundle takes them along.
	assert.deepEqual(statusOf(m.two), [' M a.txt', ' D gone.txt', ' A link', ' A "new file \\303\\274.txt"', ' A run.sh', ' M sub/b.txt']);
	assert.equal(git(m.two, 'diff', 'HEAD', '--stat'), git(m.one, 'diff', 'HEAD', '--stat'));
	// No ref of the bundle stays, on either side.
	assert.doesNotMatch(git(m.two, 'for-each-ref') + git(m.one, 'for-each-ref'), /kalfa/);
});

test('the work goes on on the second machine and comes back to the first one', async () => {
	const m = machines();
	commit(m.one, { 'a.txt': 'first\n' });
	write(m.one, { 'new.txt': 'new\n' });
	git(m.one, 'add', 'new.txt');
	await made(m);
	apply(m);
	commit(m.two, { 'a.txt': 'second\n' });
	write(m.two, { 'new.txt': 'new, changed on two\n' });
	const bundle = await made(m, {}, m.two);
	// The first machine still has its edits: they go only when someone puts them away.
	assert.throws(() => applyCodeBundle(m.one, m.bundle, bundle, SOURCE), /has changes of its own that are not committed: new\.txt/);
	git(m.one, 'reset', '-q', '--hard');
	assert.deepEqual(applyCodeBundle(m.one, m.bundle, bundle, SOURCE), { commits: 1, edits: true });
	assert.equal(read(m.one, 'a.txt'), 'second\n');
	assert.equal(read(m.one, 'new.txt'), 'new, changed on two\n');
});

test('new files that git ignores, a file in place of a folder and a folder in place of a file come whole, and go back as they came', async () => {
	const m = machines({ 'folder/in.txt': 'in\n' });
	write(m.one, { 'forced.env': 'A=1\n' });
	git(m.one, 'rm', '-q', '-r', 'folder', 'gone.txt');
	write(m.one, { folder: 'a file now\n', 'gone.txt/in.txt': 'a folder now\n' });
	git(m.one, 'add', '--force', 'forced.env', 'folder', 'gone.txt/in.txt');
	const bundle = await made(m);
	apply(m);
	assert.equal(read(m.two, 'folder'), 'a file now\n');
	assert.equal(read(m.two, 'gone.txt/in.txt'), 'a folder now\n');
	assert.equal((await made(m, {}, m.two)).edits, bundle.edits);
});

test('only commits, only edits, or nothing that is unfinished', async () => {
	const m = machines();
	assert.deepEqual(await makeCodeBundle(m.one, m.bundle), { state: 'nothing', untracked: { names: [], more: 0 } });
	write(m.one, { 'untracked.txt': 'x' });
	// A file that was only touched is no edit.
	write(m.one, { 'a.txt': 'one\ntwo\nthree\n' });
	assert.deepEqual(await makeCodeBundle(m.one, m.bundle), { state: 'nothing', untracked: { names: ['untracked.txt'], more: 0 } });
	assert.ok(!existsSync(m.bundle));

	write(m.one, { 'a.txt': 'edited\n' });
	const edits = await made(m);
	assert.deepEqual([edits.commits, edits.base, edits.head], [0, [edits.head], git(m.one, 'rev-parse', 'origin/main')]);
	assert.deepEqual(apply(m), { commits: 0, edits: true });
	assert.deepEqual(statusOf(m.two), [' M a.txt']);

	git(m.one, 'commit', '-qam', 'the edit');
	git(m.two, 'reset', '-q', '--hard');
	const commits = await made(m);
	assert.deepEqual([commits.commits, commits.edits], [1, undefined]);
	assert.deepEqual(apply(m), { commits: 1, edits: false });
	assert.deepEqual(statusOf(m.two), []);
	assert.equal(git(m.two, 'rev-parse', 'HEAD'), commits.head);
	// A bundle that is here already changes nothing.
	assert.deepEqual(apply(m), { commits: 0, edits: false });
});

test('the same unfinished code gives the same commits, so a sync can tell that nothing changed', async () => {
	const m = machines();
	unfinished(m.one);
	const [first, second] = [await made(m), await made(m)];
	assert.deepEqual([second.head, second.edits], [first.head, first.edits]);
	write(m.one, { 'a.txt': 'again\n' });
	assert.notEqual((await made(m)).edits, first.edits);
});

test('an edit in the same second as the last git add is seen, though its size and time are those in the index', async () => {
	const m = machines();
	const second = Math.floor(Date.now() / 1000) - 10;
	git(m.one, 'config', 'core.trustctime', 'false');
	write(m.one, { 'a.txt': 'AAAA\n' });
	utimesSync(join(m.one, 'a.txt'), second, second);
	git(m.one, 'add', 'a.txt');
	write(m.one, { 'a.txt': 'BBBB\n' });
	utimesSync(join(m.one, 'a.txt'), second, second);
	utimesSync(join(m.one, '.git/index'), second, second);
	await made(m);
	apply(m);
	assert.equal(read(m.two, 'a.txt'), 'BBBB\n');
});

test('a branch that origin has: the bundle holds only what origin does not', async () => {
	const m = machines();
	commit(m.one, { 'a.txt': 'pushed\n' });
	git(m.one, 'push', '-q', '-u', 'origin', 'feat/x');
	const pushed = git(m.one, 'rev-parse', 'HEAD');
	commit(m.one, { 'a.txt': 'not pushed\n' });
	const bundle = await made(m);
	assert.deepEqual([bundle.commits, bundle.base], [1, [pushed]]);

	// The second machine has not fetched: it is told which commits it needs, and then the branch moves forward over both.
	assert.deepEqual(missingBase(m.two, bundle), [pushed]);
	assert.throws(() => apply(m), /stands on commits that are not here \(\w{10}\); run git fetch origin/);
	git(m.two, 'fetch', '-q', 'origin');
	assert.deepEqual(missingBase(m.two, bundle), []);
	assert.deepEqual(apply(m), { commits: 2, edits: false });
});

test('a worktree that kalfa makes for the Task starts at a commit the bundle stands on, though main went on', async () => {
	const m = machines();
	commit(m.one, { 'a.txt': 'work\n' });
	const bundle = await made(m);
	// Origin's main goes on, and the second machine has no branch yet.
	git(m.two, 'switch', '-q', 'main');
	git(m.two, 'branch', '-q', '-D', 'feat/x');
	const seed = join(m.dir, 'seed');
	commit(seed, { 'later.txt': 'later\n' });
	git(m.origin, 'fetch', '-q', seed, 'main:main');
	const { path } = prepareWorktree(m.two, bundle.branch, undefined, bundle.base[0]);
	assert.deepEqual(applyCodeBundle(path, m.bundle, bundle, SOURCE), { commits: 1, edits: false });
	assert.equal(git(path, 'rev-parse', 'feat/x'), bundle.head);
});

test('origin without a default branch here, and one that has nothing yet', async () => {
	const m = machines();
	git(m.one, 'remote', 'set-head', 'origin', '--delete');
	commit(m.one, { 'a.txt': 'work\n' });
	assert.equal((await made(m)).commits, 1);

	// Nothing is on origin: the bundle holds the whole history and stands on no commit.
	git(m.one, 'update-ref', '-d', 'refs/remotes/origin/main');
	const whole = await made(m);
	assert.deepEqual([whole.commits, whole.base], [2, []]);
	assert.deepEqual(missingBase(m.two, whole), []);
	assert.deepEqual(apply(m), { commits: 1, edits: false });
});

test('a merge of main into the branch: main\'s own commits stay out, and the merge comes whole', async () => {
	const m = machines();
	commit(m.one, { 'c.txt': 'mine\n' });
	const seed = join(m.dir, 'seed');
	const later = commit(seed, { 'a.txt': 'from main\n' });
	git(m.origin, 'fetch', '-q', seed, 'main:main');
	git(m.one, 'fetch', '-q');
	git(m.one, 'merge', '-q', '--no-edit', 'origin/main');
	const bundle = await made(m);
	assert.equal(bundle.commits, 2);
	assert.deepEqual([...bundle.base].sort(), [later, git(m.one, 'rev-parse', `${later}^`)].sort());
	git(m.two, 'fetch', '-q');
	assert.deepEqual(apply(m), { commits: 3, edits: false });
	assert.equal(git(m.two, 'rev-parse', 'HEAD^2'), later);
});

test('a checkout that cannot go on elsewhere as it is gives no bundle and the reason', async (t) => {
	await t.test('no branch', async () => {
		const m = machines();
		git(m.one, 'switch', '-q', '--detach');
		commit(m.one, { 'a.txt': 'x\n' });
		assert.equal(await stopped(m), 'it is on no branch');
	});
	await t.test('no commit', async () => {
		const m = machines();
		git(m.one, 'switch', '-q', '--orphan', 'fresh');
		write(m.one, { 'a.txt': 'x\n' });
		git(m.one, 'add', 'a.txt');
		assert.equal(await stopped(m), 'the branch fresh has no commit yet');
	});
	await t.test('no origin', async () => {
		const m = machines();
		git(m.one, 'remote', 'rename', 'origin', 'upstream');
		write(m.one, { 'a.txt': 'x\n' });
		assert.equal(await stopped(m), 'the repository has no origin');
	});
	for (const [command, reason] of [
		['merge', 'a merge is not finished there'],
		['rebase', 'a rebase is not finished there'],
	] as const) {
		await t.test(command, async () => {
			const m = machines();
			commit(m.one, { 'a.txt': 'mine\n' });
			git(m.one, 'switch', '-q', '-c', 'other', 'origin/main');
			commit(m.one, { 'a.txt': 'theirs\n' });
			git(m.one, 'switch', '-q', 'feat/x');
			assert.throws(() => git(m.one, command, 'other'));
			assert.equal(await stopped(m), reason);
		});
	}
	await t.test('a stash that did not fit', async () => {
		const m = machines();
		write(m.one, { 'a.txt': 'stashed\n' });
		git(m.one, 'stash', '-q');
		commit(m.one, { 'a.txt': 'committed\n' });
		assert.throws(() => git(m.one, 'stash', 'pop'));
		assert.equal(await stopped(m), 'git could not merge a.txt');
	});
});

test('a secret stops the bundle, in an edit, in a commit, in a commit that a later one took back and in a message, and is never told', async () => {
	const token = githubToken();
	const cases: Record<string, (root: string) => void> = {
		'src/edit.ts:2 (github)': (root) => {
			write(root, { 'src/edit.ts': `// a\nconst t = "${token}";\n` });
			git(root, 'add', 'src/edit.ts');
		},
		// The lines above it did not change, and the number is the one in the file.
		'a.txt:4 (github)': (root) => write(root, { 'a.txt': `one\ntwo\nthree\n${token}\n` }),
		'c.txt:1 (github)': (root) => void commit(root, { 'c.txt': `${token}\n` }),
		'bytes.bin:1 (github)': (root) => void commit(root, { 'bytes.bin': Buffer.concat([Buffer.from([0, 1, 2, 0xff]), Buffer.from(` ${token} `), Buffer.from([0])]) }),
		'back.txt:1 (github)': (root) => {
			commit(root, { 'back.txt': `${token}\n` });
			commit(root, { 'back.txt': 'nothing\n' });
		},
		'the message': (root) => void commit(root, { 'c.txt': 'c\n' }, `use it\n\nwith ${token}`),
	};
	for (const [where, unsafe] of Object.entries(cases)) {
		const m = machines();
		unsafe(m.one);
		const result = await makeCodeBundle(m.one, m.bundle);
		assert.ok(result.state === 'stopped', where);
		assert.equal(result.findings.length, 1, where);
		assert.ok(result.reason.replace(/ in commit \w{10}/, '').startsWith(`the secret scan stopped it: ${where}`), result.reason);
		assert.ok(!JSON.stringify(result).includes(token.slice(4, 14)));
		assert.ok(!existsSync(m.bundle));
	}
});

test('a secret that origin has already, and one that a merge brings from origin, stop nothing', async () => {
	const m = machines({ 'old.txt': `one\n${githubToken()}\n` });
	write(m.one, { 'old.txt': `${read(m.one, 'old.txt')}three\n` });
	assert.equal((await made(m)).commits, 0);
	git(m.one, 'commit', '-qam', 'three');
	const seed = join(m.dir, 'seed');
	commit(seed, { 'other.txt': githubToken('another') });
	git(m.origin, 'fetch', '-q', seed, 'main:main');
	git(m.one, 'fetch', '-q');
	git(m.one, 'merge', '-q', '--no-edit', 'origin/main');
	assert.equal((await made(m)).commits, 2);
});

test('limits: an edit of a large file is left out and named, and a commit that holds one, much text or a large bundle stops it', async () => {
	const limits = { file: 1000 };
	const m = machines({ 'large.dat': 'old\n' });
	write(m.one, { 'large.dat': 'x'.repeat(2000), 'a.txt': 'edit\n', 'large-new.dat': 'y'.repeat(2000) });
	git(m.one, 'add', 'large-new.dat');
	const before = stateOf(m.one);
	const bundle = await made(m, { limits });
	assert.deepEqual(stateOf(m.one), before);
	assert.deepEqual(bundle['left-out'], [
		{ path: 'large-new.dat', why: 'large' },
		{ path: 'large.dat', why: 'large' },
	]);
	apply(m);
	assert.deepEqual(statusOf(m.two), [' M a.txt']);
	assert.equal(read(m.two, 'large.dat'), 'old\n');

	const only = machines({ 'large.dat': 'old\n' });
	write(only.one, { 'large.dat': 'x'.repeat(2000) });
	assert.equal(await stopped(only, { limits }), 'only files changed that cannot go with it: large.dat (large)');

	const committed = machines();
	commit(committed.one, { 'large.dat': 'x'.repeat(2 * 1024 * 1024) });
	assert.match(await stopped(committed, { limits: { file: 1024 * 1024 } }), /^a commit that is not pushed holds large\.dat \(2\.0 MB\), and a file can have 1\.0 MB$/);
	assert.match(await stopped(committed, { limits: { change: 1024 * 1024 } }), /^the change has more than 1\.0 MB of text$/);
	assert.match(await stopped(committed, { limits: { bundle: 100 } }), /and a Code bundle can have/);
});

test('git-lfs and submodules: git has a pointer only, so the files are named and their edits left out, and git-lfs does not run', async () => {
	const pointerTo = (content: string) => `version https://git-lfs.github.com/spec/v1\noid sha256:${createHash('sha256').update(content).digest('hex')}\nsize ${content.length}\n`;
	const byPath = (found: CodeBundle) => Object.fromEntries(found['left-out'].map(({ path, why }) => [path, why]));
	// A git-lfs of this machine is in its settings, and the one of the test has to run instead of it.
	const alone = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
	const m = await withEnv(alone, async () => {
		const all = machines({ '.gitattributes': '*.psd filter=lfs\n', 'old.psd': pointerTo('old picture') });
		// What git-lfs does when git looks at a file: it gives the pointer, and keeps the content in .git.
		const [clean, ran] = [join(all.dir, 'lfs-clean'), join(all.dir, 'lfs-ran')];
		writeFileSync(clean, `#!/usr/bin/env bash\ntouch '${ran}'\ncat >/dev/null\nprintf '%s' '${pointerTo('the picture')}'\n`);
		chmodSync(clean, 0o755);
		git(all.one, 'config', 'filter.lfs.clean', `'${clean}'`);
		git(all.one, 'config', 'filter.lfs.required', 'true');
		commit(all.one, { 'committed.psd': 'the picture' });
		git(all.one, 'submodule', '--quiet', 'add', join(all.dir, 'origin.git'), 'vendor/lib');
		git(all.one, 'commit', '-qm', 'a submodule');
		write(all.one, { 'old.psd': 'new picture', 'a.txt': 'edit\n' });
		commit(join(all.one, 'vendor/lib'), { 'a.txt': 'in the submodule\n' });
		rmSync(ran);
		const before = stateOf(all.one);
		assert.deepEqual(byPath(await made(all)), { 'committed.psd': 'lfs', 'old.psd': 'lfs', 'vendor/lib': 'submodule' });
		assert.deepEqual(stateOf(all.one), before);
		assert.ok(!existsSync(ran));
		return all;
	});
	// With the git-lfs of this machine, where it has one: it does not look for the content.
	assert.deepEqual(apply(m), { commits: 2, edits: true });
	assert.deepEqual(statusOf(m.two), [' M a.txt']);
	assert.equal(read(m.two, 'committed.psd'), pointerTo('the picture'));

	// Origin has the pointers now: only what changed since is named, and not a file that was written again as it was.
	await withEnv(alone, async () => {
		git(m.one, 'push', '-q', 'origin', 'feat/x');
		write(m.one, { 'committed.psd': 'the picture' });
		assert.deepEqual(byPath(await made(m)), { 'old.psd': 'lfs', 'vendor/lib': 'submodule' });
	});
});

test('a filter of the repository runs, so a file that it encrypts does not travel as plain text', async () => {
	const m = machines({ '.gitattributes': '*.secret filter=hide\n' });
	git(m.one, 'config', 'filter.hide.clean', 'tr a-z b-za');
	write(m.one, { 'x.secret': 'abc\n' });
	git(m.one, 'add', 'x.secret');
	write(m.one, { 'x.secret': 'hello\n' });
	await made(m);
	apply(m);
	// The second machine has no such filter, so it shows what was sent.
	assert.equal(read(m.two, 'x.secret'), 'ifmmp\n');
});

test('untracked files: named one by one up to a limit, the ignored ones never', async () => {
	const m = machines();
	write(m.one, { 'a.txt': 'edit\n', 'ignored/secret-name': 'x', 'k.env': 'x', ...Object.fromEntries(Array.from({ length: 205 }, (_, n) => [`new/${String(n).padStart(3, '0')}`, 'x'])) });
	const { untracked } = await made(m);
	assert.deepEqual([untracked.names.length, untracked.names[0], untracked.more], [200, 'new/000', 5]);
	assert.doesNotMatch(readFileSync(manifestPath(m.bundle), 'utf8'), /secret-name|k\.env/);
});

test("what starts kalfa and the Operator's settings change nothing: a hook's GIT_ variables, hooks, signing, odd diffs", async () => {
	const m = machines();
	unfinished(m.one);
	// The git that starts kalfa here works in the other checkout, on another branch.
	git(m.two, 'switch', '-q', 'main');
	const hooks = join(m.dir, 'hooks');
	for (const hook of ['post-checkout', 'post-merge', 'reference-transaction', 'post-index-change', 'fsmonitor']) {
		write(hooks, { [hook]: `#!/bin/sh\ntouch '${m.dir}/hook-ran'\n` });
		chmodSync(join(hooks, hook), 0o755);
	}
	for (const root of [m.one, m.two]) {
		for (const [key, value] of Object.entries({ 'core.hooksPath': hooks, 'core.fsmonitor': join(hooks, 'fsmonitor'), 'commit.gpgSign': 'true', 'gpg.program': 'false', 'diff.noprefix': 'true', 'diff.external': 'false', 'color.ui': 'always', 'diff.renames': 'copies', 'log.showSignature': 'true', 'merge.ff': 'false', 'core.splitIndex': 'true', 'submodule.recurse': 'true' })) git(root, 'config', key, value);
	}
	const before = stateOf(m.one);
	const inherited = { GIT_DIR: join(m.two, '.git'), GIT_INDEX_FILE: join(m.two, '.git/index'), GIT_WORK_TREE: m.two };
	assert.equal((await withEnv(inherited, () => made(m))).branch, 'feat/x');
	git(m.two, '-c', `core.hooksPath=${tempDir()}`, '-c', 'core.fsmonitor=false', 'switch', '-q', 'feat/x');
	apply(m);
	assert.deepEqual(stateOf(m.one), before);
	assert.ok(!existsSync(join(m.dir, 'hook-ran')));
	assert.equal(read(m.two, 'sub/b.txt'), 'staged, then changed\n');
});

test('a run that fails leaves the checkout and the temporary folder as they were', async () => {
	const m = machines();
	unfinished(m.one);
	const before = stateOf(m.one);
	const temp = tempDir();
	await withEnv({ TMPDIR: temp }, async () => {
		const fails = async () => {
			throw new KalfaError('the scan broke');
		};
		await assert.rejects(makeCodeBundle(m.one, m.bundle, { scan: fails }), /the scan broke/);
		assert.deepEqual(readdirSync(temp), []);
		await made(m);
		assert.deepEqual(readdirSync(temp), []);
	});
	assert.deepEqual(stateOf(m.one), before);
});

test('two worktrees of one repository at the same moment give two bundles, each of its own code', async () => {
	const m = machines();
	const linked = join(m.dir, 'one', 'app.worktrees', 'y');
	git(m.one, 'worktree', 'add', '-q', '-b', 'feat/y', linked, 'origin/main');
	for (const [root, name] of [[m.one, 'x'], [linked, 'y']] as const) {
		commit(root, { [`${name}.txt`]: `${name}\n` });
		write(root, { 'a.txt': `edited in ${name}\n` });
	}
	const before = stateOf(join(m.dir, 'one'));
	const script = `const { makeCodeBundle } = await import(${JSON.stringify(join(import.meta.dirname, 'make-bundle.ts'))});
		const [root, dir] = process.argv.slice(1);
		for (let n = 0; n < 5; n++) { const { state } = await makeCodeBundle(root, dir); if (state !== 'made') process.exit(1); }`;
	const run = (root: string, dir: string) => new Promise<number | null>((done) => spawn(process.execPath, ['--input-type=module', '-e', script, root, dir], { stdio: 'inherit' }).on('close', done));
	const dirs = ['x', 'y'].map((name) => join(m.dir, 'bundles', name)) as [string, string];
	assert.deepEqual(await Promise.all([run(m.one, dirs[0]), run(linked, dirs[1])]), [0, 0]);
	assert.deepEqual(stateOf(join(m.dir, 'one')), before);
	assert.deepEqual(dirs.map((dir) => readCodeBundle(dir)!.branch), ['feat/x', 'feat/y']);
	applyCodeBundle(m.two, dirs[0], readCodeBundle(dirs[0])!, SOURCE);
	assert.equal(read(m.two, 'a.txt'), 'edited in x\n');
	assert.ok(!existsSync(join(m.two, 'y.txt')));
});

test('a clone with a part of the history, and one that fetches files when it needs them, give a bundle too', async () => {
	const m = machines();
	git(m.origin, 'config', 'uploadpack.allowFilter', 'true');
	commit(join(m.dir, 'seed'), { 'a.txt': 'deeper\n' });
	git(m.origin, 'fetch', '-q', join(m.dir, 'seed'), 'main:main');
	git(m.two, 'fetch', '-q');
	for (const option of ['--depth=1', '--filter=blob:none']) {
		const clone = join(m.dir, option, 'app');
		git(m.dir, 'clone', '-q', option, `file://${m.origin}`, clone);
		git(clone, 'switch', '-q', '-c', 'feat/x');
		commit(clone, { 'a.txt': `work with ${option}\n` });
		write(clone, { 'sub/b.txt': 'edit\n' });
		assert.equal((await made(m, {}, clone)).commits, 1, option);
		git(m.two, 'reset', '-q', '--hard', 'origin/main');
		assert.deepEqual(apply(m), { commits: 1, edits: true });
		assert.equal(read(m.two, 'a.txt'), `work with ${option}\n`);
	}
});

test('a bundle is refused where something could get lost, and nothing changes', async (t) => {
	const nothing = () => {};
	const cases: Record<string, { reason: RegExp; prepare: (two: string) => void; bundle?: Partial<CodeBundle> }> = {
		'a branch that went on': { reason: /the branch feat\/x went on here: it has 1 commit\(s\) that the Code bundle does not have/, prepare: (two) => commit(two, { 'd.txt': 'd\n' }) },
		'an edit': { reason: /has changes of its own that are not committed: a\.txt/, prepare: (two) => write(two, { 'a.txt': 'mine\n' }) },
		'a staged file': {
			reason: /has changes of its own that are not committed: mine\.txt/,
			prepare: (two) => {
				write(two, { 'mine.txt': 'mine\n' });
				git(two, 'add', 'mine.txt');
			},
		},
		'an untracked file in the way': { reason: /files that git does not know and the Code bundle brings: c\.txt/, prepare: (two) => write(two, { 'c.txt': 'mine\n' }) },
		'an ignored file in the way, which git itself would write over': { reason: /files that git does not know and the Code bundle brings: c\.txt/, prepare: (two) => write(two, { '.git/info/exclude': 'c.txt\n', 'c.txt': 'mine\n' }) },
		'a merge that waits for its commit': {
			reason: /has an unfinished merge; end it there first/,
			prepare: (two) => {
				git(two, 'switch', '-q', '-c', 'other');
				commit(two, { 'd.txt': 'd\n' });
				git(two, 'switch', '-q', 'feat/x');
				git(two, 'merge', '-q', '--no-commit', '--strategy=ours', 'other');
			},
		},
		'another branch': { reason: /is of the branch feat\/x, and .* is on feat\/z/, prepare: (two) => git(two, 'switch', '-q', '-c', 'feat/z') },
		'another project': { reason: /is of local\/other, and .* is a checkout of local\/app/, prepare: nothing, bundle: { project: 'local/other' } },
		'a git bundle that is not the one of the manifest': { reason: /does not hold the commits that its bundle\.yaml names/, prepare: nothing, bundle: { edits: 'a'.repeat(40) } },
	};
	const contentOf = (root: string) => Object.entries(stateOf(root)).filter(([path]) => !path.startsWith('.git/') || path.startsWith('.git/refs/') || path === '.git/index');
	for (const [name, { reason, prepare, bundle }] of Object.entries(cases)) {
		await t.test(name, async () => {
			const m = machines();
			unfinished(m.one);
			const found = await made(m);
			prepare(m.two);
			const before = contentOf(m.two);
			assert.throws(() => apply(m, { ...found, ...bundle }), reason);
			assert.deepEqual(contentOf(m.two), before);
		});
	}
});

test('an untracked file where the bundle brings a folder is in the way, and one beside its files is not', async () => {
	const m = machines();
	commit(m.one, { 'folder/new.txt': 'new\n' });
	await made(m);
	write(m.two, { '.git/info/exclude': 'folder\n', folder: 'a file of mine\n', 'beside.txt': 'mine\n' });
	assert.throws(() => apply(m), /the Code bundle brings: folder;/);
	renameSync(join(m.two, 'folder'), join(m.two, 'kept'));
	apply(m);
	assert.equal(read(m.two, 'folder/new.txt'), 'new\n');
	assert.equal(read(m.two, 'beside.txt'), 'mine\n');
});

test('a bundle folder without its manifest is none, and a manifest is checked before git sees what it names', async () => {
	const m = machines();
	assert.equal(readCodeBundle(m.bundle), undefined);
	unfinished(m.one);
	await made(m);
	const good = readFileSync(manifestPath(m.bundle), 'utf8');
	for (const [from, to, problem] of [
		['branch: feat/x', 'branch: --upload-pack=x', /a branch name/],
		['project: local/app', 'project: ../app', /a project key/],
		['schema: 1', 'schema: 2', /newer than this kalfa reads/],
		[/head: \w+/, 'head: HEAD', /a full commit hash/],
	] as const) {
		writeFileSync(manifestPath(m.bundle), good.replace(from, to));
		assert.throws(() => readCodeBundle(m.bundle), problem);
	}
	writeFileSync(manifestPath(m.bundle), good);
	const bundle = readCodeBundle(m.bundle)!;
	const breaks = () => {
		throw new Error('the disk is full');
	};
	assert.throws(() => writeCodeBundle(m.bundle, bundle, breaks), /the disk is full/);
	assert.equal(readCodeBundle(m.bundle), undefined);
});
