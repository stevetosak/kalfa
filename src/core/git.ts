import { spawnSync } from 'node:child_process';

/** The checked-out branch at `root`; `undefined` on a detached HEAD or outside git. */
export function currentBranch(root: string): string | undefined {
	const out = spawnSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' });
	return out.status === 0 ? out.stdout.trim() : undefined;
}

const git = (root: string, args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });

/**
 * The default branch at `root`: the one origin's HEAD names, else `main` or
 * `master`, whichever is there (a clone made before origin/HEAD, or none).
 */
export function defaultBranch(root: string): string {
	const head = git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
	const ref = head.status === 0 ? head.stdout.trim() : '';
	if (ref.startsWith('origin/')) return ref.slice('origin/'.length);
	const has = (branch: string) => git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0;
	return has('main') || !has('master') ? 'main' : 'master';
}

/** The commit checked out at `root`, and how many commits up to it no remote branch known here has: all of them without a remote. `undefined` before the first commit or outside git. */
export function headCommit(root: string): { commit: string; unpushed: number } | undefined {
	const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
	if (head.status !== 0) return undefined;
	const commit = head.stdout.trim();
	const count = git(root, ['rev-list', '--count', commit, '--not', '--remotes']);
	return count.status === 0 ? { commit, unpushed: Number(count.stdout.trim()) } : undefined;
}

/** Whether the repository at `root` has the commit `commit`. */
export const hasCommit = (root: string, commit: string): boolean => git(root, ['cat-file', '-e', `${commit}^{commit}`]).status === 0;

/** The commit time of HEAD; `undefined` outside git or before the first commit. */
export function headTime(root: string): Date | undefined {
	const out = git(root, ['log', '-1', '--format=%cI']);
	const time = out.status === 0 ? out.stdout.trim() : '';
	return time ? new Date(time) : undefined;
}

/**
 * The local day (YYYY-MM-DD) of each commit on every ref, by committer date:
 * a rebase or a merge is work on the day it was made. With `since` (a local
 * YYYY-MM-DD), the commits from that day's start on; none outside git.
 */
export function commitDays(root: string, since?: string): string[] {
	const out = git(root, ['log', '--all', '--format=%cd', '--date=format-local:%Y-%m-%d', ...(since ? [`--since=${since} 00:00`] : [])]);
	return out.status === 0 ? out.stdout.split('\n').filter(Boolean) : [];
}

/** The commits on HEAD after `since`, newest first, as `<short hash> <subject>`; at most `max`, and how many more there are. */
export function commitsSince(root: string, since: Date, max: number): { lines: string[]; more: number } {
	// `--after` keeps a commit of the same second; the strict test on %ct drops it.
	const out = git(root, ['log', `--after=${since.toISOString()}`, '--format=%ct %h %s']);
	const all = (out.status === 0 ? out.stdout.split('\n').filter(Boolean) : [])
		.filter((line) => Number(line.slice(0, line.indexOf(' '))) * 1000 > since.getTime())
		.map((line) => line.slice(line.indexOf(' ') + 1));
	return { lines: all.slice(0, max), more: Math.max(0, all.length - max) };
}

/** The branches that the repository at `root` has, by where they are: here, and on origin as of the last fetch. */
export function branchesOf(root: string): { here: ReadonlySet<string>; origin: ReadonlySet<string> } {
	const names = (prefix: string): ReadonlySet<string> => new Set(git(root, ['for-each-ref', '--format=%(refname)', prefix]).stdout?.split('\n').filter(Boolean).map((ref) => ref.slice(prefix.length)));
	return { here: names('refs/heads/'), origin: names('refs/remotes/origin/') };
}

/** The checkouts of the repository at `root`, the main one first, each with its branch; none for one on no branch. */
export function checkoutsOf(root: string): { path: string; branch?: string }[] {
	const blocks = git(root, ['worktree', 'list', '--porcelain']).stdout?.split('\n\n') ?? [];
	const line = (block: string, word: string) => block.split('\n').find((l) => l.startsWith(`${word} `))?.slice(word.length + 1);
	return blocks.flatMap((block) => {
		const [path, branch] = [line(block, 'worktree'), line(block, 'branch')];
		return path ? [{ path, ...(branch && { branch: branch.replace(/^refs\/heads\//, '') }) }] : [];
	});
}

/** The same by branch; a checkout on no branch is left out. */
export const checkoutsByBranch = (root: string): Map<string, string> => new Map(checkoutsOf(root).flatMap(({ path, branch }) => (branch ? [[branch, path] as const] : [])));

/** How many commits of the branch `branch` no remote branch known here has. */
export const unpushedOn = (root: string, branch: string): number => Number(git(root, ['rev-list', '--count', `refs/heads/${branch}`, '--not', '--remotes']).stdout?.trim()) || 0;

/** How many files of the checkout at `root` are changed or new; the ignored ones do not count. */
export const changedFiles = (root: string): number => (git(root, ['status', '--porcelain']).stdout ?? '').split('\n').filter(Boolean).length;
