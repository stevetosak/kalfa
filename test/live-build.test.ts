import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeAdapter } from '../src/adapters/claude/adapter.ts';
import { defaultBranch } from '../src/core/git.ts';
import { ALLOW_LIVE_BUILD, buildVerdict, guardBuild, type LiveUse, liveUses } from '../src/core/live-build.ts';
import { tempDir, tempRepo } from './helpers.ts';

const adapters = [claudeAdapter];
const hookUse: LiveUse = { by: 'the claude hooks', file: '/k/dist/kalfa-hook' };

/** A HOME whose Claude settings run `program` as kalfa's hook, beside another tool's hook. */
function homeRunning(program: string): string {
	const home = tempDir();
	mkdirSync(join(home, '.claude'));
	const hooks = { SessionStart: [{ hooks: [{ type: 'command', command: '/other/tool.sh' }, { type: 'command', command: `${program} claude session.start` }] }] };
	writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ hooks }));
	return home;
}

/** A folder on PATH whose `kalfa` links to `target`. */
function binLinkingTo(target: string): string {
	const bin = tempDir();
	symlinkSync(target, join(bin, 'kalfa'));
	return bin;
}

function git(root: string, ...args: string[]): void {
	const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
	execFileSync('git', ['-C', root, ...args], { env, stdio: 'ignore' });
}

/** A package with a dist/ in a git repository with one commit on `branch`. */
function packageRepo(branch = 'main'): string {
	const root = tempDir();
	mkdirSync(join(root, 'dist'));
	writeFileSync(join(root, 'dist/kalfa-hook'), '');
	writeFileSync(join(root, 'dist/kalfa.mjs'), '');
	git(root, 'init', '-q', '-b', branch);
	git(root, 'commit', '-q', '--allow-empty', '-m', 'first');
	return root;
}

test('a build goes on when nothing runs the dist/ folder, or on the default branch', () => {
	assert.deepEqual(buildVerdict([], 'feat/x', 'main', false), { build: true });
	assert.deepEqual(buildVerdict([hookUse], 'main', 'main', false), { build: true });
});

test('a build of another branch into a live dist/ is refused, with each live use, the branch, the worktree way and the override', () => {
	const pathUse = { by: 'kalfa on PATH (/bin/kalfa)', file: '/k/dist/kalfa.mjs' };
	const verdict = buildVerdict([hookUse, pathUse], 'feat/x', 'main', false);
	assert.equal(verdict.build, false);
	const reason = verdict.build ? '' : verdict.reason;
	assert.match(reason, /the claude hooks: \/k\/dist\/kalfa-hook/);
	assert.match(reason, /kalfa on PATH \(\/bin\/kalfa\): \/k\/dist\/kalfa\.mjs/);
	assert.match(reason, /the branch feat\/x, not main/);
	assert.match(reason, /git worktree add --detach/);
	assert.match(reason, new RegExp(`${ALLOW_LIVE_BUILD}=1`));
	const detached = buildVerdict([hookUse], undefined, 'main', false);
	assert.match(detached.build ? '' : detached.reason, /a detached HEAD, not main/);
});

test(`${ALLOW_LIVE_BUILD}=1 builds a branch into a live dist/ with a warning`, () => {
	const verdict = buildVerdict([hookUse], 'feat/x', 'main', true);
	assert.equal(verdict.build, true);
	assert.match(verdict.build ? (verdict.warning ?? '') : '', /makes the branch feat\/x the kalfa of every session; build main here again/);
});

test("the Claude hooks and kalfa on PATH are live uses of a dist/ folder, also through a symbolic link; another folder's are not", () => {
	const pkg = tempRepo({ 'dist/kalfa-hook': '', 'dist/kalfa.mjs': '' });
	const linked = join(tempDir(), 'pkg');
	symlinkSync(pkg, linked);
	const env = { HOME: homeRunning(join(linked, 'dist/kalfa-hook')), PATH: `/no/such/dir:${binLinkingTo(join(pkg, 'dist/kalfa.mjs'))}` };
	const bin = env.PATH.split(':')[1]!;
	assert.deepEqual(liveUses(join(pkg, 'dist'), env, adapters), [
		{ by: 'the claude hooks', file: join(linked, 'dist/kalfa-hook') },
		{ by: `kalfa on PATH (${join(bin, 'kalfa')})`, file: realpathSync(join(pkg, 'dist/kalfa.mjs')) },
	]);
	const other = tempRepo({ 'dist/kalfa-hook': '' });
	assert.deepEqual(liveUses(join(other, 'dist'), env, adapters), []);
	assert.deepEqual(liveUses(join(tempDir(), 'dist'), env, adapters), [], 'no dist/ folder: nothing runs it');
});

test('a settings file that is not JSON names no live use, and the build is not stopped by it', () => {
	const pkg = tempRepo({ 'dist/kalfa-hook': '' });
	const home = tempDir();
	mkdirSync(join(home, '.claude'));
	writeFileSync(join(home, '.claude/settings.json'), '{ not json');
	assert.deepEqual(liveUses(join(pkg, 'dist'), { HOME: home, PATH: '' }, adapters), []);
});

test('the guard reads the branch and the live uses of a real checkout', () => {
	const root = packageRepo();
	const env = { HOME: homeRunning(join(root, 'dist/kalfa-hook')), PATH: '' };
	assert.deepEqual(guardBuild(root, env, adapters), { build: true });
	git(root, 'switch', '-q', '-c', 'feat/x');
	assert.equal(guardBuild(root, env, adapters).build, false);
	assert.equal(guardBuild(root, { ...env, [ALLOW_LIVE_BUILD]: '1' }, adapters).build, true);
	assert.deepEqual(guardBuild(root, { HOME: tempDir(), PATH: '' }, adapters), { build: true }, 'a checkout nothing runs, such as CI or a scratch worktree');
});

test("the default branch is origin's HEAD, else main or master, whichever is there", () => {
	assert.equal(defaultBranch(packageRepo('master')), 'master');
	assert.equal(defaultBranch(packageRepo('main')), 'main');
	const root = packageRepo('main');
	git(root, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
	git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
	assert.equal(defaultBranch(root), 'trunk');
});
