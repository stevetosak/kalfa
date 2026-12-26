// A quick look at a checkout, before the one that packs its code (look.ts). That
// one runs some twenty git commands, and a machine can have forty worktrees of
// which no more than a few have changed since the sync two minutes ago. This one
// asks git two things, what is changed and what origin does not have, and answers
// whether anything is unfinished there at all, and by a mark whether it is still
// as it was at the last full look. It changes nothing.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { stoppedIn } from '../../src/core/memory/home-conflict.ts';
import { builtAt } from './apart.ts';
import { NO_LFS } from './code-state.ts';
import { fileAt, gitArgs, gitEnv } from './git-run.ts';
import { hasPicked } from './pickup-note.ts';

export interface Glance {
	branch?: string;
	/** On a branch, with every commit on origin and no tracked file changed. */
	isFinished: boolean;
	/** The same for as long as nothing changed that a full look would see. */
	mark: string;
}

const run = promisify(execFile);
const MAX_OUTPUT = 64 * 1024 * 1024;

/** The output of git with each byte as one character, since a path can be no valid text. */
const git = async (root: string, args: readonly string[]): Promise<string> => (await run('git', gitArgs(args), { cwd: root, env: gitEnv(NO_LFS), encoding: 'latin1', maxBuffer: MAX_OUTPUT })).stdout;

/** The git folder of a checkout, without a git command: a worktree has a file that names it. */
function gitDirAt(root: string): string {
	const path = resolve(root, '.git');
	if (statSync(path).isDirectory()) return path;
	return resolve(root, /^gitdir: (.+)$/m.exec(readFileSync(path, 'utf8'))![1]!);
}

/** The path in an entry of `git status` for a file that differs from the last commit; none for one that git does not know. */
const changedPath = (entry: string): string | undefined => /^(?:1(?: \S+){7}|u(?: \S+){9}) ([^]+)$/.exec(entry)?.[1];

/** What tells one content of a file from another without a read of it. */
function stampOf(root: string, path: string): string {
	const file = fileAt(root, path);
	return file ? [path, file.mtimeMs, file.ctimeMs, file.size, file.ino].join(' ') : `${path} gone`;
}

/** Looks at the checkout at `root`; none where only a full look can tell: git gives no answer, or code of another machine was put there. */
export async function glanceAt(root: string): Promise<Glance | undefined> {
	try {
		const gitDir = gitDirAt(root);
		if (hasPicked(gitDir)) return undefined;
		const status = (await git(root, ['status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--untracked-files=all'])).split('\0').filter(Boolean);
		const header = (name: string) => status.find((line) => line.startsWith(`# branch.${name} `))?.slice(`# branch.${name} `.length);
		const [oid, name] = [header('oid'), header('head')];
		if (!oid || oid === '(initial)') return undefined;
		const beyond = await git(root, ['rev-list', '--boundary', oid, '--not', '--remotes=origin', '--']);
		const entries = status.filter((line) => !line.startsWith('# '));
		const changed = entries.flatMap((entry) => changedPath(entry) ?? []);
		const stopped = stoppedIn(gitDir);
		const branch = name === '(detached)' ? undefined : Buffer.from(name!, 'latin1').toString('utf8');
		const seen = [builtAt(), oid, name, stopped, beyond, ...entries, ...changed.map((path) => stampOf(root, path))];
		return {
			...(branch && { branch }),
			isFinished: branch !== undefined && !stopped && !changed.length && !beyond,
			mark: createHash('sha256').update(seen.join('\0'), 'latin1').digest('hex'),
		};
	} catch {
		// The full look says what is wrong there.
		return undefined;
	}
}
