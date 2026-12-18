// Moves a worktree from one state of its code to another: the files, then the
// branch, then the index. Every file that has to change is looked at first, and
// one that is neither as the old state nor as the new one has it stops the move
// before it begins, so no edit that git does not have is written over. Each step
// can be done twice. A note in the git folder (pickup-note.ts) stands from before
// the first step to after the last one, so the same steps finish a move that was
// killed at any point.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { KalfaError } from '../../src/core/errors.ts';
import { currentBranch } from '../../src/core/git.ts';
import type { Code } from './code-bundle.ts';
import { fileAt, type Git, gitIn, inCheckout, shownPath } from './git-run.ts';
import { type Move, moveIn, noteMove, notePicked } from './pickup-note.ts';

/** The commit that has the files of a state. */
const filesOf = ({ head, edits }: Code): string => edits ?? head;

/** A file as a commit has it. */
interface Side {
	mode: string;
	object: string;
}
/** A path that differs between the two states; a side is absent where the state has no such file. */
interface Change {
	path: string;
	old?: Side;
	to?: Side;
}

const isSubmodule = (side: Side | undefined): boolean => side?.mode === '160000';

function changesOf(git: Git, { old, to }: Move): Change[] {
	const raw = git.paths(['diff-tree', '-r', '--raw', '-z', '--no-abbrev', '--no-renames', filesOf(old), filesOf(to)]);
	const side = (mode: string, object: string): Side | undefined => (Number(mode) ? { mode, object } : undefined);
	return raw.flatMap((entry, at) => {
		const [, oldMode, newMode, oldObject, newObject] = /^:(\d+) (\d+) (\S+) (\S+) /.exec(entry) ?? [];
		return oldMode && at % 2 === 0 ? [{ path: raw[at + 1]!, old: side(oldMode, oldObject!), to: side(newMode!, newObject!) }] : [];
	});
}

/** The paths that a line names. */
const NAMED = 5;
/** The first of some paths, and how many more there are; `unnamed`: ones that are known by their number alone. */
export function named(paths: readonly string[], unnamed = 0): string {
	const more = paths.length - NAMED > 0 ? paths.length - NAMED + unnamed : unnamed;
	return `${paths.slice(0, NAMED).join(', ')}${more ? ` and ${more} more` : ''}`;
}

class WorktreeMove {
	readonly worktree: string;
	readonly move: Move;
	/** Whether the note of this move was there already. */
	readonly isResumed: boolean;
	readonly git: Git;
	readonly gitDir: string;
	private readonly work: string;
	private readonly changes: Change[];

	constructor(worktree: string, move: Move, isResumed: boolean, work: string) {
		this.worktree = worktree;
		this.move = move;
		this.isResumed = isResumed;
		this.work = work;
		this.git = gitIn(worktree);
		this.gitDir = gitDirOf(this.git);
		this.changes = changesOf(this.git, move);
	}

	/** git with an index of the files of one side alone. */
	private indexOf(side: 'old' | 'to'): Git {
		const file = join(this.work, side);
		rmSync(file, { force: true });
		const git = this.git.with({ GIT_INDEX_FILE: file });
		const entries = this.changes.flatMap((change) => (change[side] ? [`${change[side].mode} ${change[side].object}\t${change.path}\0`] : []));
		if (entries.length) git.paths(['update-index', '--add', '-z', '--index-info'], { input: entries.join('') });
		return git;
	}

	/** The files that the worktree does not have as this side has them, by git's own comparison. */
	private unlike(side: 'old' | 'to'): Set<string> {
		const git = this.indexOf(side);
		git.ok(['update-index', '-q', '--refresh']);
		return new Set(git.paths(['diff-files', '--name-only', '-z', '--ignore-submodules=all']));
	}

	/**
	 * How much of `side` the file holds, byte for byte: git writes a new file from
	 * its beginning, so a killed one leaves a part. It also answers for a file that
	 * git takes for changed as soon as it compares it, such as one whose line ends
	 * are not the ones its attributes ask for.
	 */
	private holds(path: string, side: Side | undefined): 'all' | 'beginning' | 'other' {
		const file = fileAt(this.worktree, path);
		if (!side || !file || isSubmodule(side)) return 'other';
		const at = inCheckout(this.worktree, path);
		const isLink = side.mode === '120000';
		if (isLink ? !file.isSymbolicLink() : !file.isFile()) return 'other';
		if (!isLink && (file.mode & 0o100) !== 0 !== (side.mode === '100755')) return 'other';
		const found = isLink ? readlinkSync(at, 'buffer') : readFileSync(at);
		const whole = this.git.bytes(isLink ? ['cat-file', 'blob', side.object] : ['cat-file', '--filters', `--path=${shownPath(path)}`, side.object]);
		if (found.equals(whole)) return 'all';
		return whole.subarray(0, found.length).equals(found) ? 'beginning' : 'other';
	}

	/** Stops when a file that has to change holds something that neither state has. */
	check(): void {
		const unlike = { old: this.unlike('old'), to: this.unlike('to') };
		const isNew = ({ path, to }: Change): boolean => {
			if (!to || !fileAt(this.worktree, path)) return false;
			if (!unlike.to.has(path)) return true;
			const held = this.holds(path, to);
			return held === 'all' || (this.isResumed && held === 'beginning');
		};
		const isOld = ({ path, old, to }: Change): boolean => {
			const file = fileAt(this.worktree, path);
			if (!file || file.isDirectory()) return !to || this.isResumed;
			return !unlike.old.has(path) || this.holds(path, old) === 'all';
		};
		const files = this.changes.filter(({ old, to }) => !isSubmodule(old) && !isSubmodule(to));
		/** Whether the old name, which is gone, answers for a new file here: one whose name differs in case alone. */
		const isRenamed = ({ path, to }: Change): boolean =>
			!to && files.some((other) => other.path !== path && other.path.toLowerCase() === path.toLowerCase() && fileAt(this.worktree, other.path)?.ino === fileAt(this.worktree, path)?.ino && isNew(other));
		const changed = files.filter((change) => change.old && !isOld(change) && !isNew(change) && !isRenamed(change)).map(({ path }) => shownPath(path));
		if (changed.length) {
			throw new KalfaError(
				this.isResumed
					? `${this.worktree} has files that changed since a kalfa sync pickup was stopped half way there: ${named(changed)}; move them away, and the same command finishes it`
					: `${this.worktree} has changes that are in no Code bundle, in files that the Code bundle changes: ${named(changed)}; commit them, or put them away, first`,
			);
		}
		const blocked = this.inTheWay(files.filter((change) => !change.old && !isNew(change)).map(({ path }) => path), new Set(files.filter(isNew).map(({ path }) => path)));
		if (blocked.length) throw new KalfaError(`${this.worktree} has files that git does not know and the Code bundle brings: ${named(blocked)}; move them away first`);
	}

	/** The path itself when something is there, or the file that stands where one of its folders would be. */
	private standingAt(path: string): string | undefined {
		if (fileAt(this.worktree, path)) return path;
		for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) {
			const found = fileAt(this.worktree, dir);
			if (found) return found.isDirectory() ? undefined : dir;
		}
		return undefined;
	}

	/**
	 * The files that git does not know where one of `paths` would be, but for the
	 * ones that are the new files already. git itself would write over an ignored
	 * one, as something that can be made again; a local `.env` cannot.
	 */
	private inTheWay(paths: readonly string[], arrived: ReadonlySet<string>): string[] {
		const blocked = [...new Set(paths.map((path) => this.standingAt(path)).filter((path) => path !== undefined))];
		if (!blocked.length) return [];
		return this.git
			.paths(['--literal-pathspecs', 'ls-files', '--others', '-z', '--', ...blocked.map(shownPath)])
			.filter((path) => !arrived.has(path))
			.map(shownPath);
	}

	/** Takes the files away that the new state does not have, and writes the ones that are not as it has them. */
	private moveFiles(): void {
		for (const { path, old, to } of this.changes) if (old && !to) this.remove(path, old);
		const unlike = this.unlike('to');
		const git = this.indexOf('to');
		const missing = this.changes.filter(({ path, to }) => to && (isSubmodule(to) || unlike.has(path)) && this.holds(path, to) !== 'all').map(({ path }) => path);
		// They say how the others are written, so they have to be there first.
		const isAttributes = (path: string) => basename(path) === '.gitattributes';
		for (const paths of [missing.filter(isAttributes), missing.filter((path) => !isAttributes(path))]) {
			if (paths.length) git.paths(['checkout-index', '--force', '-z', '--stdin'], { input: paths.map((path) => `${path}\0`).join('') });
		}
	}

	private remove(path: string, side: Side): void {
		const file = fileAt(this.worktree, path);
		if (file && !file.isDirectory()) unlinkSync(inCheckout(this.worktree, path));
		// The folder of a submodule stays when it has something in it, as git leaves it too.
		for (let dir = isSubmodule(side) ? path : dirname(path); dir !== '.'; dir = dirname(dir)) {
			try {
				rmdirSync(inCheckout(this.worktree, dir));
			} catch {
				return;
			}
		}
	}

	private moveBranch(): void {
		const { branch, old, to } = this.move;
		if (headOf(this.git) !== to.head) this.git.run(['update-ref', '-m', 'kalfa: the commits of a Code bundle', `refs/heads/${branch}`, to.head, old.head]);
	}

	/**
	 * Leaves the edits in the files and out of the index, so a commit holds only
	 * what someone adds to it. git still knows the new files: without that the next
	 * Code bundle would only name them as untracked. They come from the commit of
	 * the edits and not from a look at the files (`git add -N`), where a file
	 * system that ignores case answers to another name too. A file that is gone
	 * stays in the index, as an edit, but for one whose place a new file has: a
	 * folder in place of a file, or a name that differs in case alone. The index is
	 * made beside the one that is there, so a killed run leaves no lock of git's
	 * behind.
	 */
	private moveIndex(): void {
		const index = this.git.run(['rev-parse', '--path-format=absolute', '--git-path', 'index']).trim();
		if (existsSync(`${index}.lock`)) throw new KalfaError(`another git command is at work in ${this.worktree} (${index}.lock); the same command goes on when it is done`);
		const made = `${index}.kalfa`;
		for (const left of [made, `${made}.lock`]) rmSync(left, { force: true });
		if (existsSync(index)) copyFileSync(index, made);
		const git = this.git.with({ GIT_INDEX_FILE: made });
		const { head, edits } = this.move.to;
		git.run(['read-tree', '--reset', head]);
		if (edits) {
			const replaced = removedFiles(git, head, edits).filter((path) => this.standingAt(path));
			if (replaced.length) git.paths(['update-index', '--force-remove', '-z', '--stdin'], { input: replaced.map((path) => `${path}\0`).join('') });
			const staged = replaced.length ? git.run(['write-tree']).trim() : head;
			git.run(['read-tree', '--reset', edits]);
			git.run(['reset', '--quiet', '--intent-to-add', staged, '--', '.']);
		}
		git.ok(['update-index', '-q', '--refresh']);
		renameSync(made, index);
	}

	run(): void {
		const { branch, to } = this.move;
		noteMove(this.gitDir, this.move);
		this.moveFiles();
		this.moveBranch();
		this.moveIndex();
		notePicked(this.gitDir, branch, to);
	}
}

const removedFiles = (git: Git, from: string, to: string): string[] => git.paths(['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--diff-filter=D', from, to]);

/** The git folder of a checkout; a worktree has its own. */
export const gitDirOf = (git: Git): string => git.run(['rev-parse', '--absolute-git-dir']).trim();
export const headOf = (git: Git): string => git.run(['rev-parse', 'HEAD']).trim();

function runMove(worktree: string, move: Move, isResumed: boolean, beforeFirst: () => void = () => {}): void {
	const work = mkdtempSync(join(tmpdir(), 'kalfa-move-'));
	try {
		const run = new WorktreeMove(worktree, move, isResumed, work);
		run.check();
		beforeFirst();
		run.run();
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

/** Puts the state `move.to` on the worktree in place of `move.old`, which it has now. `beforeFirst` runs when nothing stands in the way any more and nothing has changed yet. */
export const moveWorktree = (worktree: string, move: Move, beforeFirst?: () => void): void => runMove(worktree, move, false, beforeFirst);

/** Finishes a move that was stopped half way in this worktree; gives it back, or none when there was none. */
export function finishMove(worktree: string): Move | undefined {
	const git = gitIn(worktree);
	const move = moveIn(gitDirOf(git), { branch: currentBranch(worktree), head: headOf(git) });
	if (move) runMove(worktree, move, true);
	return move;
}
