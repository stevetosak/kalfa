// How the sync runs git: with no hook, no prompt, no signing, no background
// work and kalfa's own identity, whatever started kalfa and whatever the
// Operator's settings say. It writes to a checkout only where a command is
// meant to.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readSync, type Stats } from 'node:fs';
import { KalfaError } from '../../src/core/errors.ts';

/** More output than the caller takes; it is cut off and not read. */
export class TooMuchOutput extends KalfaError {
	override name = 'TooMuchOutput';
}

export interface GitOptions {
	input?: string;
	/** The most bytes of output (default 256 MB). */
	max?: number;
}

export interface Git {
	/** The command's output as text; a failure throws with git's own words. */
	run(args: readonly string[], options?: GitOptions): string;
	/**
	 * The same for lists of paths, in and out. A path is bytes and can be no
	 * valid text, so each byte is one character here; `shownPath` makes it text.
	 */
	paths(args: readonly string[], options?: GitOptions): string[];
	/** The same as bytes, for the content of files. */
	bytes(args: readonly string[], options?: GitOptions): Buffer;
	/** Whether the command succeeds. */
	ok(args: readonly string[]): boolean;
	/** Whether it succeeds, with git's own words when it does not: for a command whose failure can be an answer. */
	attempt(args: readonly string[]): { ok: boolean; said: string };
	/** The same git with more of its environment set. */
	with(env: Record<string, string>): Git;
}

export const shownPath = (path: string): string => Buffer.from(path, 'latin1').toString('utf8');

/** A path of git's in the checkout `root`, as the file system takes it. */
export const inCheckout = (root: string, path: string) => Buffer.concat([Buffer.from(`${root}/`), Buffer.from(path, 'latin1')]);

/** What is at `path` in the checkout `root`, a link as itself; `undefined` when nothing is there. */
export function fileAt(root: string, path: string): Stats | undefined {
	try {
		return lstatSync(inCheckout(root, path));
	} catch (error) {
		// ENOTDIR: a file stands where one of its folders would be.
		if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
		throw error;
	}
}

/** The SHA-256 of a file's content, read in parts: a file of git-lfs can be larger than the memory. */
export function sha256Of(root: string, path: string): string {
	const hash = createHash('sha256');
	const file = openSync(inCheckout(root, path), 'r');
	try {
		const part = Buffer.allocUnsafe(1024 * 1024);
		for (let length = readSync(file, part); length; length = readSync(file, part)) hash.update(part.subarray(0, length));
	} finally {
		closeSync(file);
	}
	return hash.digest('hex');
}

const OPTIONS = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.splitIndex=false', 'core.safecrlf=false', 'core.quotePath=false', 'diff.suppressBlankEmpty=false', 'commit.gpgSign=false', 'submodule.recurse=false', 'gc.auto=0', 'maintenance.auto=false'].flatMap((option) => ['-c', option]);

const ENV = {
	GIT_TERMINAL_PROMPT: '0',
	GIT_OPTIONAL_LOCKS: '0',
	GIT_NO_REPLACE_OBJECTS: '1',
	// A read that misses an object fails, instead of a fetch that nobody asked for.
	GIT_NO_LAZY_FETCH: '1',
	// git-lfs leaves the pointer of a file whose content it would have to fetch.
	GIT_LFS_SKIP_SMUDGE: '1',
	GIT_AUTHOR_NAME: 'kalfa',
	GIT_AUTHOR_EMAIL: 'kalfa@localhost',
	GIT_COMMITTER_NAME: 'kalfa',
	GIT_COMMITTER_EMAIL: 'kalfa@localhost',
	LC_ALL: 'C',
};

/** The environment of every git here, with `env` over it. */
export const gitEnv = (env: Record<string, string> = {}): NodeJS.ProcessEnv => ({ ...inherited(process.env), ...ENV, ...env });

/** The arguments of every git here. */
export const gitArgs = (args: readonly string[]): string[] => [...OPTIONS, ...args];

/** What a git that started kalfa (a hook, an alias) says about its own repository does not hold for this one. */
const inherited = (env: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_') || /^GIT_(?:CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM)|EXEC_PATH)$/.test(name)));

const MAX_OUTPUT = 256 * 1024 * 1024;

/** git in the folder `cwd`, with `env` over its environment. */
export function gitIn(cwd: string, env: Record<string, string> = {}): Git {
	const spawn = (args: readonly string[], encoding: 'utf8' | 'latin1', { input, max = MAX_OUTPUT }: GitOptions = {}) => {
		const out = spawnSync('git', gitArgs(args), { cwd, env: gitEnv(env), encoding, maxBuffer: max, input: input === undefined ? undefined : Buffer.from(input, encoding) });
		if ((out.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS') throw new TooMuchOutput(`git ${args[0]} in ${cwd} gives more than ${max} bytes`);
		return out;
	};
	const text = (args: readonly string[], encoding: 'utf8' | 'latin1', options?: GitOptions): string => {
		const out = spawn(args, encoding, options);
		if (out.status !== 0) throw new KalfaError(`git ${args[0]} failed in ${cwd}: ${(out.stderr || out.error?.message || `signal ${out.signal}`).trim()}`);
		return out.stdout;
	};
	return {
		run: (args, options) => text(args, 'utf8', options),
		paths: (args, options) => text(args, 'latin1', options).split('\0').filter(Boolean),
		bytes: (args, options) => Buffer.from(text(args, 'latin1', options), 'latin1'),
		ok: (args) => spawn(args, 'utf8').status === 0,
		attempt: (args) => {
			const { status, stderr } = spawn(args, 'utf8');
			return { ok: status === 0, said: stderr.trim() };
		},
		with: (more) => gitIn(cwd, { ...env, ...more }),
	};
}

/** The tracked files that are not as the last commit has them, as text. */
export const changedTracked = (git: Git): string[] => git.paths(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no', '--ignore-submodules=dirty']).map((entry) => shownPath(entry.slice(3)));

/** The lines of an output that ends each with a newline. */
export const linesOf = (output: string): string[] => output.split('\n').filter(Boolean);
