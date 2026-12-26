// Two machines that share a home through one local bare repository: each has its
// own HOME, settings, Local home and Shared home, as `kalfa sync init` leaves
// them, so a test of the sync starts from machines that are in step.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { commitHome, personalLayer, projectLayerOfKey, recordPath } from '../../src/core/memory/home.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { checkHeader, renderMemoryRecord } from '../../src/core/memory/record.ts';
import { tempDir } from '../../test/helpers.ts';
import { BRANCH, REMOTE_REF } from './remote-home.ts';
import { syncHome, type SyncOptions, type SyncResult } from './sync.ts';

export const git = (dir: string, ...args: string[]): string =>
	execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const KEY = 'github.com/o/app';

/** The text of a Memory record. */
export const recordText = (summary: string, body = '', more: Record<string, string> = {}): string =>
	renderMemoryRecord({ header: checkHeader({ schema: 1, type: 'fact', status: 'active', summary, created: '2026-12-01', confirmed: '2026-12-01', ...more } as Parameters<typeof checkHeader>[0]), body });

export interface Machine {
	name: string;
	env: NodeJS.ProcessEnv;
	/** Its Shared home. */
	home: string;
	local: string;
	sync(options?: SyncOptions): Promise<SyncResult>;
	/** The same, for one that must come to its end. */
	synced(options?: SyncOptions): Promise<SyncResult>;
	/** The path in the home of a record of the Shared project. */
	path(id: string): string;
	/** Writes files of the home as a command of kalfa does, in one commit. */
	write(files: Record<string, string>, message?: string): void;
	read(path: string): string;
	/** Every file of the home with its text, and the commit it is at. */
	state(): { head: string; files: Record<string, string> };
}

export const inProject = (path: string): string => join('projects', KEY, path);

function machineAt(root: string, name: string, remote: string, settings: string): Machine {
	const HOME = join(root, name);
	mkdirSync(join(HOME, '.config', 'kalfa'), { recursive: true });
	writeFileSync(join(HOME, '.config', 'kalfa', 'config.yaml'), `schema: 1\nmachine: ${name}\nmodules: [sync]\nsync-list: [github.com/o/*]\nsettings:\n  sync:\n    remote: ${remote}\n${settings}`);
	const env = { HOME, PATH: process.env.PATH };
	const { shared, local } = twoHomes(env)!;
	const sync = (options?: SyncOptions) => syncHome(env, options);
	return {
		name,
		env,
		home: shared,
		local,
		sync,
		async synced(options) {
			const result = await sync(options);
			assert.equal(result.outcome, 'synced', JSON.stringify(result));
			return result;
		},
		path: (id) => recordPath(projectLayerOfKey('', KEY), id),
		write: (files, message = `${name} writes`) => commitHome(shared, { write: Object.entries(files).map(([path, text]) => ({ path: join(shared, path), text })) }, message),
		read: (path) => readFileSync(join(shared, path), 'utf8'),
		state: () => ({ head: git(shared, 'rev-parse', 'HEAD'), files: filesOf(shared) }),
	};
}

/** git's upkeep after a commit runs in the background and holds this lock for a moment, also between the list of the files and the read of one. */
const UPKEEP_LOCK = '.git/objects/maintenance.lock';

/** Every file below a folder but git's own, by its path. */
export const filesOf = (dir: string): Record<string, string> =>
	Object.fromEntries(
		readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
			.filter((path) => !path.startsWith('.git/') && !path.endsWith(UPKEEP_LOCK))
			.sort()
			.map((path) => [path, readFileSync(join(dir, path), 'utf8')]),
	);

/** One more machine, which has what the remote `bare` has. */
function joined(root: string, name: string, bare: string, remote: string, settings: string): Machine {
	const machine = machineAt(root, name, remote, settings);
	mkdirSync(join(machine.home, '..'), { recursive: true });
	git(root, 'clone', '-q', '--branch', BRANCH, '--origin', 'seed', bare, machine.home);
	git(machine.home, 'update-ref', REMOTE_REF, 'HEAD');
	return machine;
}

/** `one` has pushed a first record and `two` has it; `joins` adds one more machine. `remote` is the URL in the settings, the bare repository itself when not given; `idle` the idle minutes, none so that no test leaves a process that waits; `cards`: the home has one of booster, so it is from before the Notes. */
export async function twoMachines({ remote, settings = '', idle = 0, cards = false }: { remote?: string; settings?: string; idle?: number; cards?: boolean } = {}) {
	const root = tempDir();
	const bare = join(root, 'remote.git');
	git(root, 'init', '-q', '--bare', bare);
	const own = `    idle-minutes: ${idle}\n${settings}`;
	const one = machineAt(root, 'one', remote ?? bare, own);
	one.write({ [join('personal', 'a.md')]: recordText('A fact', 'first line\nsecond line\nthird line'), [inProject('b.md')]: recordText('Another fact'), ...(cards && { [inProject('notes/card.json')]: '{"schema":1}' }) }, 'the first commit');
	git(one.home, 'push', '-q', bare, `HEAD:refs/heads/${BRANCH}`);
	git(one.home, 'update-ref', REMOTE_REF, 'HEAD');
	const joins = (name: string) => joined(root, name, bare, remote ?? bare, own);
	return { root, bare, one, two: joins('two'), joins, tip: () => git(bare, 'rev-parse', BRANCH) };
}

export const personal = (id: string): string => recordPath(personalLayer(''), id).replace(/^\//, '');

/** A remote over ssh: a program named ssh, first on PATH, that answers for it as the file `mode` says. */
const SSH = `#!/bin/sh
printf '%s\\n' "$*" >> "$KALFA_TEST_SSH/calls"
for command; do :; done
case "$(cat "$KALFA_TEST_SSH/mode" 2>/dev/null)" in
	refused) echo 'git@git.test: Permission denied (publickey).' >&2; exit 255 ;;
	changed) echo 'Host key verification failed.' >&2; exit 255 ;;
	gone) echo 'ssh: connect to host git.test port 22: Network is unreachable' >&2; exit 255 ;;
	slow) sleep 1 ;;
	hangs) echo $$ > "$KALFA_TEST_SSH/pid"; trap '' TERM; while :; do sleep 0.1; done ;;
esac
cd "$KALFA_TEST_SSH" && eval "$command"
`;

/** The answer of a private repository to a read without a login. */
export const refusedRead = async () => 'refused' as const;

/** The two machines with their remote over ssh. `calls`: one line for each time that git asked it. */
export async function overSsh() {
	const world = await twoMachines({ remote: 'git@git.test:remote.git', settings: '    key: /keys/memory\n' });
	const bin = join(world.root, 'bin');
	mkdirSync(bin);
	writeFileSync(join(bin, 'ssh'), SSH, { mode: 0o755 });
	const PATH = `${bin}${delimiter}${process.env.PATH}`;
	for (const { env } of [world.one, world.two]) Object.assign(env, { PATH, KALFA_TEST_SSH: world.root });
	// git gets the environment of the process that runs the sync.
	Object.assign(process.env, { PATH, KALFA_TEST_SSH: world.root });
	const calls = join(world.root, 'calls');
	return { ...world, mode: (mode: string) => writeFileSync(join(world.root, 'mode'), mode), calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8') : '') };
}
