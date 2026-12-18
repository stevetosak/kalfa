// Puts a Code bundle on a worktree: its commits are commits of the branch
// again, and its edits are edits that are not committed. It changes a worktree
// only when nothing there can get lost, and says why when it does not. A
// worktree without changes of its own whose branch the bundle goes on from just
// moves on. One that still has the code that the other machine went on from, or
// that came from that checkout itself, moves on too, and what it had stays under
// a ref of kalfa's own: that is the way back of work that went to another
// machine, however often it goes there and back.
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { KalfaError } from '../../src/core/errors.ts';
import { currentBranch } from '../../src/core/git.ts';
import { stoppedIn } from '../../src/core/memory/home-conflict.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import { type Code, type CodeBundle, EDITS_REF, gitBundlePath, hasCode, HEAD_REF, isSameCode } from './code-bundle.ts';
import { codeNow } from './code-state.ts';
import { changedTracked, type Git, gitIn, linesOf } from './git-run.ts';
import { finishMove, gitDirOf, headOf, moveWorktree, named } from './move-worktree.ts';
import { isAsPicked, notePicked, type Picked, pickedOn } from './pickup-note.ts';

/** The commits the bundle stands on that the repository at `root` does not have; a fetch of origin brings them. */
export function missingBase(root: string, bundle: CodeBundle): string[] {
	const git = gitIn(root);
	return bundle.base.filter((commit) => !git.ok(['cat-file', '-e', `${commit}^{commit}`]));
}

/** Where a bundle comes from: the machine, and the checkout by the name it has there. */
export type Source = Pick<Picked, 'machine' | 'checkout'>;

export interface AppliedCode {
	/** How many commits the branch got; 0 when it had them all. */
	commits: number;
	/** Whether there are edits now that are not committed. */
	edits: boolean;
	/** The ref that has the code that was here, when it was not all in the bundle's own commits. */
	kept?: string;
}

function checkWorktree(worktree: string, git: Git, bundle: CodeBundle): void {
	const project = projectKey(mainCheckout(worktree));
	if (project !== bundle.project) throw new KalfaError(`the Code bundle is of ${bundle.project}, and ${worktree} is a checkout of ${project}`);
	const branch = currentBranch(worktree);
	if (branch !== bundle.branch) throw new KalfaError(`the Code bundle is of the branch ${bundle.branch}, and ${worktree} is on ${branch ?? 'no branch'}`);
	const stopped = stoppedIn(gitDirOf(git));
	if (stopped) throw new KalfaError(`${worktree} has an unfinished ${stopped}; end it there first`);
	if (git.run(['config', '--type=bool', '--default=false', '--get', 'core.sparseCheckout']).trim() === 'true') throw new KalfaError(`${worktree} is a sparse checkout, and a Code bundle needs every file of the repository; git sparse-checkout disable brings them`);
	const missing = missingBase(worktree, bundle);
	if (missing.length) throw new KalfaError(`the Code bundle stands on commits that are not here (${named(missing.map((commit) => commit.slice(0, 10)))}); run git fetch origin, then try again`);
}

/** Brings the objects of the bundle in `dir` into the repository at `root`, with no ref: only the branch will name them. */
export function takeObjects(root: string, dir: string, bundle: CodeBundle): void {
	if (!hasCode(bundle)) return;
	const git = gitIn(root);
	const refs = { ...(bundle.commits ? { [HEAD_REF]: bundle.head } : {}), ...(bundle.edits ? { [EDITS_REF]: bundle.edits } : {}) };
	const file = resolve(gitBundlePath(dir));
	const heads = Object.fromEntries(linesOf(git.run(['bundle', 'list-heads', file])).map((line) => line.split(' ').reverse()));
	if (Object.entries(refs).some(([ref, commit]) => heads[ref] !== commit)) throw new KalfaError(`${file} does not hold the commits that its bundle.yaml names; take the Code bundle again`);
	git.run(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', file, ...Object.keys(refs)]);
}

/** Where the code that a pickup took off a branch is kept, by the branch and the time. */
export const KEPT = 'refs/kalfa/kept/';
/** How long it is kept. */
export const KEPT_DAYS = 30;

/**
 * Keeps a state of the worktree under a ref, in the form of a git stash: a
 * commit of the files on the branch's last commit, with one more of the index.
 * So `git stash apply <ref>` puts the edits back, and the ref holds the commits.
 */
function keep(worktree: string, git: Git, branch: string, { head, edits }: Code, now: Date): string {
	const work = mkdtempSync(join(tmpdir(), 'kalfa-keep-'));
	try {
		const index = git.run(['rev-parse', '--path-format=absolute', '--git-path', 'index']).trim();
		const copy = join(work, 'index');
		if (existsSync(index)) copyFileSync(index, copy);
		const commitOf = (tree: string, message: string, parents: string[]) => git.run(['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message]).trim();
		const staged = commitOf(git.with({ GIT_INDEX_FILE: copy }).run(['write-tree']).trim(), `The index of ${branch}`, [head]);
		const kept = commitOf(`${edits ?? head}^{tree}`, `The code of ${branch} before kalfa sync pickup`, [head, staged]);
		const ref = `${KEPT}${branch}/${now.toISOString().replace(/[-:.]/g, '')}`;
		git.run(['update-ref', ref, kept, '']);
		return ref;
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

/** Lets go of what was kept for long enough, in the repository of the checkout. */
export function dropOldKept(root: string, now = new Date()): void {
	const git = gitIn(root);
	const oldest = now.getTime() / 1000 - KEPT_DAYS * 24 * 3600;
	for (const line of linesOf(git.run(['for-each-ref', '--format=%(committerdate:unix) %(refname)', KEPT]))) {
		const [at, ref] = line.split(' ') as [string, string];
		if (Number(at) < oldest) git.run(['update-ref', '-d', ref]);
	}
}

function refuseBranch(git: Git, { branch, head }: CodeBundle, tip: string): never {
	const own = git.run(['rev-list', '--count', `${head}..${tip}`]).trim();
	throw new KalfaError(`the branch ${branch} went on here: it has ${own} commit(s) that the Code bundle does not have; join the two by hand`);
}

/** Refuses a bundle for a branch that is checked out nowhere, when a worktree of it at `tip` could not take the bundle, so none is made for nothing. */
export function checkBranch(root: string, tip: string, bundle: CodeBundle): void {
	const git = gitIn(root);
	if (!git.ok(['merge-base', '--is-ancestor', tip, bundle.head]) && !(bundle.from && isSameCode({ head: tip }, bundle.from))) refuseBranch(git, bundle, tip);
}

/** What the worktree has now, when the bundle can take its place, and whether it has to be kept; else the reason why not. */
function codeBefore(worktree: string, git: Git, bundle: CodeBundle, source: Source): { code: Code; isKept: boolean } {
	const head = headOf(git);
	const changed = changedTracked(git);
	if (!changed.length && git.ok(['merge-base', '--is-ancestor', head, bundle.head])) return { code: { head }, isKept: false };
	const code = codeNow(worktree);
	if (code) {
		const state = { head: code.head, ...(code.edits && { edits: code.edits }) };
		if (isSameCode(state, bundle)) return { code: state, isKept: false };
		const picked = pickedOn(gitDirOf(git), bundle.branch);
		const isOfSource = isAsPicked(state, picked) && picked.machine === source.machine && picked.checkout === source.checkout;
		if (isOfSource || (bundle.from && isSameCode(state, bundle.from))) return { code: state, isKept: true };
	}
	if (changed.length) throw new KalfaError(`${worktree} has changes of its own that are not committed: ${named(changed)}; commit them, or put them away, first`);
	return refuseBranch(git, bundle, head);
}

/**
 * Puts the Code bundle in `dir` on `worktree`, a checkout of its repository on
 * its branch. The branch may be behind the bundle, as a new one is that starts
 * at a commit of `bundle.base`. A move that was stopped half way here is
 * finished first.
 */
export function applyCodeBundle(worktree: string, dir: string, bundle: CodeBundle, source: Source, now = new Date()): AppliedCode {
	const git = gitIn(worktree);
	checkWorktree(worktree, git, bundle);
	takeObjects(worktree, dir, bundle);
	finishMove(worktree);
	const { code, isKept } = codeBefore(worktree, git, bundle, source);
	const { branch, head, edits } = bundle;
	const to: Picked = { ...source, head, ...(edits && { edits }) };
	if (isSameCode(code, bundle)) {
		notePicked(gitDirOf(git), branch, to);
		return { commits: 0, edits: edits !== undefined };
	}
	const commits = Number(git.run(['rev-list', '--count', `${code.head}..${head}`]));
	let kept: string | undefined;
	moveWorktree(worktree, { branch, old: code, to }, () => {
		if (isKept) kept = keep(worktree, git, branch, code, now);
	});
	return { commits, edits: edits !== undefined, ...(kept && { kept }) };
}
