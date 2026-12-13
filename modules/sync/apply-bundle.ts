// Puts a Code bundle on a worktree: its commits are commits of the branch
// again, and its edits are edits that are not committed. It changes a worktree
// only when nothing there can get lost, and says why when it does not.
import { dirname, resolve } from 'node:path';
import { KalfaError } from '../../src/core/errors.ts';
import { currentBranch } from '../../src/core/git.ts';
import { stoppedIn } from '../../src/core/memory/home-conflict.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import { type CodeBundle, EDITS_REF, gitBundlePath, HEAD_REF } from './code-bundle.ts';
import { fileAt, type Git, gitIn, linesOf, shownPath } from './git-run.ts';

/** The commits the bundle stands on that the repository at `root` does not have; a fetch of origin brings them. */
export function missingBase(root: string, bundle: CodeBundle): string[] {
	const git = gitIn(root);
	return bundle.base.filter((commit) => !git.ok(['cat-file', '-e', `${commit}^{commit}`]));
}

export interface AppliedCode {
	/** How many commits the branch got; 0 when it had them all. */
	commits: number;
	/** Whether there are edits now that are not committed. */
	edits: boolean;
}

const named = (paths: readonly string[], max = 5) => `${paths.slice(0, max).join(', ')}${paths.length > max ? ` and ${paths.length - max} more` : ''}`;

function checkWorktree(worktree: string, git: Git, bundle: CodeBundle): void {
	const project = projectKey(mainCheckout(worktree));
	if (project !== bundle.project) throw new KalfaError(`the Code bundle is of ${bundle.project}, and ${worktree} is a checkout of ${project}`);
	const branch = currentBranch(worktree);
	if (branch !== bundle.branch) throw new KalfaError(`the Code bundle is of the branch ${bundle.branch}, and ${worktree} is on ${branch ?? 'no branch'}`);
	const stopped = stoppedIn(git.run(['rev-parse', '--absolute-git-dir']).trim());
	if (stopped) throw new KalfaError(`${worktree} has an unfinished ${stopped}; end it there first`);
	const changed = git.paths(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no', '--ignore-submodules=dirty']).map((entry) => shownPath(entry.slice(3)));
	if (changed.length) throw new KalfaError(`${worktree} has changes of its own that are not committed: ${named(changed)}; commit them, or put them away, first`);
	const missing = missingBase(worktree, bundle);
	if (missing.length) throw new KalfaError(`the Code bundle stands on commits that are not here (${named(missing.map((commit) => commit.slice(0, 10)))}); run git fetch origin, then try again`);
}

/** Brings the bundle's objects into the repository, with no ref: only the branch will name them. */
function fetchObjects(git: Git, dir: string, bundle: CodeBundle): void {
	const refs = { ...(bundle.commits ? { [HEAD_REF]: bundle.head } : {}), ...(bundle.edits ? { [EDITS_REF]: bundle.edits } : {}) };
	const file = resolve(gitBundlePath(dir));
	const heads = Object.fromEntries(linesOf(git.run(['bundle', 'list-heads', file])).map((line) => line.split(' ').reverse()));
	if (Object.entries(refs).some(([ref, commit]) => heads[ref] !== commit)) throw new KalfaError(`${file} does not hold the commits that its bundle.yaml names; take the Code bundle again`);
	git.run(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', file, ...Object.keys(refs)]);
}

const newFiles = (git: Git, from: string, to: string): string[] => git.paths(['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--diff-filter=A', from, to]);

/**
 * The files that a move of the worktree to `target` would write over. git
 * stops at an untracked one by itself, but takes an ignored one for something
 * that can be made again; a local `.env` cannot.
 */
function inTheWay(worktree: string, git: Git, target: string): string[] {
	/** The path itself, or the file that stands where one of its folders would be. */
	const blocking = (path: string): string | undefined => {
		if (fileAt(worktree, path)) return path;
		for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) {
			const found = fileAt(worktree, dir);
			if (found) return found.isDirectory() ? undefined : dir;
		}
		return undefined;
	};
	const blocked = [...new Set(newFiles(git, 'HEAD', target).map(blocking).filter((path) => path !== undefined))];
	if (!blocked.length) return [];
	return git.paths(['--literal-pathspecs', 'ls-files', '--others', '-z', '--', ...blocked.map(shownPath)]).map(shownPath);
}

/**
 * Leaves the edits in the files and takes them out of the index, so a commit
 * holds only what someone adds to it. git still knows the new files: without
 * that the next Code bundle would only name them as untracked.
 */
function unstage(git: Git, head: string, edits: string): void {
	git.run(['reset', '--quiet', '--mixed', head]);
	const added = newFiles(git, head, edits);
	if (added.length) git.paths(['--literal-pathspecs', 'add', '--intent-to-add', '--force', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: added.map((path) => `${path}\0`).join('') });
}

/**
 * Puts the Code bundle in `dir` on `worktree`, a checkout of its repository on
 * its branch. The branch may be behind the bundle, as a new one is that starts
 * at a commit of `bundle.base`; one that went on is refused, and so is a
 * worktree with changes of its own.
 */
export function applyCodeBundle(worktree: string, dir: string, bundle: CodeBundle): AppliedCode {
	const git = gitIn(worktree);
	checkWorktree(worktree, git, bundle);
	fetchObjects(git, dir, bundle);
	const { head, branch } = bundle;
	const before = git.run(['rev-parse', 'HEAD']).trim();
	if (!git.ok(['merge-base', '--is-ancestor', before, head])) {
		const own = git.run(['rev-list', '--count', `${head}..${before}`]).trim();
		throw new KalfaError(`the branch ${branch} went on here: it has ${own} commit(s) that the Code bundle does not have; join the two by hand`);
	}
	const commits = Number(git.run(['rev-list', '--count', `${before}..${head}`]));
	const target = bundle.edits ?? head;
	const blocked = inTheWay(worktree, git, target);
	if (blocked.length) throw new KalfaError(`${worktree} has files that git does not know and the Code bundle brings: ${named(blocked)}; move them away first`);
	// The files first: this is the step that can be refused, and then nothing has changed.
	git.run(['read-tree', '-m', '-u', before, target]);
	if (commits) git.run(['update-ref', '-m', 'kalfa: the commits of a Code bundle', `refs/heads/${branch}`, head, before]);
	if (bundle.edits) unstage(git, head, bundle.edits);
	return { commits, edits: bundle.edits !== undefined };
}
