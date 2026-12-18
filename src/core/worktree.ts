// A Task's own git worktree: next to the repository, on the Task's branch,
// made from origin's default branch (or a base) when the branch is new. The
// herdr Module's `kalfa herdr space open --task` and the agents Module's worker
// sessions (ADR 0005) give a Task its own checkout this way, so it never
// changes the checkout another session works in. They get it through
// src/cli/task-worktree.ts, which also builds it.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { KalfaError } from './errors.ts';
import { currentBranch } from './git.ts';
import { mainCheckout } from './private-dir.ts';
import { repoRootOf } from './project.ts';
import { samePath } from './same-path.ts';
import { taskIdOf } from './task-record.ts';

export type GitRun = (cwd: string, args: string[]) => string;

export const gitRun: GitRun = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const succeeds = (git: GitRun, cwd: string, args: string[]) => {
	try {
		git(cwd, args);
		return true;
	} catch {
		return false;
	}
};

/** The remote's default branch, e.g. `origin/main`. */
export function remoteDefault(git: GitRun, main: string): string {
	try {
		return git(main, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
	} catch {
		const known = ['origin/main', 'origin/master'].find((ref) => succeeds(git, main, ['rev-parse', '--verify', '--quiet', ref]));
		if (!known) throw new KalfaError('origin has no default branch kalfa can find; run: git remote set-head origin --auto');
		return known;
	}
}

export interface Worktree {
	path: string;
	/** What was done, for the Operator. */
	note: string;
}

/** Where the worktree of a Task goes: next to the repository, in `<repo>.worktrees/<task>`. */
export const worktreePath = (main: string, task: string) => join(dirname(main), `${basename(main)}.worktrees`, task);

/** The commit `base` names: a ref as given, else the branch of that name on origin. */
function baseRef(git: GitRun, main: string, base: string): string {
	const ref = [base, `origin/${base}`].find((candidate) => succeeds(git, main, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]));
	if (!ref) throw new KalfaError(`--base ${base}: no branch, tag or commit of that name here or on origin`);
	return ref;
}

/**
 * The Task's worktree on `branch`: an existing one is used; else the branch is
 * checked out there when it exists (here or on origin), or made after a fetch
 * from `base` when given, else from origin's default branch (from HEAD when
 * there is no origin). `base` counts only for a new branch.
 */
export function prepareWorktree(main: string, branch: string, git: GitRun = gitRun, base?: string): Worktree {
	const path = worktreePath(main, taskIdOf(branch));
	const unused = base ? `; --base ${base} is not used, the branch exists` : '';
	if (existsSync(path)) {
		const root = repoRootOf(path);
		if (root !== path || !samePath(mainCheckout(path), main)) throw new KalfaError(`${path} exists and is not a worktree of ${main}; move it away`);
		const on = currentBranch(path);
		if (on !== branch) throw new KalfaError(`the worktree ${path} is on ${on ?? 'no branch'}, not ${branch}`);
		return { path, note: `Worktree ${path} (${branch}) exists: using it${unused}` };
	}
	const origin = git(main, ['remote']).split('\n').includes('origin');
	if (origin) git(main, ['fetch', '--quiet', 'origin']);
	if (succeeds(git, main, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])) {
		git(main, ['worktree', 'add', '--quiet', path, branch]);
		return { path, note: `Worktree ${path} on the existing branch ${branch}${unused}` };
	}
	if (origin && succeeds(git, main, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`])) {
		git(main, ['worktree', 'add', '--quiet', '--track', '-b', branch, path, `origin/${branch}`]);
		return { path, note: `Worktree ${path} on ${branch}, tracking origin/${branch}${unused}` };
	}
	const from = base ? baseRef(git, main, base) : origin ? remoteDefault(git, main) : 'HEAD';
	git(main, ['worktree', 'add', '--quiet', '--no-track', '-b', branch, path, from]);
	const what = base || origin ? from : `HEAD (${currentBranch(main) ?? 'detached'}; no origin)`;
	return { path, note: `Worktree ${path} on the new branch ${branch} from ${what}` };
}
