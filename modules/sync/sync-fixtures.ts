// Two machines that share a home through one local bare repository: each has its
// own HOME, settings, Local home and Shared home, as `kalfa sync init` leaves
// them, so a test of the sync starts from machines that are in step.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** Every file below a folder but git's own, by its path. */
export const filesOf = (dir: string): Record<string, string> =>
	Object.fromEntries(
		readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
			.filter((path) => !path.startsWith('.git/'))
			.sort()
			.map((path) => [path, readFileSync(join(dir, path), 'utf8')]),
	);

/** `one` has pushed a first record and `two` has it. `remote` is the URL in the settings, the bare repository itself when not given. */
export async function twoMachines({ remote, settings = '' }: { remote?: string; settings?: string } = {}) {
	const root = tempDir();
	const bare = join(root, 'remote.git');
	git(root, 'init', '-q', '--bare', bare);
	const [one, two] = ['one', 'two'].map((name) => machineAt(root, name, remote ?? bare, settings)) as [Machine, Machine];
	one.write({ [join('personal', 'a.md')]: recordText('A fact', 'first line\nsecond line\nthird line'), [inProject('b.md')]: recordText('Another fact') }, 'the first commit');
	git(one.home, 'push', '-q', bare, `HEAD:refs/heads/${BRANCH}`);
	git(one.home, 'update-ref', REMOTE_REF, 'HEAD');
	mkdirSync(join(two.home, '..'), { recursive: true });
	git(root, 'clone', '-q', '--branch', BRANCH, '--origin', 'seed', bare, two.home);
	git(two.home, 'update-ref', REMOTE_REF, 'HEAD');
	return { root, bare, one, two, tip: () => git(bare, 'rev-parse', BRANCH) };
}

export const personal = (id: string): string => recordPath(personalLayer(''), id).replace(/^\//, '');
