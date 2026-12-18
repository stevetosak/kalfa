// Two machines for the test of the whole memory sync (two-machines.story.ts):
// each has its own HOME, XDG folders, settings, Memory home, clones and session
// host, and everything that kalfa does there runs in processes of the built
// kalfa in dist/, the hooks as the harness finds them in its settings. Nothing
// leaves the machine that runs the test: a stand-in for ssh serves bare
// repositories here, for the origins of the projects and for the remote of the
// memory, and the question whether that remote is private gets its answer in
// the process that asks.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../helpers.ts';

/** A word in every text, name and path of the projects that stay on their machine, and in none of the others. */
export const LOCAL = 'quokka';

const PACKAGE = fileURLToPath(new URL('../..', import.meta.url));
const KALFA = join(PACKAGE, 'dist/kalfa.mjs');

/** The host of every repository here. No such name exists. */
export const HOST = 'git.test';
const MEMORY = 'me/memory.git';
export const REMOTE = `git@${HOST}:${MEMORY}`;

/** Runs a command that git sends to a host, in the folder of the bare repositories; the memory's one answers as the file `memory-is` says. */
const SSH = `#!/bin/sh
for command; do :; done
case "$command" in *'${MEMORY}'*)
	if [ "$(cat "$KALFA_TEST_WORLD/memory-is" 2>/dev/null)" = gone ]; then
		echo 'ssh: connect to host ${HOST} port 22: Network is unreachable' >&2
		exit 255
	fi ;;
esac
cd "$KALFA_TEST_WORLD/remotes" && eval "$command"
`;

/** booster with its live sessions as one file each, its Project list, and a line in `calls` for what kalfa asked of it. */
const BOOSTER = `#!/bin/sh
cd "$HOME/booster" || exit 1
command=$1
shift
case "$command" in
	list) printf '['; comma=; for file in sessions/*; do [ -e "$file" ] && printf '%s' "$comma" && cat "$file" && comma=,; done; echo ']' ;;
	project) cat projects.json ;;
	new)
		while [ $# -gt 0 ]; do
			case "$1" in -dir) dir=$2 ;; -agent) agent=$2 ;; -role) role=$2 ;; -prompt) prompt=$2 ;; esac
			shift 2
		done
		id=$(cat next) && id=$((id + 1)) && echo $id > next
		id=$(cat name)-$id
		printf '{"id":"%s","dir":"%s","kalfaAgent":"%s","kalfaRole":"%s"}' "$id" "$dir" "$agent" "$role" > "sessions/$id"
		printf 'new %s %s %s: %s\\n' "$id" "$agent" "$role" "$prompt" >> calls
		echo "$id" ;;
	*) printf '%s' "$command" >> calls; printf ' %s' "$@" >> calls; echo >> calls ;;
esac
`;

/**
 * Loaded by every Node of a machine before its program. It says that the
 * memory's remote refuses a read without a login, and notes the begin and the
 * end of each process, so a test can wait for what runs with no one waiting.
 */
const PRELOAD = `
import { appendFileSync } from 'node:fs';
const note = (what) => appendFileSync(process.env.HOME + '/processes', what + ' ' + process.pid + ' ' + process.argv.slice(2).join(' ').split('\\n')[0] + '\\n');
note('begin');
process.on('exit', () => note('end'));
globalThis.fetch = async (url) => {
	if (!String(url).startsWith('https://${HOST}/${MEMORY}/')) throw new Error('no test asks ' + url);
	return new Response('', { status: 401, headers: { 'www-authenticate': 'Basic' } });
};
`;

export const git = (dir: string, ...args: string[]): string =>
	execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: tempHome } }).trim();
const tempHome = tempDir();

export interface Ran {
	code: number | null;
	out: string;
	err: string;
	/** Everything it printed. */
	all: string;
}

/** The newest change of a source file of kalfa, its tests aside. */
function newestSource(): number {
	const files = ['src', 'modules'].flatMap((dir) => readdirSync(join(PACKAGE, dir), { recursive: true, withFileTypes: true }));
	return Math.max(...files.filter((f) => f.isFile() && /(?<!\.test)\.(?:ts|sh)$/.test(f.name)).map((f) => statSync(join(f.parentPath, f.name)).mtimeMs));
}

/** The world without its machines. */
export function world() {
	assert.ok(existsSync(KALFA) && statSync(KALFA).mtimeMs > newestSource(), 'dist/ is not there or older than the source: npm run build first');
	const root = tempDir();
	const remotes = join(root, 'remotes');
	mkdirSync(join(root, 'bin'));
	mkdirSync(join(remotes, dirname(MEMORY)), { recursive: true });
	for (const [name, text] of [['ssh', SSH], ['booster', BOOSTER]] as const) writeFileSync(join(root, 'bin', name), text, { mode: 0o755 });
	writeFileSync(join(root, 'preload.mjs'), PRELOAD);
	const memory = join(remotes, MEMORY);
	git(root, 'init', '-q', '--bare', memory);
	return {
		root,
		/** The bare repository that the machines share their memory through. */
		memory,
		/** A project with this key: a bare repository with one commit, as its host has it. */
		project(key: string, files: Record<string, string>): string {
			const seed = tempDir();
			git(seed, 'init', '-q', '-b', 'main');
			for (const [path, text] of Object.entries(files)) writeFileSync(join(seed, path), text);
			git(seed, 'add', '--all');
			git(seed, 'commit', '-q', '-m', 'the first one');
			const bare = join(remotes, `${key.slice(key.indexOf('/') + 1)}.git`);
			mkdirSync(dirname(bare), { recursive: true });
			git(root, 'clone', '-q', '--bare', seed, bare);
			rmSync(seed, { recursive: true });
			return bare;
		},
		/** The network between the machines and the memory's remote goes away, and comes back. */
		memoryIs: (what: 'there' | 'gone') => writeFileSync(join(root, 'memory-is'), what),
		machine: (name: string) => new Machine(root, name),
	};
}

export type World = ReturnType<typeof world>;

interface Hook {
	matcher?: string;
	hooks: { command: string }[];
}

/** The names the harness has for the events of a session. */
type HarnessEvent = 'SessionStart' | 'UserPromptSubmit' | 'PreCompact' | 'PostCompact' | 'Stop';

export class Machine {
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly name: string;

	constructor(root: string, name: string) {
		this.name = name;
		this.home = join(root, `home-of-${name}`);
		const below = (dir: string) => join(this.home, dir);
		for (const dir of ['.ssh', 'tmp', 'settings/kalfa', 'booster/sessions']) mkdirSync(below(dir), { recursive: true });
		this.env = {
			HOME: this.home,
			XDG_CONFIG_HOME: below('settings'),
			XDG_DATA_HOME: below('data'),
			XDG_CACHE_HOME: below('cache'),
			TMPDIR: below('tmp'),
			PATH: [below('.local/bin'), join(root, 'bin'), dirname(process.execPath), process.env.PATH].join(delimiter),
			KALFA_TEST_WORLD: root,
			NODE_OPTIONS: `--import=${join(root, 'preload.mjs')}`,
		};
		writeFileSync(below('.gitconfig'), '[user]\n\tname = The Operator\n\temail = operator@example.test\n[init]\n\tdefaultBranch = main\n');
		writeFileSync(below('.ssh/memory'), 'a key\n', { mode: 0o600 });
		writeFileSync(below('settings/kalfa/config.yaml'), `schema: 1\nmachine: ${name}\nmodules: [guardrails, memory, meter, plans, agents]\n`);
		writeFileSync(below('booster/projects.json'), '{"projects":[]}');
		writeFileSync(below('booster/name'), name);
		writeFileSync(below('booster/next'), '0');
		writeFileSync(below('processes'), '');
	}

	/** What the Operator does with a new kalfa: the programs on PATH, and the hooks in the settings of the harness. */
	installs(): void {
		this.ok(this.home, process.execPath, [KALFA, 'link']);
		this.kalfa(this.home, ['setup', 'install']);
	}

	/** `kalfa sync init` as the Operator types it; with `--yes` the machine syncs from then on. */
	syncInit(share: string, ...more: string[]): string {
		const said = this.kalfa(this.home, ['sync', 'init', '--remote', REMOTE, '--key', join(this.home, '.ssh/memory'), '--share', share, ...more]);
		// No process stays behind to wait for the idle minutes.
		if (more.includes('--yes')) this.edit(join(this.home, 'settings/kalfa/config.yaml'), /^( +)remote: .*$/m, '$&\n$1idle-minutes: 0');
		return said;
	}

	/** A change that a person makes by hand. */
	edit(path: string, from: RegExp | string, to: string): void {
		const text = readFileSync(path, 'utf8');
		assert.notEqual(text.replace(from, to), text, `${path} does not have ${from}`);
		writeFileSync(path, text.replace(from, to));
	}

	/** A clone of the project with this key, which booster has in its Project list. */
	clone(key: string, dir: string): string {
		const path = join(this.home, dir);
		mkdirSync(dirname(path), { recursive: true });
		const [host, ...rest] = key.split('/');
		this.ok(this.home, 'git', ['clone', '-q', `git@${host}:${rest.join('/')}.git`, path]);
		const list = join(this.home, 'booster/projects.json');
		const { projects } = JSON.parse(readFileSync(list, 'utf8'));
		writeFileSync(list, JSON.stringify({ projects: [...projects, { name: rest.at(-1), dir: path }] }));
		return path;
	}

	run(cwd: string, program: string, args: string[], { stdin = '', env = {} }: { stdin?: string; env?: NodeJS.ProcessEnv } = {}): Ran {
		const { status, stdout, stderr, error } = spawnSync(program, args, { cwd, env: { ...this.env, ...env }, input: stdin, encoding: 'utf8', timeout: 120_000 });
		if (error) throw error;
		return { code: status, out: stdout, err: stderr, all: stdout + stderr };
	}

	/** The same for one that must succeed; gives what it printed. */
	ok(cwd: string, program: string, args: string[], options?: { stdin?: string; env?: NodeJS.ProcessEnv }): string {
		const { code, out, all } = this.run(cwd, program, args, options);
		assert.equal(code, 0, `${this.name}: ${program} ${args.join(' ')}: ${all}`);
		return out;
	}

	/** `kalfa …` as the Operator types it in a shell. */
	kalfa(cwd: string, args: string[], stdin = ''): string {
		return this.ok(cwd, 'kalfa', args, { stdin });
	}

	/** The same for one that is refused; gives its reason. */
	refused(cwd: string, args: string[], stdin = ''): string {
		const { code, all } = this.run(cwd, 'kalfa', args, { stdin });
		assert.notEqual(code, 0, `${this.name}: kalfa ${args.join(' ')} was not refused: ${all}`);
		return all;
	}

	/** What kalfa asked of booster since the last look. */
	calls(): string[] {
		const path = join(this.home, 'booster/calls');
		if (!existsSync(path)) return [];
		const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
		rmSync(path);
		return lines;
	}

	/** The session that booster started last; it has started one since the last look at `calls`. */
	started(): Session {
		const id = this.calls().findLast((line) => line.startsWith('new '))?.split(' ')[1];
		assert.ok(id, `${this.name}: booster started no session`);
		return this.session(id);
	}

	/** The session that booster has under `id`, or one that opens in `dir` now, as the Agent's main one when no role is given. */
	session(id: string, opens?: { dir: string; agent: string; role?: string }): Session {
		const file = join(this.home, 'booster/sessions', id);
		if (opens) writeFileSync(file, JSON.stringify({ id, dir: opens.dir, kalfaAgent: opens.agent, kalfaRole: opens.role ?? 'main' }));
		const { dir, kalfaAgent, kalfaRole } = JSON.parse(readFileSync(file, 'utf8'));
		return new Session(this, id, dir, { KALFA_AGENT: kalfaAgent, KALFA_AGENT_ROLE: kalfaRole, BOOSTER_SESSION_ID: id, BOOSTER_SOCKET: join(this.home, 'booster/socket') });
	}

	closes(id: string): void {
		rmSync(join(this.home, 'booster/sessions', id));
	}

	/** The commands that the harness runs for an event, from the settings that `kalfa setup install` wrote. */
	hooks(event: HarnessEvent, word = ''): string[] {
		const { hooks = {} } = JSON.parse(readFileSync(join(this.home, '.claude/settings.json'), 'utf8')) as { hooks?: Record<string, Hook[]> };
		const matching = (hooks[event] ?? []).filter(({ matcher }) => !matcher || new RegExp(`^(?:${matcher})$`).test(word));
		return matching.flatMap((entry) => entry.hooks.map(({ command }) => command));
	}

	/** Does `act`, which leaves a sync to itself, and waits until that has ended, so no step of a test runs beside the sync of the one before. */
	async withItsSync<T>(act: () => T): Promise<T> {
		const lines = () => readFileSync(join(this.home, 'processes'), 'utf8').split('\n').filter(Boolean);
		const from = lines().length;
		const said = act();
		for (const end = Date.now() + 60_000; ; await new Promise((resolve) => setTimeout(resolve, 25))) {
			const all = lines();
			const count = (what: string) => all.filter((line) => line.startsWith(`${what} `)).length;
			if (all.slice(from).some((line) => /^end \d+ sync background/.test(line)) && count('begin') === count('end')) return said;
			assert.ok(Date.now() < end, `${this.name}: what runs apart did not come to its end:\n${all.slice(from).join('\n')}`);
		}
	}

	/** The homes of a machine that syncs. */
	get shared(): string {
		return join(this.home, 'data/kalfa/memory-shared');
	}

	get local(): string {
		return join(this.home, 'data/kalfa/memory');
	}

	/** More than two minutes go by, after which a session start asks the remote again. */
	timePasses(): void {
		const path = join(`${this.shared}.sync`, 'state.json');
		const state = JSON.parse(readFileSync(path, 'utf8'));
		writeFileSync(path, JSON.stringify({ ...state, tried: new Date(Date.now() - 3 * 60_000).toISOString() }));
	}
}

/** A session of an Agent in the harness. */
export class Session {
	readonly machine: Machine;
	readonly id: string;
	readonly dir: string;
	readonly #env: NodeJS.ProcessEnv;

	constructor(machine: Machine, id: string, dir: string, env: NodeJS.ProcessEnv) {
		[this.machine, this.id, this.dir, this.#env] = [machine, id, dir, env];
	}

	/** A program in the session. Nothing that one of a Shared project reads is of a Local one. */
	#run(program: string, args: string[], stdin?: string): Ran {
		const ran = this.machine.run(this.dir, program, args, { stdin, env: this.#env });
		if (!this.dir.includes(LOCAL)) assert.ok(!ran.all.includes(LOCAL), `${this.machine.name}, session ${this.id}: ${args.join(' ')} gave a text of a Local project:\n${ran.all}`);
		return ran;
	}

	#ok(program: string, args: string[], stdin?: string): string {
		const { code, out, all } = this.#run(program, args, stdin);
		assert.equal(code, 0, `${this.machine.name}, session ${this.id}: ${program} ${args.join(' ')}: ${all}`);
		return out;
	}

	/** The harness raises an event: each hook of it gets the payload. Gives what the agent reads, and what the Operator does. */
	#raise(event: HarnessEvent, fields: Record<string, unknown>, word?: string): { context: string; notice: string } {
		const payload = JSON.stringify({ session_id: `in-${this.id}`, transcript_path: join(this.machine.home, `${this.id}.jsonl`), cwd: this.dir, hook_event_name: event, ...fields });
		const said = this.machine.hooks(event, word).map((command) => {
			const { code, out, err } = this.#run('/bin/sh', ['-c', command], payload);
			assert.deepEqual([code, err], [0, ''], `${this.machine.name}, session ${this.id}: ${event}: ${out}`);
			return out.startsWith('{') ? JSON.parse(out) : {};
		});
		const all = (text: (answer: { hookSpecificOutput?: { additionalContext?: string }; systemMessage?: string }) => string | undefined) => said.map(text).filter(Boolean).join('\n');
		return { context: all((answer) => answer.hookSpecificOutput?.additionalContext), notice: all((answer) => answer.systemMessage) };
	}

	/** The session starts; gives its report. */
	starts(source = 'startup'): { context: string; notice: string } {
		return this.#raise('SessionStart', { source }, source);
	}

	/** A prompt comes, typed by the Operator or by booster. */
	gets(prompt: string): string {
		return this.#raise('UserPromptSubmit', { prompt }).context;
	}

	/** The harness takes the session together, which leaves a Checkpoint. */
	compacts(summary: string): void {
		this.#raise('PreCompact', { trigger: 'auto', custom_instructions: null }, 'auto');
		this.#raise('PostCompact', { trigger: 'auto', compact_summary: summary }, 'auto');
	}

	/** The turn ends, and what it sends has gone out, or could not. */
	turnEnds(): Promise<void> {
		return this.machine.withItsSync(() => void this.#raise('Stop', { stop_hook_active: false, last_assistant_message: 'done' }));
	}

	/** The agent runs kalfa. */
	kalfa(args: string[], stdin = ''): string {
		return this.#ok('kalfa', args, stdin);
	}

	/** A Section that the agent closes, with this text in its parts. */
	closesSection(title: string, parts: { found?: string; decisions?: string; next: string }, ...more: string[]): Promise<string> {
		return this.#syncs(['planner', 'section', 'close', title, ...more], `**Done:** ${title}\n**Found:** ${parts.found ?? 'nothing'}\n**Decisions:** ${parts.decisions ?? 'none'}\n**Next:** ${parts.next}\n`);
	}

	/** A Task that the agent closes, with the proof of its finish line. */
	closesTask(task: string, proof: string): Promise<string> {
		return this.#syncs(['planner', 'task', 'close', '--task', task], `**Done when:** holds — ${proof}\n**Done:** ${task}\n**Next:** nothing\n`);
	}

	picksUp(branch: string): Promise<string> {
		return this.#syncs(['sync', 'pickup', branch]);
	}

	/** A command that starts a sync with no one waiting for it. */
	#syncs(args: string[], stdin?: string): Promise<string> {
		return this.machine.withItsSync(() => this.kalfa(args, stdin));
	}

	refused(args: string[], stdin = ''): string {
		const { code, all } = this.#run('kalfa', args, stdin);
		assert.notEqual(code, 0, `${this.machine.name}: kalfa ${args.join(' ')} was not refused: ${all}`);
		return all;
	}

	git(...args: string[]): string {
		return this.#ok('git', args).trim();
	}

	/** A file of the checkout as an editor writes it. */
	writes(files: Record<string, string>): void {
		for (const [path, text] of Object.entries(files)) writeFileSync(join(this.dir, path), text);
	}

	reads(path: string): string {
		return readFileSync(join(this.dir, path), 'utf8');
	}
}

/** Every ref and every object of a bare repository as text, also what no ref names any more, with the objects inside its Code bundles, which stand on those of `origins`. */
export function everythingIn(bare: string, origins: string[]): string {
	const run = (dir: string, args: string[], input?: string) => execFileSync('git', ['-C', dir, ...args], { input, maxBuffer: 256 * 1024 * 1024 });
	const inside = tempDir();
	git(inside, 'init', '-q', '--bare');
	writeFileSync(join(inside, 'objects/info/alternates'), origins.map((origin) => `${origin}/objects\n`).join(''));
	const blobs = git(bare, 'cat-file', '--batch-all-objects', '--batch-check').split('\n').filter((line) => line.includes(' blob ')).map((line) => line.split(' ')[0]!);
	for (const blob of blobs) {
		const content = run(bare, ['cat-file', 'blob', blob]);
		if (!content.subarray(0, 20).toString().startsWith('# v2 git bundle')) continue;
		const file = join(inside, 'code.bundle');
		writeFileSync(file, content);
		git(inside, 'bundle', 'unbundle', file);
	}
	// The names in a tree are text there too, between the bytes of the objects.
	const objects = [bare, inside].map((dir) => run(dir, ['cat-file', '--batch-all-objects', '--batch']).toString('utf8'));
	return [git(bare, 'for-each-ref'), ...objects].join('\n');
}
