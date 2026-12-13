// Makes the Code bundle of one checkout. The checkout stays as it is, byte for
// byte: the edits are staged in a copy of its index, the new objects go into a
// repository of their own in a temporary folder, which reads the checkout's
// objects, and the refs that a git bundle needs are made there. So a run that
// fails half way leaves nothing behind in the checkout, and two at once, also
// in two worktrees of one repository, do not meet. Only the time of an object
// that git would write again is renewed, as git does to keep it from its gc.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stoppedIn } from '../../src/core/memory/home-conflict.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import { type CodeBundle, EDITS_REF, HEAD_REF, type LeftOut, type Untracked, writeCodeBundle } from './code-bundle.ts';
import { fileAt, type Git, gitIn, linesOf, sha256Of, shownPath, TooMuchOutput } from './git-run.ts';
import { type AddedText, scanCommits } from './scan-commits.ts';
import { scanForSecrets, type SecretFinding, type SecretScanner } from './secret-scan.ts';

/** How much a Code bundle takes, in bytes. It is sent at the end of turns, and an ordinary change is some kilobytes. */
export interface BundleLimits {
	/** One file. An edit of a larger one is left out; a commit that holds one stops the bundle, because a commit goes whole or not at all. */
	file: number;
	/** The text of the change that the secret scan reads. */
	change: number;
	/** The git bundle. */
	bundle: number;
}

const MB = 1024 * 1024;
export const BUNDLE_LIMITS: BundleLimits = { file: 10 * MB, change: 64 * MB, bundle: 25 * MB };

/** The most names of untracked files that a bundle holds. */
const UNTRACKED_MAX = 200;

export type CodeBundleResult =
	/** The folder holds the bundle. */
	| { state: 'made'; bundle: CodeBundle }
	/** Nothing is unfinished but for untracked files. */
	| { state: 'nothing'; untracked: Untracked }
	/** There is unfinished code and no bundle of it: the reason as a line for the Operator, and the secrets that were found. */
	| { state: 'stopped'; reason: string; findings: SecretFinding[] };

export interface MakeOptions {
	/** The Task the checkout works on, for the manifest. */
	task?: string;
	limits?: Partial<BundleLimits>;
	scan?: SecretScanner;
	now?: Date;
}

/** Why the checkout's code cannot go on elsewhere as it is. A bundle in the middle of a merge would lose that it is one. */
class NoBundle extends Error {
	readonly findings: SecretFinding[];
	constructor(reason: string, findings: SecretFinding[] = []) {
		super(reason);
		this.findings = findings;
	}
}

/** Where git keeps things for the checkout, as absolute paths; a worktree has its own index and shares the objects. */
function gitPaths(git: Git) {
	const [gitDir, index, objects, format] = linesOf(git.run(['rev-parse', '--path-format=absolute', '--git-dir', '--git-path', 'index', '--git-path', 'objects', '--show-object-format'])) as [string, string, string, string];
	return { gitDir, index, objects, format };
}

type GitPaths = ReturnType<typeof gitPaths>;

/** A branch, its last commit and that one's time. */
interface BranchHead {
	branch: string;
	head: string;
	headAt: string;
}

/** The branch of a checkout that is in a state that can go on elsewhere. */
function branchOf(checkout: string, git: Git, { gitDir }: GitPaths): BranchHead {
	if (!linesOf(git.run(['remote'])).includes('origin')) throw new NoBundle('the repository has no origin');
	const stopped = stoppedIn(gitDir);
	if (stopped) throw new NoBundle(`a ${stopped} is not finished there`);
	if (!git.ok(['symbolic-ref', '--quiet', 'HEAD'])) throw new NoBundle('it is on no branch');
	const branch = git.run(['symbolic-ref', '--short', 'HEAD']).trim();
	if (!git.ok(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])) throw new NoBundle(`the branch ${branch} has no commit yet`);
	const unmerged = [...new Set(git.paths(['ls-files', '--unmerged', '-z']).map((entry) => shownPath(entry.slice(entry.indexOf('\t') + 1))))];
	if (unmerged.length) throw new NoBundle(`git could not merge ${unmerged.join(', ')}`);
	const [head, headAt] = linesOf(git.run(['show', '--no-patch', '--no-show-signature', '--format=%H%n%cI', 'HEAD'])) as [string, string];
	return { branch, head, headAt: new Date(headAt).toISOString() };
}

/** The repository in `dir` that takes every new object and ref, and reads the checkout's objects beside its own. */
function packRepository(dir: string, { objects, format }: GitPaths): Git {
	gitIn(tmpdir()).run(['init', '--quiet', '--bare', '--template=', `--object-format=${format}`, dir]);
	mkdirSync(join(dir, 'objects/info'), { recursive: true });
	writeFileSync(join(dir, 'objects/info/alternates'), `${objects}\n`);
	return gitIn(dir, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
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

/** git-lfs copies the content of each file that git compares into the checkout's .git; its files are left out anyway, so it does not run. */
const NO_LFS = {
	GIT_CONFIG_COUNT: '3',
	GIT_CONFIG_KEY_0: 'filter.lfs.clean',
	GIT_CONFIG_VALUE_0: '',
	GIT_CONFIG_KEY_1: 'filter.lfs.process',
	GIT_CONFIG_VALUE_1: '',
	GIT_CONFIG_KEY_2: 'filter.lfs.required',
	GIT_CONFIG_VALUE_2: 'false',
};

/** The commit of the checkout's edits, staged in a copy of `index` at `aside.index`, with its objects in `aside.objects`; and the files it leaves out. */
function editsOf(checkout: string, index: string, aside: { index: string; objects: string }, at: BranchHead, limit: number): { edits?: string; leftOut: LeftOut[] } {
	// A clone that checked out nothing has no index, and so no edits.
	if (!existsSync(index)) return { leftOut: [] };
	copyIndex(index, aside.index);
	const git = gitIn(checkout, { ...NO_LFS, GIT_INDEX_FILE: aside.index, GIT_OBJECT_DIRECTORY: aside.objects });
	const { tree, leftOut } = editedTree(checkout, git, limit);
	return { edits: commitEdits(git, at, tree), leftOut };
}

/** The branch's commits that origin does not have, and the commits they stand on, which it has. */
function unpushed(git: Git, head: string): { commits: string[]; base: string[] } {
	const listed = linesOf(git.run(['rev-list', '--boundary', head, '--not', '--remotes=origin', '--']));
	const commits = listed.filter((line) => !line.startsWith('-'));
	return { commits, base: commits.length ? listed.filter((line) => line.startsWith('-')).map((line) => line.slice(1)) : [head] };
}

function untrackedFiles(git: Git): Untracked {
	const all = git.paths(['ls-files', '--others', '--exclude-standard', '-z']);
	return { names: all.slice(0, UNTRACKED_MAX).map(shownPath), more: Math.max(0, all.length - UNTRACKED_MAX) };
}

const inMb = (bytes: number) => `${(bytes / MB).toFixed(1)} MB`;

/** Stops when the commits hold a file over the limit: it is looked at before anything reads or packs it. */
function checkFileSizes(pack: Git, tip: string, base: readonly string[], limit: number): void {
	const objects = pack.run(['rev-list', '--objects', tip, '--not', ...base, '--']);
	const sized = linesOf(pack.run(['cat-file', '--batch-check=%(objecttype) %(objectsize) %(rest)'], { input: objects }));
	for (const line of sized) {
		const [, size, path] = /^blob (\d+) (.*)$/.exec(line) ?? [];
		if (Number(size) > limit) throw new NoBundle(`a commit that is not pushed holds ${path} (${inMb(Number(size))}), and a file can have ${inMb(limit)}`);
	}
}

function secretsReason(findings: readonly SecretFinding[]): string {
	const shown = findings.slice(0, 5).map(({ file, line, rule }) => `${file}:${line} (${rule})`);
	return `the secret scan stopped it: ${shown.join(', ')}${findings.length > shown.length ? ` and ${findings.length - shown.length} more` : ''}`;
}

/** What the commits bring that git keeps elsewhere: they have the pointer, and the content may be on no server yet. */
const pointersOf = ({ lfs, submodules }: AddedText): LeftOut[] => [...lfs.map((path) => ({ path, why: 'lfs' as const })), ...submodules.map((path) => ({ path, why: 'submodule' as const }))];

/** Looks at everything a push of the commits would send; gives the files of which that is a pointer only. */
async function checkChange(pack: Git, { tip, base, edits }: { tip: string; base: readonly string[]; edits?: string }, limits: BundleLimits, scan: SecretScanner): Promise<LeftOut[]> {
	try {
		checkFileSizes(pack, tip, base, limits.file);
		const scanned = await scanCommits(pack, { tips: [tip], not: base, edits, max: limits.change }, scan);
		if (scanned.findings.length) throw new NoBundle(secretsReason(scanned.findings), scanned.findings);
		return pointersOf(scanned);
	} catch (error) {
		if (error instanceof TooMuchOutput) throw new NoBundle(`the change has more than ${inMb(limits.change)} of text`);
		throw error;
	}
}

/** Packs the commits and the edits, as far as there are any, into the git bundle `file`. */
function packBundle(pack: Git, file: string, refs: Record<string, string | undefined>, base: readonly string[], limit: number): void {
	const made = Object.entries(refs).flatMap(([ref, commit]) => (commit ? [{ ref, commit }] : []));
	for (const { ref, commit } of made) pack.run(['update-ref', ref, commit]);
	pack.run(['bundle', 'create', '--quiet', file, ...made.map(({ ref }) => ref), ...base.map((commit) => `^${commit}`)]);
	const { size } = statSync(file);
	if (size > limit) throw new NoBundle(`it would have ${inMb(size)}, and a Code bundle can have ${inMb(limit)}`);
}

async function makeIn(work: string, checkout: string, dir: string, { task, limits: given, scan = scanForSecrets, now = new Date() }: MakeOptions): Promise<CodeBundleResult> {
	const limits = { ...BUNDLE_LIMITS, ...given };
	const git = gitIn(checkout);
	const paths = gitPaths(git);
	const at = branchOf(checkout, git, paths);
	const packDir = join(work, 'pack.git');
	const pack = packRepository(packDir, paths);
	const { edits, leftOut } = editsOf(checkout, paths.index, { index: join(work, 'index'), objects: join(packDir, 'objects') }, at, limits.file);
	const { commits, base } = unpushed(git, at.head);
	const untracked = untrackedFiles(git);
	if (!edits && !commits.length) {
		if (leftOut.length) throw new NoBundle(`only files changed that cannot go with it: ${leftOut.map(({ path, why }) => `${path} (${why})`).join(', ')}`);
		return { state: 'nothing', untracked };
	}

	const pointers = await checkChange(pack, { tip: edits ?? at.head, base, edits }, limits, scan);
	const file = join(work, 'code.bundle');
	packBundle(pack, file, { [HEAD_REF]: commits.length ? at.head : undefined, [EDITS_REF]: edits }, base, limits.bundle);
	const bundle: CodeBundle = {
		schema: 1,
		project: projectKey(mainCheckout(checkout)),
		branch: at.branch,
		head: at.head,
		'head-at': at.headAt,
		commits: commits.length,
		base,
		...(edits && { edits }),
		...(task && { task }),
		made: now.toISOString(),
		untracked,
		'left-out': [...new Map([...pointers, ...leftOut].map((left) => [left.path, left])).values()],
	};
	mkdirSync(dir, { recursive: true });
	writeCodeBundle(dir, bundle, (path) => copyFileSync(file, path));
	return { state: 'made', bundle };
}

/**
 * Writes the Code bundle of `checkout` (the root of a checkout or a worktree)
 * into the folder `dir`, in place of the one there. Its secret scan reads every
 * line the bundle would send, also one that a later commit took away again.
 * Where no bundle is made, `dir` stays as it is.
 */
export async function makeCodeBundle(checkout: string, dir: string, options: MakeOptions = {}): Promise<CodeBundleResult> {
	const work = mkdtempSync(join(tmpdir(), 'kalfa-bundle-'));
	try {
		return await makeIn(work, checkout, dir, options);
	} catch (error) {
		if (error instanceof NoBundle) return { state: 'stopped', reason: error.message, findings: error.findings };
		throw error;
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
