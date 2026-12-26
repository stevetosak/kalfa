// What is unfinished in a checkout: its branch, the commits that origin does not
// have, and its edits as one commit more. Nothing of the checkout changes for
// it, byte for byte: the edits are staged in a copy of its index, and the caller
// says where the new objects go. make-bundle.ts sends it, and apply-bundle.ts
// asks whether a checkout still has the code that another machine went on from.
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stoppedIn } from '../../src/core/memory/home-conflict.ts';
import type { Code, LeftOut, Untracked } from './code-bundle.ts';
import { changedTracked, fileAt, type Git, gitIn, linesOf, sha256Of, shownPath } from './git-run.ts';
import { moveIn } from './pickup-note.ts';
import type { SecretFinding } from './secret-scan.ts';

const MB = 1024 * 1024;
/** The most bytes of one file. An edit of a larger one is left out; a commit that holds one stops the bundle, because a commit goes whole or not at all. */
export const FILE_MAX = 10 * MB;

/** The most names of untracked files that a bundle holds. */
const UNTRACKED_MAX = 200;

/** Why the checkout's code cannot go on elsewhere as it is. A bundle in the middle of a merge would lose that it is one. */
export class NoBundle extends Error {
	readonly findings: SecretFinding[];
	constructor(reason: string, findings: SecretFinding[] = []) {
		super(reason);
		this.findings = findings;
	}
}

/** git-lfs copies the content of each file that git compares into the checkout's .git; its files are left out anyway, so it does not run. */
export const NO_LFS = {
	GIT_CONFIG_COUNT: '3',
	GIT_CONFIG_KEY_0: 'filter.lfs.clean',
	GIT_CONFIG_VALUE_0: '',
	GIT_CONFIG_KEY_1: 'filter.lfs.process',
	GIT_CONFIG_VALUE_1: '',
	GIT_CONFIG_KEY_2: 'filter.lfs.required',
	GIT_CONFIG_VALUE_2: 'false',
};

/** Where git keeps things for the checkout, as absolute paths; a worktree has its own index and shares the objects. */
export function gitPaths(git: Git) {
	const [gitDir, index, objects, format] = linesOf(git.run(['rev-parse', '--path-format=absolute', '--git-dir', '--git-path', 'index', '--git-path', 'objects', '--show-object-format'])) as [string, string, string, string];
	return { gitDir, index, objects, format };
}

export type GitPaths = ReturnType<typeof gitPaths>;

/** A branch, its last commit and that one's time. */
export interface BranchHead {
	branch: string;
	head: string;
	headAt: string;
}

/** Whether a checkout on no branch, such as one of a tag that someone looks at, has nothing that a branch or origin does not have. */
const isFinished = (git: Git): boolean =>
	git.ok(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']) && git.run(['rev-list', '--max-count=1', 'HEAD', '--not', '--branches', '--remotes=origin', '--']) === '' && changedTracked(git.with(NO_LFS)).length === 0;

/** The branch of a checkout that is in a state that can go on elsewhere; none when it is on no branch and has nothing unfinished. */
export function branchOf(git: Git, { gitDir }: GitPaths): BranchHead | undefined {
	if (!linesOf(git.run(['remote'])).includes('origin')) throw new NoBundle('the repository has no origin');
	const stopped = stoppedIn(gitDir);
	if (stopped) throw new NoBundle(`a ${stopped} is not finished there`);
	if (!git.ok(['symbolic-ref', '--quiet', 'HEAD'])) {
		if (isFinished(git)) return undefined;
		throw new NoBundle('it is on no branch');
	}
	const branch = git.run(['symbolic-ref', '--short', 'HEAD']).trim();
	if (!git.ok(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])) throw new NoBundle(`the branch ${branch} has no commit yet`);
	const unmerged = [...new Set(git.paths(['ls-files', '--unmerged', '-z']).map((entry) => shownPath(entry.slice(entry.indexOf('\t') + 1))))];
	if (unmerged.length) throw new NoBundle(`git could not merge ${unmerged.join(', ')}`);
	const [head, headAt] = linesOf(git.run(['show', '--no-patch', '--no-show-signature', '--format=%H%n%cI', 'HEAD'])) as [string, string];
	if (moveIn(gitDir, { branch, head })) throw new NoBundle(`a kalfa sync pickup was stopped half way there; kalfa sync pickup ${branch} finishes it`);
	return { branch, head, headAt: new Date(headAt).toISOString() };
}

/** A copy of the index that git reads as it reads the original. */
function copyIndex(index: string, to: string): void {
	copyFileSync(index, to);
	// git compares a file's content, not only its times, when the file is not older than the index; a copy that looks newer would hide an edit made in that moment.
	const at = Math.floor(statSync(index).mtimeMs) / 1000;
	utimesSync(to, at, at);
}

interface Change {
	/** Its mode and object in HEAD. */
	mode: string;
	object: string;
	submodule: boolean;
	path: string;
}

/** Every tracked file that is not as HEAD has it, staged or not. */
function changes(git: Git): Change[] {
	const raw = git.paths(['diff-index', '--raw', '-z', '--no-abbrev', '--no-renames', '--ignore-submodules=untracked', 'HEAD', '--']);
	return raw.flatMap((entry, at) => {
		const [, mode, now, object] = /^:(\d+) (\d+) (\S+) /.exec(entry) ?? [];
		return mode && at % 2 === 0 ? [{ mode, object: object!, submodule: [mode, now].includes('160000'), path: raw[at + 1]! }] : [];
	});
}

/** The files of `changed` that git-lfs keeps, by their attribute. */
function lfsPaths(git: Git, changed: readonly Change[]): Set<string> {
	if (!changed.length) return new Set();
	// Three fields per file: its path, the attribute and its value.
	const fields = git.paths(['check-attr', '-z', '--stdin', 'filter'], { input: changed.map(({ path }) => `${path}\0`).join('') });
	return new Set(fields.filter((_, at) => at % 3 === 0 && fields[at + 2] === 'lfs'));
}

/**
 * Whether the file is the one that its git-lfs pointer in HEAD names. Without
 * git-lfs, git sees a change in each file that it has to compare, as it has to
 * right after a checkout.
 */
function isAsPointed(checkout: string, git: Git, { mode, object, path }: Change): boolean {
	const size = fileAt(checkout, path)?.size;
	if (!Number(mode) || size === undefined) return false;
	const pointer = git.run(['cat-file', 'blob', object]);
	return pointer.includes(`\nsize ${size}\n`) && pointer.includes(`\noid sha256:${sha256Of(checkout, path)}\n`);
}

type Kept = Change & { why: LeftOut['why'] };

/** The changed files whose content cannot go with the bundle, and why. */
function leftOutOf(checkout: string, git: Git, changed: readonly Change[], limit: number): Kept[] {
	const lfs = lfsPaths(git, changed);
	const why = ({ path, submodule }: Change): LeftOut['why'] | undefined => {
		if (submodule) return 'submodule';
		if (lfs.has(path)) return 'lfs';
		return (fileAt(checkout, path)?.size ?? 0) > limit ? 'large' : undefined;
	};
	return changed.flatMap((change) => {
		const reason = why(change);
		return reason ? [{ ...change, why: reason }] : [];
	});
}

/**
 * The tree of the checkout's tracked files as they are now, with the files that
 * cannot go as HEAD has them. `git` writes to the copy of the index and to the
 * repository of the bundle.
 */
function editedTree(checkout: string, git: Git, limit: number): { tree: string; leftOut: LeftOut[] } {
	// A file that was only touched is as before. It fails where one did change, which is the normal case.
	git.ok(['update-index', '-q', '--refresh']);
	const kept = leftOutOf(checkout, git, changes(git), limit);
	if (kept.length) {
		// Mode 0 takes a file out that HEAD does not have.
		const asInHead = kept.map(({ mode, object, path }) => `${Number(mode) ? mode : 0} ${object}\t${path}\0`);
		git.paths(['update-index', '--replace', '-z', '--index-info'], { input: asInHead.join('') });
	}
	const keptPaths = new Set(kept.map(({ path }) => path));
	const edited = git.paths(['diff-files', '--name-only', '-z', '--ignore-submodules=all']).filter((path) => !keptPaths.has(path));
	if (edited.length) git.paths(['update-index', '--add', '--remove', '-z', '--stdin'], { input: edited.map((path) => `${path}\0`).join('') });
	const leftOut = kept.filter((change) => change.why !== 'lfs' || !isAsPointed(checkout, git, change)).map(({ path, why }) => ({ path: shownPath(path), why }));
	return { tree: git.run(['write-tree']).trim(), leftOut };
}

/** A commit of the edits on `head`. The same edits on the same commit give the same hash, so a second run can be told from a change. */
function commitEdits(git: Git, { branch, head, headAt }: BranchHead, tree: string): string | undefined {
	if (tree === git.run(['rev-parse', `${head}^{tree}`]).trim()) return undefined;
	const dated = git.with({ GIT_AUTHOR_DATE: headAt, GIT_COMMITTER_DATE: headAt });
	return dated.run(['commit-tree', tree, '-p', head, '-m', `The edits on ${branch} that were not committed`]).trim();
}

/** The commit of the checkout's edits, staged in a copy of `index` at `aside.index`, with its objects in `aside.objects`; and the files it leaves out. */
export function editsOf(checkout: string, index: string, aside: { index: string; objects: string }, at: BranchHead, limit: number): { edits?: string; leftOut: LeftOut[] } {
	// A clone that checked out nothing has no index, and so no edits.
	if (!existsSync(index)) return { leftOut: [] };
	copyIndex(index, aside.index);
	const git = gitIn(checkout, { ...NO_LFS, GIT_INDEX_FILE: aside.index, GIT_OBJECT_DIRECTORY: aside.objects });
	const { tree, leftOut } = editedTree(checkout, git, limit);
	return { edits: commitEdits(git, at, tree), leftOut };
}

/** The branch's commits that origin does not have, and the commits they stand on, which it has. */
export function unpushed(git: Git, head: string): { commits: string[]; base: string[] } {
	const listed = linesOf(git.run(['rev-list', '--boundary', head, '--not', '--remotes=origin', '--']));
	const commits = listed.filter((line) => !line.startsWith('-'));
	return { commits, base: commits.length ? listed.filter((line) => line.startsWith('-')).map((line) => line.slice(1)) : [head] };
}

/** Whether origin still has these commits of the branch: it loses them with a branch that is deleted there, and a bundle that stands on them is of no use then. */
export const isOnOrigin = (git: Git, commits: readonly string[]): boolean => !commits.length || git.run(['rev-list', '--max-count=1', ...commits, '--not', '--remotes=origin', '--']) === '';

/** A repository in the checkout is no file of it, and can be one of a Local project: git ends its name with a slash, and it is not named. */
export function untrackedFiles(git: Git): Untracked {
	const all = git.paths(['ls-files', '--others', '--exclude-standard', '-z']).filter((path) => !path.endsWith('/'));
	return { names: all.slice(0, UNTRACKED_MAX).map(shownPath), more: Math.max(0, all.length - UNTRACKED_MAX) };
}

/** The code that the worktree has now, as a bundle of it would name it; none when it is in a state that gives no bundle. The edits are in the repository's own objects then, under no ref. */
export function codeNow(worktree: string): (Code & { leftOut: LeftOut[] }) | undefined {
	const git = gitIn(worktree);
	const paths = gitPaths(git);
	const work = mkdtempSync(join(tmpdir(), 'kalfa-code-'));
	try {
		const at = branchOf(git, paths);
		return at && { head: at.head, ...editsOf(worktree, paths.index, { index: join(work, 'index'), objects: paths.objects }, at, FILE_MAX) };
	} catch (error) {
		if (error instanceof NoBundle) return undefined;
		throw error;
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
