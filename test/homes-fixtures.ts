// A machine with a sync list: two projects on it and two that are not, each
// with an Agent, both homes filled through kalfa's own commands, and booster as
// a program on PATH. Every text and name of the Local side holds LOCAL, every
// one of the Shared side SHARED, so a test can tell whose text it reads. The
// origins have the URLs of a forge, which give the projects their keys, but a
// stand-in for ssh serves them from bare repositories here: no test leaves the
// machine.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { adapters } from '../src/adapters/index.ts';
import type { Command } from '../src/cli/command.ts';
import { installCommand } from '../src/cli/commands/install.ts';
import { main } from '../src/cli/main.ts';
import { registryPath } from '../src/core/agents.ts';
import { itemPath, renderItem } from '../modules/planner/deferred.ts';
import { commitHome, projectLayerOfKey } from '../src/core/memory/home.ts';
import { memoryHome, twoHomes } from '../src/core/memory/homes.ts';
import { moduleDirs } from '../src/core/module-dirs.ts';
import { loadSettings } from '../src/core/settings.ts';
import { editSettings } from '../src/core/settings-edit.ts';
import { machineSteps } from '../src/modules/index.ts';
import { writeNote } from './home-writer.ts';
import { captureIo, tempDir } from './helpers.ts';

export const LOCAL = 'quokka';
export const SHARED = 'heron';
/** A word in every text of both sides, to search for. */
export const COMMON = 'migration';
/** A word that only booster's notes hold, which kalfa never reads out. */
export const NOTE_WORD = 'pangolin';

const BOOSTER = `#!/bin/sh
case "$1 $2" in
  "project list") cat "$KALFA_TEST_WORLD/projects.json" ;;
  "list -json") cat "$KALFA_TEST_WORLD/sessions.json" ;;
  "new "*) echo started ;;
esac
`;

const HERDR = `#!/bin/sh
case "$1 $2" in
  "workspace list"|"tab list"|"pane list"|"agent list") cat "$KALFA_TEST_WORLD/herdr-$1.json" ;;
  "workspace create"|"tab create") echo '{"result":{"workspace":{"workspace_id":"w9"},"tab":{"tab_id":"t9"},"root_pane":{"pane_id":"p9"}}}' ;;
  *) echo '{"result":{}}' ;;
esac
`;

const SSH = `#!/bin/sh
for command; do :; done
cd "$KALFA_TEST_WORLD/remotes" && eval "$command"
`;

export const git = (dir: string, ...args: string[]): string =>
	execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

export interface Run {
	code: number;
	out: string;
	err: string;
	/** Everything it printed. */
	all: string;
}

/** The session of the Agent that owns a repository, as booster starts it. */
export const as = (agent: string, role: string, session = `${agent}-${role}`): NodeJS.ProcessEnv => ({ KALFA_AGENT: agent, KALFA_AGENT_ROLE: role, BOOSTER_SESSION_ID: session, BOOSTER_SOCKET: '/run/booster.sock' });

/** The repositories by the names the tests give them. */
const REPOS = { shared: SHARED, shared2: `${SHARED}-two`, local: LOCAL, local2: `${LOCAL}-two` };

const repoDir = (root: string, name: string) => join(root, 'repos', name);

/** A repository of the world at `root`, and its bare origin. */
function makeRepo(root: string, name: string): void {
	const dir = repoDir(root, name);
	const bare = join(root, 'remotes', 'o', `${name}.git`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'kalfa.yaml'), 'schema: 1\nmodules: []\n');
	writeFileSync(join(dir, '.gitignore'), '.kalfa/\n.claude/\n');
	git(dir, 'init', '-q');
	git(dir, 'checkout', '-q', '-B', 'main');
	git(dir, 'add', 'kalfa.yaml', '.gitignore');
	git(dir, 'commit', '-q', '-m', 'first');
	git(root, 'clone', '-q', '--bare', dir, bare);
	git(dir, 'remote', 'add', 'origin', `git@github.com:o/${name}.git`);
	git(dir, 'fetch', '-q', bare, 'main:refs/remotes/origin/main');
}

/** The program `name` with the text `script`, in the world's own bin folder. */
function program(root: string, name: string, script: string): void {
	const path = join(root, 'bin', name);
	mkdirSync(join(root, 'bin'), { recursive: true });
	writeFileSync(path, script);
	chmodSync(path, 0o755);
}

/** The machine without its content. `list` is the sync list, '' for a machine with one home. */
export function machine(list = `[github.com/o/${SHARED}*]`) {
	const root = tempDir();
	program(root, 'booster', BOOSTER);
	program(root, 'herdr', HERDR);
	program(root, 'stand-in-ssh', SSH);
	for (const name of Object.values(REPOS)) makeRepo(root, name);
	mkdirSync(join(root, 'outside'));
	const settings = join(root, 'home', '.config', 'kalfa');
	mkdirSync(settings, { recursive: true });
	writeFileSync(join(settings, 'config.yaml'), `# the Operator's own line\nschema: 1\nmodules: [memory, plans, agents, herdr]\nmachine: box\n${list ? `sync-list: ${list}\n` : ''}`);
	writeFileSync(join(root, 'sessions.json'), '[]');
	return open(root);
}

const PATH = process.env.PATH;

/** `kalfa setup install` needs a built kalfa, and the tests run before the build. */
function installOf(root: string): Command {
	const built = join(root, 'built');
	for (const file of ['kalfa-hook', join('adapters', 'claude', 'status-tap')]) {
		mkdirSync(dirname(join(built, 'dist', file)), { recursive: true });
		writeFileSync(join(built, 'dist', file), '');
	}
	writeFileSync(join(built, 'package.json'), '{}\n');
	return installCommand(adapters, moduleDirs, () => built, machineSteps);
}

/** The machine whose files are at `root`, as the one this process works on. */
function open(root: string) {
	const [shared, shared2, local, local2] = Object.values(REPOS).map((name) => repoDir(root, name)) as [string, string, string, string];
	const repos = { shared, shared2, local, local2 };
	const projects = Object.entries(repos).map(([name, dir]) => ({ name: name.startsWith('local') ? `${LOCAL}-${name}` : name, dir }));
	writeFileSync(join(root, 'projects.json'), JSON.stringify({ projects }));
	// One Herdr workspace per project, with an agent in it; the labels are Herdr's, so they name no side.
	const places = Object.values(repos).map((cwd, n) => ({ workspace_id: `w${n}`, tab_id: `t${n}`, pane_id: `p${n}`, label: `space ${n}`, cwd, agent: 'claude', agent_status: 'idle' }));
	for (const list of ['workspace', 'tab', 'pane', 'agent']) writeFileSync(join(root, `herdr-${list}.json`), JSON.stringify({ result: { [`${list}s`]: places } }));
	// kalfa starts booster and git with the environment of its own process; a test can have several worlds.
	const enter = () => Object.assign(process.env, { PATH: `${join(root, 'bin')}:${PATH}`, KALFA_TEST_WORLD: root, GIT_SSH_COMMAND: 'stand-in-ssh', GIT_SSH_VARIANT: 'simple' });
	enter();
	const home = join(root, 'home');
	const outside = join(root, 'outside');
	const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH };
	const install = installOf(root);

	const kalfa = async (cwd: string, args: string[], { stdin = '', session = {} }: { stdin?: string; session?: NodeJS.ProcessEnv } = {}): Promise<Run> => {
		enter();
		const io = captureIo(cwd, { ...env, ...session }, stdin);
		const code = args.join(' ').startsWith('setup install') ? await install.run(args.slice(2), io) : await main(args, io);
		// Each write on a machine that syncs would leave a process that waits for the idle minutes.
		if (code === 0 && args[0] === 'sync' && loadSettings(env).settings?.sync) editSettings(env, (settings) => settings.setIn(['settings', 'sync', 'idle-minutes'], 0));
		const [out, err] = [io.stdout.join('\n'), io.stderr.join('\n')];
		return { code, out, err, all: `${out}\n${err}` };
	};
	/** The same, for a command that must succeed. */
	const ok = async (...args: Parameters<typeof kalfa>): Promise<Run> => {
		const run = await kalfa(...args);
		assert.equal(run.code, 0, `kalfa ${args[1].join(' ')}: ${run.all}`);
		return run;
	};
	return { root, home, env, ...repos, outside, kalfa, ok };
}

export type Machine = ReturnType<typeof machine>;

/** A registry in which each Agent owns the repository of its name, as `<agent>: <repository>`. */
export const registry = (agents: Record<string, string>): string =>
	`schema: 1\nagents:\n${Object.entries(agents)
		.map(([name, store]) => `  ${name}:\n    store: github.com/o/${store}\n`)
		.join('')}`;

/** A note as booster writes it in the place that `kalfa notes` names for `folder`; returns its path. */
export async function boosterNote({ ok, outside }: Machine, folder: string, id: string, text = `The ${COMMON} ${NOTE_WORD}`): Promise<string> {
	const { places } = JSON.parse((await ok(outside, ['notes', folder, '--json'])).out);
	const path = join(places[0].dir, `${id}.json`);
	writeNote(path, `${JSON.stringify({ id, text }, null, 2)}\n`);
	return path;
}

/** Fills one side from its first project: records, a rule and a deferred item in its Personal and its Project layer, a request to the other Agent of that side, and an open Task. */
async function fill(world: Machine, word: string, repo: string): Promise<void> {
	const { ok } = world;
	const session = as(word, 'main');
	const text = (what: string) => `The ${word} ${COMMON} ${what}`;
	for (const layer of ['personal', 'project']) {
		await ok(repo, ['memory', 'add', '--type', 'fact', '--layer', layer, '--id', `${word}-${layer}-fact`, '--summary', text(`${layer} fact`)], { stdin: text(`${layer} body`), session });
		await ok(repo, ['memory', 'add', '--type', 'hub', '--layer', layer, '--id', `${word}-${layer}-hub`, '--summary', text(`${layer} hub`)], { stdin: `[[${word}-${layer}-fact]]`, session });
		await ok(repo, ['rules', 'add', '--layer', layer, '--id', `${word}-${layer}-rule`, '--summary', text(`${layer} rule`)], { session });
		await ok(repo, ['defer', 'add', '--layer', layer, '--id', `${word}-${layer}-item`, '--summary', text(`${layer} item`)], { session });
	}
	await ok(repo, ['agents', 'request', 'new', '--to', `${word}-two`, '--summary', text('request')], { stdin: text('question'), session });
	await ok(repo, ['planner', 'task', 'start', text('goal'), '--done-when', text('finish line'), '--task', `${word}-task`], { session });
}

/** The id of the request that `filled` sends on each side. */
export const threadOf = (word: string): string => `the-${word}-${COMMON}-request`;

let template: Promise<string> | undefined;

/** The machine with both sides filled: a copy of one that is made once, since each test changes its own. */
export async function filled(): Promise<Machine & { sharedHome: string; localHome: string }> {
	const from = await (template ??= fillTemplate());
	const root = tempDir();
	cpSync(from, root, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
	const world = open(root);
	const homes = twoHomes(world.env)!;
	return { ...world, sharedHome: homes.shared, localHome: homes.local };
}

async function fillTemplate(): Promise<string> {
	const world = machine();
	const homes = twoHomes(world.env)!;
	for (const [home, word] of [
		[homes.shared, SHARED],
		[homes.local, LOCAL],
	] as const) {
		// Before the first write, so the home is one that was not moved to the Notes and stays at the number before them.
		await boosterNote(world, word === SHARED ? world.shared : world.local, `${word}-note`);
		commitHome(home, { write: [{ path: registryPath(home), text: registry({ [word]: word, [`${word}-two`]: `${word}-two` }) }] }, 'the Agents');
	}
	await fill(world, SHARED, world.shared);
	await boosterNote(world, world.outside, `${LOCAL}-no-project`);
	await fill(world, LOCAL, world.local);
	return world.root;
}

let oneHome: Promise<string> | undefined;

/**
 * The machine before it syncs: one home with a project of each word, what the
 * two projects hold named by their word, and a Personal layer that names
 * neither. `home` is the one Memory home.
 */
export async function filledOneHome(): Promise<Machine & { memory: string }> {
	const from = await (oneHome ??= fillOneHome());
	const root = tempDir();
	cpSync(from, root, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
	const world = open(root);
	return { ...world, memory: memoryHome(world.env) };
}

async function fillOneHome(): Promise<string> {
	const world = machine('');
	const home = memoryHome(world.env);
	// In the old form before the first write, so the home is one that was not moved to the Notes.
	for (const word of [SHARED, LOCAL]) {
		const item = itemPath(projectLayerOfKey(home, `github.com/o/${word}`), `${word}-item`);
		mkdirSync(dirname(item), { recursive: true });
		writeFileSync(item, renderItem({ header: { schema: 1, status: 'open', summary: `Later in ${word}`, created: '2026-01-02' }, body: '' }));
	}
	commitHome(home, { write: [{ path: registryPath(home), text: registry(Object.fromEntries([SHARED, LOCAL].flatMap((word) => [word, `${word}-two`].map((name) => [name, name])))) }] }, `the Agents of ${SHARED} and ${LOCAL}`);
	for (const [word, repo] of [[SHARED, world.shared], [LOCAL, world.local]] as const) {
		const session = as(word, 'main');
		const add = (id: string, body: string, layer = 'project') => world.ok(repo, ['memory', 'add', '--type', 'fact', '--layer', layer, '--id', id, '--summary', `The ${id}`], { stdin: body, session });
		await add(`${word}-fact`, `What ${word} knows`);
		await world.ok(repo, ['rules', 'add', '--layer', 'project', '--id', `${word}-rule`, '--summary', `A rule of ${word}`], { session });
		await world.ok(repo, ['agents', 'request', 'new', '--to', `${word}-two`, '--summary', `A request of ${word}`], { stdin: 'Please.', session });
		if (word === SHARED) await add('personal-fact', 'What holds everywhere', 'personal');
	}
	await world.ok(world.shared, ['memory', 'supersede', 'personal-fact', '--id', 'personal-fact-2', '--summary', 'The personal fact, as it is now'], { stdin: 'It changed.' });
	await world.ok(world.shared, ['rules', 'add', '--layer', 'personal', '--id', 'personal-rule', '--summary', 'A rule for every project']);
	return world.root;
}

/** The commit a home is at and what is not committed in it, to compare before and after. */
export const stateOf = (home: string): string => `${git(home, 'rev-parse', 'HEAD')}\n${git(home, 'status', '--porcelain', '--untracked-files=all')}`;
