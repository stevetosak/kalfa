// What the Operator reads and types: `kalfa sync now` with a merge that waits, the
// bundle in place of a remote, and the questions of `kalfa sync init`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { main } from '../../src/cli/main.ts';
import type { Prompter } from '../../src/cli/prompter.ts';
import { filledOneHome, git as inRepo, LOCAL, SHARED } from '../../test/homes-fixtures.ts';
import { captureIo } from '../../test/helpers.ts';
import { syncCommands } from './command.ts';
import { git, inProject, type Machine, recordText, twoMachines } from './sync-fixtures.ts';
import { mergeDir } from './sync-folder.ts';

async function kalfa({ env }: Machine, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
	const io = captureIo(dirname(env.HOME!), env);
	const code = await main(['sync', ...(args.length ? args : ['now'])], io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

const PATH = inProject('same.md');

test('kalfa sync now says what moved; with a conflict it shows both texts and what to do, and the same command finishes the repair', async () => {
	const { one, two } = await twoMachines();
	assert.deepEqual(await kalfa(one), { code: 0, out: 'The Shared home is in step', err: '' });
	const long = (word: string) => recordText('A long one', Array.from({ length: 80 }, (_, i) => (i === 40 ? `the line of ${word}` : `line ${i}`)).join('\n'));
	one.write({ [PATH]: recordText('The text of one'), [inProject('long.md')]: long('one') });
	assert.equal((await kalfa(one)).out, 'The Shared home is in step: 1 commit went to the remote');
	two.write({ [PATH]: recordText('The text of two'), [inProject('long.md')]: long('two') });
	const stopped = await kalfa(two);
	assert.equal(stopped.code, 1);
	const { out } = stopped;
	assert.match(out, /^A merge waits for a person since \S+\. The live files are as they were/);
	assert.match(out, /\d\. projects\/github\.com\/o\/app\/same\.md: both machines changed it\nOn this machine:\n[^]*The text of two[^]*On the other one:\n[^]*The text of one/);
	assert.match(out, /long\.md: both machines changed it\nWhat differs \(- this machine, \+ the other one\):\n[^]*-the line of two\n {2}\+the line of one/);
	assert.doesNotMatch(out, /line 5$/m, 'a long text is not shown whole');
	const dir = mergeDir(two.home);
	assert.ok(out.includes(`in the worktree ${dir}: `));
	assert.equal((await kalfa(two)).out, out, 'it says the same until something is repaired');

	for (const path of [PATH, inProject('long.md')]) {
		writeFileSync(join(dir, path), recordText('The joined text'));
		git(dir, 'add', path);
	}
	assert.deepEqual(await kalfa(two), { code: 0, out: 'The Shared home is in step: 2 files of the Shared home changed here, 2 commits went to the remote', err: '' });
	assert.equal((await kalfa(two, 'drop')).out, 'No merge waits for a repair');
	assert.deepEqual(await kalfa(one), { code: 0, out: 'The Shared home is in step: 2 files of the Shared home changed here', err: '' });
});

test('a sync that fails says why, what waits and when the last one was; a machine that does not sync is told how to start', async () => {
	const { one, bare } = await twoMachines();
	await kalfa(one);
	one.write({ [PATH]: recordText('x') });
	git(dirname(bare), '-C', bare, 'config', 'core.repositoryformatversion', '9');
	const { code, out, err } = await kalfa(one);
	assert.deepEqual([code, out], [1, '']);
	assert.match(err, /^The sync did not come to its end: [^]+\nThe next one goes on\. 1 commit waits here\. Last sync: 20\d\d-/);
	const config = join(one.env.HOME!, '.config', 'kalfa', 'config.yaml');
	writeFileSync(config, 'schema: 1\nmodules: []\n');
	assert.match((await kalfa(one)).err, /this machine does not sync: kalfa sync init shows how it starts/);
	for (const args of [['export', 'x'], ['import', 'x']]) assert.match((await kalfa(one, ...args)).err, /this machine has no Shared home: kalfa sync init/);
	assert.equal((await kalfa(one, 'nonsense')).code, 2);
});

test('a bundle carries the home between two machines without a remote, merges like a fetch, stops like one, and goes to the remote later', async () => {
	const { root, one, two } = await twoMachines();
	const [file, config] = [join(root, 'home.bundle'), (m: Machine) => join(m.env.HOME!, '.config', 'kalfa', 'config.yaml')];
	const settings = readFileSync(config(two), 'utf8');
	writeFileSync(config(two), settings.replace('modules: [sync]', 'modules: []'));
	one.write({ [inProject('from-one.md')]: recordText('From one'), [PATH]: recordText('The text of one') });
	two.write({ [inProject('from-two.md')]: recordText('From two') });
	assert.match((await kalfa(one, 'export', 'home.bundle')).out, /The Shared home is in \S+home\.bundle, whole and readable/);
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.match((await kalfa(one, 'export', 'home.bundle')).err, /is there already/);
	assert.deepEqual(await kalfa(two, 'import', 'home.bundle'), { code: 0, out: 'The Shared home is in step: 2 files of the Shared home changed here', err: '' });
	assert.equal(two.read(PATH), recordText('The text of one'));
	assert.equal((await kalfa(two, 'import', 'home.bundle')).out, 'The Shared home is in step', 'a second time brings nothing');

	one.write({ [PATH]: recordText('Changed on one') });
	two.write({ [PATH]: recordText('Changed on two') });
	await kalfa(one, 'export', 'second.bundle');
	assert.equal((await kalfa(two, 'import', 'second.bundle')).code, 1);
	assert.match((await kalfa(two, 'import', 'second.bundle')).err, /a merge waits for a person already/);
	const dir = mergeDir(two.home);
	writeFileSync(join(dir, PATH), recordText('Joined'));
	git(dir, 'add', PATH);
	assert.match((await kalfa(two)).out, /This machine has no remote, so nothing was sent or fetched/);
	assert.equal(two.read(PATH), recordText('Joined'));

	writeFileSync(config(two), settings);
	assert.equal((await kalfa(two)).code, 0);
	assert.equal((await kalfa(one)).code, 0);
	assert.deepEqual(one.state().files, two.state().files);
});

test('a file that is no bundle, and one of another home, change nothing and hold up no later sync', async () => {
	const { root, one } = await twoMachines();
	writeFileSync(join(root, 'text'), 'no bundle');
	const before = one.state();
	assert.match((await kalfa(one, 'import', 'text')).err, /is no bundle of a Shared home/);
	const other = await twoMachines();
	other.one.write({ [PATH]: recordText('Of another home') });
	git(other.one.home, 'checkout', '-q', '--orphan', 'alone');
	git(other.one.home, 'commit', '-q', '-m', 'another beginning');
	await kalfa(other.one, 'export', join(root, 'other.bundle'));
	assert.match((await kalfa(one, 'import', 'other.bundle')).err, /no beginning in common/);
	assert.deepEqual(one.state(), before);
	assert.equal((await kalfa(one)).code, 0);
	assert.match((await kalfa(one, 'export')).err, /give one file/);
});

test('in a terminal init asks for the remote, the key and each owner, and shows what would leave; it still changes nothing', async () => {
	const world = await filledOneHome();
	inRepo(world.root, 'init', '-q', '--bare', join(world.root, 'remote.git'));
	const asked: string[] = [];
	const prompter = {
		input: async (message: string, options: { default?: string; validate?: (value: string) => string | true } = {}) => {
			asked.push(message);
			const answer = message.startsWith('The private repository') ? join(world.root, 'remote.git') : `!github.com/o/${LOCAL}* `;
			if (message.startsWith('The private repository')) assert.match(String(options.validate!('https://git.test/o/r')), /give the ssh URL/);
			else assert.match(String(options.validate!('/o')), /no pattern over project keys/);
			assert.equal(options.validate!(answer), true);
			return answer;
		},
		confirm: async (message: string) => {
			asked.push(message);
			return true;
		},
	} as unknown as Prompter;
	const io = captureIo(world.outside, world.env);
	assert.equal(await syncCommands.init!([], io, { threadsOf: () => [], outsideOf: () => [], sharedCheckouts: () => [], writeRules: () => [], prompter }), 0);
	assert.deepEqual(asked.map((message) => message.slice(0, 31)), ['The private repository for the S', 'Share the projects of github.com', 'More patterns, with a blank betw'].map((text) => text.slice(0, 31)));
	const out = io.stdout.join('\n');
	assert.match(out, new RegExp(`  github\\.com/o/${SHARED}: `));
	assert.match(out, new RegExp(`--share 'github\\.com/o/\\*' --share '!github\\.com/o/${LOCAL}\\*' --yes$`));
	assert.ok(!existsSync(join(world.home, '.local', 'share', 'kalfa', 'memory-shared')));
});
