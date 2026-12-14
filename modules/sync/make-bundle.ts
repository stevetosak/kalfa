// Makes the Code bundle of one checkout. The checkout stays as it is, byte for
// byte: the edits are staged in a copy of its index, the new objects go into a
// repository of their own in a temporary folder, which reads the checkout's
// objects, and the refs that a git bundle needs are made there. So a run that
// fails half way leaves nothing behind in the checkout, and two at once, also
// in two worktrees of one repository, do not meet. Only the time of an object
// that git would write again is renewed, as git does to keep it from its gc.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { KalfaError } from '../../src/core/errors.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import { type CodeBundle, EDITS_REF, type From, hasCode, HEAD_REF, isSameCode, type LeftOut, readCodeBundle, type Untracked, writeCodeBundle, writeManifest } from './code-bundle.ts';
import { branchOf, editsOf, FILE_MAX, gitPaths, type GitPaths, isOnOrigin, NoBundle, unpushed, untrackedFiles } from './code-state.ts';
import { type Git, gitIn, linesOf, TooMuchOutput } from './git-run.ts';
import { type AddedText, scanCommits } from './scan-commits.ts';
import { scanForSecrets, type SecretFinding, type SecretScanner } from './secret-scan.ts';

/** How much a Code bundle takes, in bytes. It is sent at the end of turns, and an ordinary change is some kilobytes. */
export interface BundleLimits {
	/** One file (FILE_MAX). */
	file: number;
	/** The text of the change that the secret scan reads. */
	change: number;
	/** The git bundle. */
	bundle: number;
}

const MB = 1024 * 1024;
export const BUNDLE_LIMITS: BundleLimits = { file: FILE_MAX, change: 64 * MB, bundle: 25 * MB };

export type CodeBundleResult =
	/** The folder holds the bundle; without `isNew` the code in it is the same as before. */
	| { state: 'made'; bundle: CodeBundle; isNew: boolean }
	/** Nothing is unfinished but for untracked files. */
	| { state: 'nothing'; untracked: Untracked }
	/** There is unfinished code and no bundle of it: the reason as a line for the Operator, and the secrets that were found. */
	| { state: 'stopped'; reason: string; findings: SecretFinding[] };

export interface MakeOptions {
	/** The Task the checkout works on, for the manifest. */
	task?: string;
	/** The code of another machine that the checkout went on from. */
	from?: From;
	/** Where nothing is unfinished any more, make a manifest without code: another machine can still move on to what origin has. */
	evenPushed?: boolean;
	limits?: Partial<BundleLimits>;
	scan?: SecretScanner;
	now?: Date;
}

/** The repository in `dir` that takes every new object and ref, and reads the checkout's objects beside its own. */
function packRepository(dir: string, { objects, format }: GitPaths): Git {
	gitIn(tmpdir()).run(['init', '--quiet', '--bare', '--template=', `--object-format=${format}`, dir]);
	mkdirSync(join(dir, 'objects/info'), { recursive: true });
	writeFileSync(join(dir, 'objects/info/alternates'), `${objects}\n`);
	return gitIn(dir, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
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

/** The bundle in `dir`; one that cannot be read is made again. */
function bundleBefore(dir: string): CodeBundle | undefined {
	try {
		return readCodeBundle(dir);
	} catch (error) {
		if (error instanceof KalfaError) return undefined;
		throw error;
	}
}

/** What the manifest says beside the code, without the entries that are not there. */
const beside = ({ task, from }: MakeOptions): Pick<CodeBundle, 'task' | 'from'> => ({ ...(task && { task }), ...(from && { from }) });

async function makeIn(work: string, checkout: string, dir: string, options: MakeOptions): Promise<CodeBundleResult> {
	const { scan = scanForSecrets, now = new Date() } = options;
	const limits = { ...BUNDLE_LIMITS, ...options.limits };
	const git = gitIn(checkout);
	const paths = gitPaths(git);
	const at = branchOf(git, paths);
	const untracked = untrackedFiles(git);
	if (!at) return { state: 'nothing', untracked };
	const packDir = join(work, 'pack.git');
	const pack = packRepository(packDir, paths);
	const { edits, leftOut } = editsOf(checkout, paths.index, { index: join(work, 'index'), objects: join(packDir, 'objects') }, at, limits.file);
	const { commits, base } = unpushed(git, at.head);
	const isPushed = !edits && !commits.length;
	if (isPushed && leftOut.length) throw new NoBundle(`only files changed that cannot go with it: ${leftOut.map(({ path, why }) => `${path} (${why})`).join(', ')}`);
	if (isPushed && !options.evenPushed) return { state: 'nothing', untracked };

	const project = projectKey(mainCheckout(checkout));
	const last = bundleBefore(dir);
	const isSame = last?.project === project && last.branch === at.branch && isSameCode(last, { head: at.head, edits }) && hasCode(last) === !isPushed && isOnOrigin(git, last.base);
	/** Says anew what stands beside the code, and leaves the code. */
	const keep = (before: CodeBundle, found: LeftOut[]): CodeBundleResult => {
		const { task: _, from: __, ...code } = before;
		const bundle = { ...code, ...beside(options), untracked, 'left-out': found };
		if (!isDeepStrictEqual(bundle, before)) writeManifest(dir, bundle);
		return { state: 'made', bundle, isNew: false };
	};
	// The scan and the pack are the long part, and a turn often ends with the code as it was.
	if (isSame && !leftOut.length && !last['left-out'].length) return keep(last, []);

	const pointers = isPushed ? [] : await checkChange(pack, { tip: edits ?? at.head, base, edits }, limits, scan);
	const found = [...new Map([...pointers, ...leftOut].map((left) => [left.path, left])).values()];
	if (isSame) return keep(last, found);
	const file = join(work, 'code.bundle');
	if (!isPushed) packBundle(pack, file, { [HEAD_REF]: commits.length ? at.head : undefined, [EDITS_REF]: edits }, base, limits.bundle);
	const bundle: CodeBundle = {
		schema: 1,
		project,
		branch: at.branch,
		head: at.head,
		'head-at': at.headAt,
		commits: commits.length,
		base,
		...(edits && { edits }),
		...beside(options),
		made: now.toISOString(),
		untracked,
		'left-out': found,
	};
	writeCodeBundle(dir, bundle, (path) => copyFileSync(file, path));
	return { state: 'made', bundle, isNew: true };
}

/**
 * Writes the Code bundle of `checkout` (the root of a checkout or a worktree)
 * into the folder `dir`, in place of the one there. Its secret scan reads every
 * line the bundle would send, also one that a later commit took away again.
 * The code of the bundle before stays where nothing of it changed; where no
 * bundle is made, `dir` stays as it is.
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
