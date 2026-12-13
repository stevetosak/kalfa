// A Memory home that a person has to repair first: a write is refused with the
// reason and changes nothing, and the reads of the healthy files go on.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitHome, homeProblems, personalLayer, projectLayerOfKey, recordPath, scanLayer } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { seedRecord, tempDir } from './helpers.ts';

/** A home with one record per layer, and a branch `other` that changed the personal one in another way. */
function parted() {
	const env = { HOME: tempDir() };
	const home = memoryHome(env);
	const layers = { personal: personalLayer(home), project: projectLayerOfKey(home, 'example.org/team/app') };
	const git = (...args: string[]) => spawnSync('git', ['-C', home, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.editor=true', ...args], { encoding: 'utf8' });
	seedRecord(layers.personal, 'shared', { type: 'fact', summary: 'As it was.' });
	seedRecord(layers.project, 'healthy', { type: 'fact', summary: 'Not in conflict.' });
	const main = git('branch', '--show-current').stdout.trim();
	git('checkout', '-q', '-b', 'other');
	seedRecord(layers.personal, 'shared', { type: 'fact', summary: 'As the other machine has it.' });
	git('checkout', '-q', main);
	seedRecord(layers.personal, 'shared', { type: 'fact', summary: 'As this machine has it.' });
	const file = recordPath(layers.personal, 'shared');
	const write = () => commitHome(home, { write: [{ path: join(home, 'new.md'), text: 'new\n' }] }, 'new');
	return { home, layers, git, file, write };
}

type Parted = ReturnType<typeof parted>;

/** Every file of the home with its text, the commit and git's index: what a refused write must leave as it is. */
function stateOf({ home, git }: Parted) {
	const files = (readdirSync(home, { recursive: true, withFileTypes: true }))
		.filter((e) => e.isFile() && !join(e.parentPath, e.name).startsWith(join(home, '.git')))
		.map((e) => join(e.parentPath, e.name))
		.sort();
	return { files: files.map((path) => [path, readFileSync(path, 'utf8')]), head: git('rev-parse', 'HEAD', 'refs/heads/other').stdout, index: git('ls-files', '--stage').stdout, status: git('status', '--porcelain').stdout };
}

function assertRefused(on: Parted, reason: RegExp): void {
	const before = stateOf(on);
	assert.throws(on.write, (error: Error) => error.message.startsWith('Memory home: this change was not written: ') && reason.test(error.message));
	assert.deepEqual(stateOf(on), before);
	assert.match(homeProblems(on.home).join('\n'), reason);
	assert.deepEqual(scanLayer(on.layers.project).records.map((r) => r.id), ['healthy'], 'the healthy layer is still read');
}

function assertWrites(on: Parted): void {
	on.write();
	assert.equal(on.git('status', '--porcelain').stdout, '');
	assert.deepEqual(homeProblems(on.home), []);
}

for (const [what, start] of [
	['merge', ['merge', '-q', 'other']],
	['rebase', ['rebase', '-q', 'other']],
	['cherry-pick', ['cherry-pick', 'other']],
] as const) {
	test(`a write in a home with an unfinished ${what} is refused, and works after its --abort`, () => {
		const on = parted();
		assert.notEqual(on.git(...start).status, 0, 'it stops at the conflict');
		assertRefused(on, new RegExp(`has an unfinished ${what} \\(in conflict: personal/shared\\.md\\); end it there with git ${what} --continue or git ${what} --abort`));
		assert.equal(on.git(what, '--abort').status, 0);
		assertWrites(on);
	});
}

test('a merge that only waits for its commit is refused too, and works after its --continue', () => {
	const on = parted();
	on.git('merge', '-q', 'other');
	writeFileSync(on.file, readFileSync(on.file, 'utf8').replace(/^<{7}.*\n(.*\n)={7}\n.*\n>{7}.*\n/m, '$1'));
	on.git('add', '-A');
	assertRefused(on, /has an unfinished merge; end it/);
	assert.equal(on.git('merge', '--continue').status, 0);
	assertWrites(on);
});

test('a stash that met a conflict is refused, by the files git could not merge and then by the markers left in them', () => {
	const on = parted();
	const text = readFileSync(on.file, 'utf8');
	writeFileSync(on.file, text.replace('this machine', 'a hand'));
	on.git('stash');
	writeFileSync(on.file, text.replace('this machine', 'another hand'));
	on.git('commit', '-q', '-am', 'by hand');
	on.git('stash', 'pop');
	assertRefused(on, /has files that git could not merge: personal\/shared\.md; join the texts and git add each file there/);
	on.git('add', '-A');
	assertRefused(on, /has conflict markers in personal\/shared\.md; join the texts there, or git commit the file by hand when the lines are meant/);
	writeFileSync(on.file, text);
	assertWrites(on);
});

test('markers in a new file, also when one half of them is gone, refuse a write; a heading underline and a committed file with markers do not', () => {
	const on = parted();
	mkdirSync(join(on.home, 'requests'));
	const copy = join(on.home, 'requests', 'a copy.yaml');
	writeFileSync(copy, 'summary: one\n>>>>>>> theirs\n');
	assertRefused(on, /has conflict markers in requests\/a copy\.yaml;/);
	on.git('add', '-A');
	on.git('commit', '-q', '-m', 'a text on git');
	writeFileSync(join(on.home, 'page.md'), 'A title\n=======\n\nText with <<<<<<< in its line.\n');
	assertWrites(on);
	assert.equal(existsSync(copy), true);
});
