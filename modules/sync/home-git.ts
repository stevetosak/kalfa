// The sync's git in a Memory home: the one of git-run.ts with nothing of the
// Operator's or the system's settings, so a merge comes out alike on every
// machine, and what the sync asks of it: what differs between two commits, and
// the files behind that.
import { changeWithin } from '../../src/core/memory/home-lock.ts';
import { commitHandEdits, replaceFile } from '../../src/core/memory/home.ts';
import { chmodSync, existsSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Git, gitIn } from './git-run.ts';

const CONFIG = {
	'core.attributesFile': '/dev/null',
	'core.excludesFile': '/dev/null',
	'core.autocrlf': 'false',
	// What comes from the remote is checked as it comes in.
	'transfer.fsckObjects': 'true',
};

/** The environment of a git that reads no settings but the home's own. */
export const ALONE: Record<string, string> = {
	GIT_CONFIG_GLOBAL: '/dev/null',
	GIT_CONFIG_SYSTEM: '/dev/null',
	GIT_CONFIG_NOSYSTEM: '1',
	GIT_ATTR_NOSYSTEM: '1',
	GIT_CONFIG_COUNT: String(Object.keys(CONFIG).length),
	...Object.fromEntries(Object.entries(CONFIG).flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
};

export const homeGit = (dir: string): Git => gitIn(dir, ALONE);

/** The commit that `name` stands for; none when there is none. */
export function commitOf(git: Git, name: string): string | undefined {
	if (!git.ok(['rev-parse', '--verify', '--quiet', `${name}^{commit}`])) return undefined;
	return git.run(['rev-parse', '--verify', `${name}^{commit}`]).trim();
}

/** Whether all that led to `commit` is in `tip` too. */
export const contains = (git: Git, tip: string, commit: string): boolean => git.ok(['merge-base', '--is-ancestor', commit, tip]);

/** How many commits `tip` has that `other` has not; all of them without `other`. */
export const commitsBeyond = (git: Git, tip: string, other: string | undefined): number => Number(git.run(['rev-list', '--count', tip, ...(other ? ['--not', other] : [])]).trim());

/** A file that is not the same in two commits, as the later one has it. */
export interface Change {
	path: string;
	/** git's mode of it, and its blob; a file that was removed has neither. */
	mode?: string;
	blob?: string;
	/** Its blob in the earlier one; none for a new file. */
	was?: string;
}

/** The change of every file between two commits or trees; from nothing without `from`. */
export function changesBetween(git: Git, from: string | undefined, to: string): Change[] {
	const start = from ?? git.run(['hash-object', '-t', 'tree', '/dev/null']).trim();
	const parts = git.run(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', start, to]).split('\0');
	const changes: Change[] = [];
	for (let i = 0; i + 1 < parts.length; i += 2) {
		const [, mode, was, blob, kind] = parts[i]!.slice(1).split(' ');
		changes.push({ path: parts[i + 1]!, ...(kind !== 'D' && { mode, blob }), ...(kind !== 'A' && { was }) });
	}
	return changes;
}

/** The content of blobs, by their names. */
export function readBlobs(git: Git, names: Iterable<string>): Map<string, Buffer> {
	const wanted = [...new Set(names)];
	const content = new Map<string, Buffer>();
	if (!wanted.length) return content;
	const out = git.bytes(['cat-file', '--batch'], { input: wanted.map((name) => `${name}\n`).join('') });
	let at = 0;
	for (const name of wanted) {
		const start = out.indexOf('\n', at) + 1;
		const size = Number(out.toString('latin1', at, start).trim().split(' ')[2]);
		content.set(name, out.subarray(start, start + size));
		at = start + size + 1;
	}
	return content;
}

/**
 * Moves the live files of `home` from the commit `from` to `to`, which has all
 * that led to `from`. Under the home's lock, for at most `waitMs` of waiting for
 * it. False when the home is not at `from` any more: a write, or an edit by hand
 * that is committed here, came first. booster writes its notes without the lock,
 * so each file is looked at once more right before it is replaced, and one that
 * is not what `from` has ends the move. Each file is replaced whole, as a write
 * does it, since a read beside this takes no lock; git would write them in place.
 * A move that ends half-way, also with a kill, leaves files that the next write
 * commits as they are, and that are the same on the other side.
 */
export function moveLiveFiles(home: string, git: Git, from: string, to: string, waitMs: number): boolean {
	const changes = changesBetween(git, from, to);
	const content = readBlobs(git, changes.flatMap(({ blob, was }) => [blob, was].filter((name) => name !== undefined)));
	const isAsBefore = ({ path, was }: Change): boolean => {
		const live = liveText(join(home, path));
		return was === undefined ? live === undefined : live !== undefined && live.equals(content.get(was)!);
	};
	return changeWithin(home, waitMs, () => {
		commitHandEdits(home);
		if (commitOf(git, 'HEAD') !== from) return false;
		if (!changes.every(isAsBefore)) return false;
		// Removed files first: a folder can take the place of one.
		for (const change of [...changes.filter(({ blob }) => !blob), ...changes.filter(({ blob }) => blob)]) {
			const { path, mode, blob } = change;
			if (!isAsBefore(change)) return false;
			if (!blob) {
				removeFile(home, join(home, path));
				continue;
			}
			replaceFile(home, join(home, path), (whole) => {
				writeFileSync(whole, content.get(blob)!);
				chmodSync(whole, mode === '100755' ? 0o755 : 0o644);
			});
		}
		git.run(['reset', '--quiet', '--mixed', to]);
		return true;
	});
}

/** What is in the file at `path`; none when there is no file, or a folder in its place. */
function liveText(path: string): Buffer | undefined {
	try {
		return readFileSync(path);
	} catch (error) {
		if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes((error as NodeJS.ErrnoException).code!)) return undefined;
		throw error;
	}
}

/** Removes a file and the folders that are empty without it, as git does: an empty one would still count as a layer. */
function removeFile(home: string, path: string): void {
	rmSync(path, { force: true });
	for (let dir = dirname(path); dir !== home && existsSync(dir) && !readdirSync(dir).length; dir = dirname(dir)) rmdirSync(dir);
}
