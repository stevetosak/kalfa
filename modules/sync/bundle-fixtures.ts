// Two machines for the tests of the Code bundle: two clones of one local bare
// repository, and what a test needs to see that a checkout did not change.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempDir } from '../../test/helpers.ts';

/** No git of a test leaves work in the background, which changes `.git` while stateOf reads it. */
const NO_BACKGROUND = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];

/** git with an identity, for what a person does in a checkout; its output, trimmed. A machine can have git-lfs, and no test has a server for it. */
export const git = (cwd: string, ...args: string[]): string =>
	execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always', ...NO_BACKGROUND, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' } }).trim();

/** Runs `run` with these variables in the environment of this process, as what starts kalfa can set them. */
export async function withEnv<T>(env: Record<string, string>, run: () => Promise<T>): Promise<T> {
	const before = Object.keys(env).map((name) => [name, process.env[name]] as const);
	Object.assign(process.env, env);
	try {
		return await run();
	} finally {
		for (const [name, value] of before) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
}

export function write(root: string, files: Record<string, string | Buffer>): void {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
}

export function commit(root: string, files: Record<string, string | Buffer>, message = 'a change'): string {
	write(root, files);
	git(root, 'add', '--', ...Object.keys(files));
	git(root, 'commit', '-q', '-m', message);
	return git(root, 'rev-parse', 'HEAD');
}

export interface Machines {
	dir: string;
	origin: string;
	/** The checkout on the first machine, on `feat/x`, a branch that origin does not have. */
	one: string;
	/** The checkout on the second one, on `feat/x` too, which starts at origin's main. */
	two: string;
	/** A folder for the bundle. */
	bundle: string;
}

/** Clones with the same folder name, so they are one project to kalfa, as two clones of one real origin are. */
export function machines(files: Record<string, string | Buffer> = {}): Machines {
	const dir = tempDir();
	const seed = join(dir, 'seed');
	mkdirSync(seed);
	git(seed, 'init', '-q', '-b', 'main');
	commit(seed, { '.gitignore': 'ignored/\n*.env\n', 'a.txt': 'one\ntwo\nthree\n', 'gone.txt': 'old\n', 'sub/b.txt': 'b\n', ...files }, 'the base');
	const origin = join(dir, 'origin.git');
	git(dir, 'clone', '-q', '--bare', seed, origin);
	const [one, two] = ['one', 'two'].map((machine) => {
		const checkout = join(dir, machine, 'app');
		git(dir, 'clone', '-q', origin, checkout);
		git(checkout, 'switch', '-q', '-c', 'feat/x', '--no-track', 'origin/main');
		return checkout;
	}) as [string, string];
	return { dir, origin, one, two, bundle: join(dir, 'bundle') };
}

/** Every file of a checkout, its `.git` included, with a hash of its content and its time; git renews the time of an object it would write again. */
export function stateOf(root: string): Record<string, string> {
	const state: Record<string, string> = {};
	for (const path of (readdirSync(root, { recursive: true }) as string[]).sort()) {
		const stat = lstatSync(join(root, path));
		const content = stat.isFile() ? readFileSync(join(root, path)) : stat.isSymbolicLink() ? readlinkSync(join(root, path)) : '';
		state[path] = `${stat.mode} ${stat.isDirectory() || path.includes('.git/objects/') ? '' : stat.mtimeMs} ${createHash('sha256').update(content).digest('hex')}`;
	}
	return state;
}

/** The status of a checkout, one line per file. */
export const statusOf = (root: string): string[] => spawnSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
