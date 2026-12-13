// A Task's worktree is built before its session starts: the rule files and
// skills of the repository are there, git sees no change, and the session start
// text carries no rule a file holds. A build that fails stops no start.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { claudeAdapter } from '../src/adapters/claude/adapter.ts';
import { hookCommand } from '../src/cli/commands/hook.ts';
import { projectLayerOfKey } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { commitPack, type PackRule, packRulesDir } from '../src/core/rules/pack.ts';
import { modules } from '../src/modules/index.ts';
import { captureIo, tempDir } from './helpers.ts';
import { fakeHost, inSession, machine, ownArgs, worker } from './request-fixtures.ts';
import { cloned, git } from './space-fixtures.ts';

const ALWAYS = '.claude/rules/kalfa-project/always.md';
const SCOPED = '.claude/rules/kalfa-project/paths/charts.md';
const SKILL = '.claude/skills/rollout/SKILL.md';
const MODULE_SKILL = '.claude/skills/request/SKILL.md';

const PACK: PackRule[] = [
	{ id: 'pin-images', form: 'always', text: 'Pin every image by digest.' },
	{ id: 'charts', form: 'path', text: 'Lint a chart before a commit.', paths: ['charts/**'] },
	{ id: 'rollout', form: 'skill', text: 'Roll out one node at a time.', description: 'Use when you roll out a change.' },
];

/** Gives the clone a GitHub origin, so all its checkouts have one project key; git reaches it through a stand-in for ssh. */
function onGitHub(main: string, origin: string, repository: string): void {
	const ssh = join(tempDir(), 'ssh');
	writeFileSync(ssh, `#!/bin/sh\nexec git upload-pack '${origin}'\n`);
	chmodSync(ssh, 0o755);
	git(main, 'config', 'core.sshCommand', ssh);
	git(main, 'remote', 'set-url', 'origin', `git@github.com:${repository}.git`);
}

const BUILT = { 'kalfa.yaml': 'schema: 1\nmodules: [requests]\n', '.gitignore': '.kalfa/\n.claude/\n' };

/** Agent infra with its main session i1, its repository with `files`, and its Rule pack; `atStart` runs when the host starts a session, with its folder. */
function setup(files: Record<string, string> = BUILT, atStart: (dir: string) => void = () => {}) {
	const { base, infra } = machine();
	const { main, origin } = cloned(files);
	onGitHub(main, origin, 'o/infra');
	const layer = projectLayerOfKey(memoryHome(base), 'github.com/o/infra');
	commitPack([{ layer, write: PACK }], 'the Rule pack');
	const fake = fakeHost([{ id: 'i1', dir: infra, agent: 'infra', role: 'main' }], { 'github.com/o/infra': main });
	const host = {
		...fake.host,
		start(...args: Parameters<typeof fake.host.start>) {
			atStart(args[0]);
			return fake.host.start(...args);
		},
	};
	const env = { ...inSession(base, 'i1'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'main' };
	return { base, main, layer, sessions: fake.sessions, start: (branch?: string) => worker(infra, env, ownArgs(branch), host) };
}

/** A commit on the new branch `branch` that tracks `path`, also where git ignores it. */
function commitOnBranch(main: string, branch: string, path: string, text: string): void {
	git(main, 'checkout', '-q', '-b', branch);
	mkdirSync(dirname(join(main, path)), { recursive: true });
	writeFileSync(join(main, path), text);
	git(main, 'add', '-f', path);
	git(main, 'commit', '-q', '-m', 'track it');
	git(main, 'checkout', '-q', '-');
}

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');
const status = (root: string) => execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
const filesUnder = (root: string) => (readdirSync(root, { recursive: true }) as string[]).filter((path) => !path.startsWith('.git/')).sort();

/** The session start of the worker in `dir`, through the hook of the Claude Adapter. */
async function workerStart(base: NodeJS.ProcessEnv, dir: string) {
	const env = { ...inSession(base, 'w'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' };
	const io = captureIo(dir, env, JSON.stringify({ session_id: 'w', cwd: dir, hook_event_name: 'SessionStart', source: 'startup' }));
	assert.equal(await hookCommand(new Map([['claude', claudeAdapter]]), modules).run(['claude', 'session.start'], io), 0, io.stderr.join('\n'));
	const out = JSON.parse(io.stdout.join('')) as { systemMessage?: string; hookSpecificOutput: { additionalContext: string } };
	return { context: out.hookSpecificOutput.additionalContext, notice: out.systemMessage ?? '' };
}

test("a worker's worktree has the rules and skills of its repository before its session starts, and its start text does not repeat them", async () => {
	let seen: string[] = [];
	const { base, main, start } = setup(BUILT, (dir) => (seen = [ALWAYS, SCOPED, SKILL, MODULE_SKILL].filter((path) => existsSync(join(dir, path)))));
	const before = filesUnder(main);
	const started = await start();
	assert.equal(started.error, undefined);
	assert.match(started.out, /^Worktree .* on the new branch feat\/own from origin\/\w+\nkalfa build there: \d+ change\(s\)\nTask feat-own started: /);
	assert.deepEqual(seen, [ALWAYS, SCOPED, SKILL, MODULE_SKILL], 'the files are there when the host starts the session');

	const worktree = join(main, '../proj.worktrees/feat-own');
	assert.match(read(worktree, ALWAYS), /- Pin every image by digest\. \(pin-images\)/);
	assert.equal(status(worktree), '', 'the worker finds no change it did not make');
	assert.deepEqual(filesUnder(main).filter((path) => !before.includes(path)), ['.kalfa', '.kalfa/tasks', '.kalfa/tasks/feat-own.md'], 'only the Task Record is new in the main checkout');

	const { context, notice } = await workerStart(base, worktree);
	assert.match(context, /worker session/);
	assert.doesNotMatch(context, /Pin every image|Lint a chart|Rule pack;/);
	assert.doesNotMatch(notice, /in the session report; kalfa build/);
});

test('a worktree that exists gets the rules as they are now, and keeps a file changed by hand', async () => {
	const { base, main, layer, sessions, start } = setup();
	await start();
	const worktree = join(main, '../proj.worktrees/feat-own');
	sessions.pop();
	commitPack([{ layer, write: [{ id: 'pin-images', form: 'always', text: 'Pin every image by tag and digest.' }], remove: [PACK[1]!] }], 'a newer Rule pack');
	const again = await start();
	assert.match(again.out, /exists: using it\nkalfa build there: 2 change\(s\)\n/);
	assert.match(read(worktree, ALWAYS), /by tag and digest/);
	assert.equal(existsSync(join(worktree, SCOPED)), false, 'a rule that is gone loads no more');
	assert.equal(status(worktree), '');

	sessions.pop();
	assert.match((await start()).out, /^kalfa build there: nothing to change$/m);

	sessions.pop();
	writeFileSync(join(worktree, ALWAYS), 'my own text\n');
	const kept = await start();
	assert.equal(kept.error, undefined);
	assert.match(kept.out, /^kalfa build failed there, .*always\.md: changed by hand since the last build/ms);
	assert.equal(read(worktree, ALWAYS), 'my own text\n');
	assert.match((await workerStart(base, worktree)).context, /- Pin every image by tag and digest\. \(pin-images\)/, 'the rules come in the text instead');
});

test('a build that fails starts the worker all the same, with the rules in its start text, and says why', async () => {
	const cases: [string, Record<string, string>, (machine: ReturnType<typeof setup>) => void, RegExp][] = [
		['git does not ignore the files', { ...BUILT, '.gitignore': '.kalfa/\n' }, () => {}, /always\.md: git does not ignore it; kalfa writes only ignored files/],
		['the branch tracks a file the build writes', BUILT, ({ main }) => commitOnBranch(main, 'feat/own', ALWAYS, 'tracked\n'), /always\.md: exists and kalfa did not write it/],
		['a Module that is not there', { ...BUILT, 'kalfa.yaml': 'schema: 1\nmodules: [requests, gone]\n' }, () => {}, /gone/],
		['a broken rule file', BUILT, ({ layer }) => writeFileSync(join(packRulesDir(layer), 'broken.md'), '---\npaths: 3\n---\nText.\n'), /broken\.md/],
		['a fault that is no KalfaError', BUILT, ({ main }) => commitOnBranch(main, 'feat/own', '.claude/skills/rollout', 'a file where a folder goes\n'), /EEXIST|ENOTDIR/],
	];
	for (const [what, files, prepare, why] of cases) {
		const at = setup(files);
		prepare(at);
		const started = await at.start();
		assert.equal(started.error, undefined, what);
		assert.match(started.out, /^kalfa build failed there, so the session start text carries the repository's rules: /m, what);
		assert.match(started.out, why, what);
		assert.match(started.out, /^Started worker session /m, what);
		const worktree = join(at.main, '../proj.worktrees/feat-own');
		assert.equal(status(worktree), '', what);
		assert.match((await workerStart(at.base, worktree)).context, /- Pin every image by digest\. \(pin-images\)/, what);
	}
});

test('a repository with no project file starts a worker as before: nothing is built, and nothing is said of it', async () => {
	const { main, start } = setup({ 'README.md': 'x\n' });
	git(main, 'rm', '-q', 'kalfa.yaml');
	git(main, 'commit', '-q', '-m', 'no project file');
	git(main, 'branch', 'feat/own');
	const started = await start();
	assert.equal(started.error, undefined);
	assert.doesNotMatch(started.out, /kalfa build/);
	assert.equal(existsSync(join(main, '../proj.worktrees/feat-own/.claude')), false);
});
