// The merge of two commits of a Shared home (ADR 0004). It is made in a
// worktree beside the home, never in the live files, and only a result whose
// every file can be read leaves it. What git cannot join, and what it joins to
// something that kalfa cannot read, waits there for a person: the agent joins
// the texts with the Operator, and the next `kalfa sync now` checks the result like
// any other. No rule joins two texts here.
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { KalfaError } from '../../src/core/errors.ts';
import { UNFINISHED } from '../../src/core/memory/home.ts';
import { markersIn } from '../../src/core/memory/home-conflict.ts';
import { newerFormat, parseFormat } from '../../src/core/memory/home-format.ts';
import { type Fault, faultsOf } from './home-files.ts';
import { type Change, changesBetween, commitOf, contains, homeGit, readBlobs } from './home-git.ts';
import type { Git } from './git-run.ts';
import { mergeDir, type Stop, type StoppedFile, writeStop } from './sync-folder.ts';
import { SyncFault } from './trouble.ts';

/** The files among `changes`, which led to the commit or tree `to`, that cannot be used, whatever their content says they are. */
export function faultsIn(git: Git, to: string, changes: readonly Change[]): Fault[] {
	const written = changes.filter(({ blob }) => blob);
	if (!written.length) return [];
	const no = (path: string, why: string): Fault => ({ path, why });
	const odd = written.flatMap(({ path, mode }) => (!isPlain(mode) ? no(path, 'it is a link or a repository, and a Memory home holds plain files only') : path.includes('\uFFFD') ? no(path, 'its name is no text') : []));
	const bad = new Set(odd.map(({ path }) => path));
	const plain = written.filter(({ path }) => !bad.has(path));
	const content = readBlobs(git, plain.map(({ blob }) => blob!));
	const paths = git.run(['ls-tree', '-r', '-z', '--name-only', to]).split('\0').filter(Boolean);
	return [...odd, ...faultsOf(paths, plain.map(({ path, blob }) => ({ path, content: content.get(blob!)! })), readableFormat(git, to))];
}

/** The number of the home at `tree`; a format file that cannot be read is a fault of its own. */
function readableFormat(git: Git, tree: string): number | undefined {
	try {
		return formatAt(git, tree);
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return undefined;
	}
}

const isPlain = (mode: string | undefined): boolean => mode === '100644' || mode === '100755';

/** The number of the home at a commit or a tree; none when it has none. */
function formatAt(git: Git, tree: string, path = 'format.yaml'): number | undefined {
	return git.ok(['cat-file', '-e', `${tree}:format.yaml`]) ? parseFormat(git.run(['cat-file', 'blob', `${tree}:format.yaml`]), path) : undefined;
}

/** Why the home at `commit` is not for this kalfa: it is in a newer format. `where` it came from. */
export function newerAt(git: Git, commit: string, where = 'on the remote'): string | undefined {
	const problem = newerFormat(formatAt(git, commit, `format.yaml ${where}`));
	return problem && `the Shared home ${where}: ${problem}`;
}

export type Merged =
	/** A commit that has both sides, checked. */
	| { commit: string }
	/** It waits for a person, in the worktree. */
	| { stop: Stop }
	/** Files of this machine, as they are in the live home, that the other side must not get. */
	| { own: Fault[] };

/** Takes the worktree of a merge away, with what is in it. */
export function clearMerge(home: string): void {
	const git = homeGit(home);
	rmSync(mergeDir(home), { recursive: true, force: true });
	git.run(['worktree', 'prune']);
}

/** An edit must never land in another file than the one it was made in. `ort`, git's own choice, ignores that wish in every git before 2.50; `recursive` follows it, and is a name for the repaired `ort` since. */
const STRATEGY = ['--strategy', 'recursive', '--strategy-option', 'no-renames'];

/** Merges the commit `theirs` into `ours`; the live files of `home` stay as they are. */
export function mergeCommits(home: string, ours: string, theirs: string, message: string, now: Date): Merged {
	const git = homeGit(home);
	const ahead = contains(git, theirs, ours);
	if (ahead && !faultsIn(git, theirs, changesBetween(git, ours, theirs)).length) return { commit: theirs };
	const dir = mergeDir(home);
	clearMerge(home);
	mkdirSync(dirname(dir), { recursive: true });
	git.run(['worktree', 'add', '--quiet', '--detach', dir, ours]);
	const there = homeGit(dir);
	const { ok, said } = there.attempt(['merge', '--quiet', ...STRATEGY, '--no-ff', '--no-commit', '-m', message, theirs]);
	const unmerged = unmergedIn(there);
	if (!ok && !unmerged.length) {
		clearMerge(home);
		if (/unrelated histories/.test(said)) throw new SyncFault({ kind: 'settings' }, 'the two sides have no beginning in common: another machine started a Shared home of its own, and nothing joins the two (see kalfa sync init)');
		throw new KalfaError(`git could not merge: ${said}`);
	}
	const at = { at: now.toISOString(), ours, theirs };
	if (unmerged.length) return stopWith(home, { ...at, files: unmerged.map((path) => conflict(path, there)) });
	const result = check(there, ours, theirs);
	if (result.faults.length) return stopWith(home, { ...at, files: result.faults.map(asStopped) });
	if (result.own.length) {
		clearMerge(home);
		return { own: result.own };
	}
	return { commit: commitMerge(home, there) };
}

const asStopped = ({ path, why }: Fault): StoppedFile => ({ path, kind: 'fault', why });

function stopWith(home: string, stop: Stop): Merged {
	writeStop(home, stop);
	return { stop };
}

function commitMerge(home: string, there: Git): string {
	there.run(['commit', '--quiet', '--no-verify', '--allow-empty', '--no-edit']);
	const commit = commitOf(there, 'HEAD')!;
	clearMerge(home);
	return commit;
}

/** The files that git could not join and that nobody has added since. */
const unmergedIn = (there: Git): string[] => there.run(['diff', '--name-only', '-z', '--diff-filter=U']).split('\0').filter(Boolean);

/** The blobs of a file in a conflict: 2 is this machine's, 3 the other one's. */
export const sideOf = (there: Git, path: string, side: 2 | 3): string | undefined => (there.ok(['cat-file', '-e', `:${side}:${path}`]) ? there.run(['cat-file', 'blob', `:${side}:${path}`]) : undefined);

function conflict(path: string, there: Git): StoppedFile {
	const [ours, theirs] = [sideOf(there, path, 2), sideOf(there, path, 3)];
	const why = ours === undefined ? 'it was removed on this machine and changed on the other one' : theirs === undefined ? 'it was changed on this machine and removed on the other one' : 'both machines changed it';
	return { path, kind: 'conflict', why };
}

/** Checks what is staged in the worktree against both sides: each file that one of them has not in this form. A fault that is in our own file already is to be repaired there. */
function check(there: Git, ours: string, theirs: string): { faults: Fault[]; own: Fault[] } {
	const result = there.run(['write-tree']).trim();
	const incoming = changesBetween(there, ours, result);
	const changed = new Set(incoming.map(({ path }) => path));
	const outgoing = changesBetween(there, theirs, result).filter(({ path }) => !changed.has(path));
	return { faults: faultsIn(there, result, incoming), own: faultsIn(there, result, outgoing) };
}

/** The files of the staged result with more lines of a conflict than either side has: a text that was added before it was joined. */
function leftMarkers(there: Git, ours: string, theirs: string): Fault[] {
	const textAt = (tree: string, path: string) => (there.ok(['cat-file', '-e', `${tree}:${path}`]) ? there.run(['cat-file', 'blob', `${tree}:${path}`]) : '');
	const result = there.run(['write-tree']).trim();
	return changesBetween(there, ours, result)
		.filter(({ path, blob }) => blob && markersIn(textAt(result, path)) > Math.max(...[ours, theirs].map((side) => markersIn(textAt(side, path)))))
		.map(({ path }) => ({ path, why: 'it still has the lines that git puts around two texts' }));
}

export type Finished =
	/** The repaired commit, checked as any other. */
	| { commit: string }
	| { stop: Stop }
	/** The merge was ended by hand in the worktree, so it starts again. */
	| 'gone';

/**
 * Looks at a merge that waited for a person. Each file that git could not join
 * has to be added in the worktree, as with any merge of git: a file that one side
 * removed has no markers that could tell it was looked at. Then the result has to
 * pass the check that a merge without a conflict passes.
 */
export function finishMerge(home: string, stop: Stop): Finished {
	const there = homeGit(mergeDir(home));
	const unmerged = unmergedIn(there);
	if (unmerged.length) return { stop: keepStop(home, stop, unmerged.map((path) => conflict(path, there))) };
	const head = commitOf(there, 'HEAD')!;
	const merging = there.ok(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
	if (!merging && !contains(there, head, stop.theirs)) {
		clearMerge(home);
		return 'gone';
	}
	there.run(['add', '--all', '--', '.', UNFINISHED]);
	const { faults, own } = check(there, stop.ours, stop.theirs);
	const left = leftMarkers(there, stop.ours, stop.theirs);
	const marked = new Set(left.map(({ path }) => path));
	const all = [...left, ...[...faults, ...own].filter(({ path }) => !marked.has(path))];
	if (all.length) return { stop: keepStop(home, stop, all.map(asStopped)) };
	return { commit: commitMerge(home, there) };
}

function keepStop(home: string, stop: Stop, files: StoppedFile[]): Stop {
	const next = { ...stop, files };
	writeStop(home, next);
	return next;
}
