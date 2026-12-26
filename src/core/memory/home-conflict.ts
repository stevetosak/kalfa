// What a person has to end in a Memory home before kalfa writes to it: a merge
// or a rebase that stopped, and two texts that were not joined. A write
// commits every hand edit first, so without this check it would put conflict
// markers into the history as if someone had meant them (ADR 0004).
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A file of the home that differs from its last commit: git's two letters for it, and its path in the home. */
export interface ChangedFile {
	code: string;
	path: string;
}

/** What git keeps in `.git` while a command waits for a person. A rebase comes first: it can leave the marks of the others too. */
const STOPPED = [
	['rebase-merge', 'rebase'],
	['rebase-apply', 'rebase'],
	['MERGE_HEAD', 'merge'],
	['CHERRY_PICK_HEAD', 'cherry-pick'],
	['REVERT_HEAD', 'revert'],
] as const;

/** What waits for a person in the git folder `gitDir` (that of a worktree is its own): `merge`, `rebase`, `cherry-pick` or `revert`. */
export const stoppedIn = (gitDir: string): string | undefined => STOPPED.find(([file]) => existsSync(join(gitDir, file)))?.[1];

/** The worktree in which a merge of the sync waits for a person, beside the home (modules/sync/sync-folder.ts). */
export const waitingMergeDir = (home: string): string => join(`${home}.sync`, 'merge');

/** git's letters for a file it could not merge. */
const UNMERGED = /^(?:DD|AA|.U|U.)$/;
/**
 * A line git puts around two texts; its middle line alone is a Markdown
 * heading's underline. Only a line feed starts a line here, as for git: a JSON
 * string holds none, so nothing that a note of booster says is taken for a
 * marker.
 */
const MARKER = /(?:^|\n)(?:<{7}|>{7})(?=\s|$)/g;

/** How many such lines a text has. */
export const markersIn = (text: string): number => text.match(MARKER)?.length ?? 0;

/** booster removes a note without the home's lock, so a file can go between the two reads. */
function hasMarker(path: string): boolean {
	if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return false;
	try {
		return markersIn(readFileSync(path, 'utf8')) > 0;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
		throw error;
	}
}
const names = (files: readonly ChangedFile[]) => files.map((f) => f.path).join(', ');

/** What a person has to end in a home, in words and with the files, by their paths there. */
export interface HomeConflict {
	text: string;
	files: string[];
}

/**
 * Why nothing may be written to the home now, with the way out; none when it is
 * free. Only the changed files are searched for markers: one that is committed
 * holds them because someone meant them, such as a record on git.
 */
export function conflictIn(home: string, changed: readonly ChangedFile[]): HomeConflict | undefined {
	const say = (text: string, files: readonly ChangedFile[]): HomeConflict => ({ text: `${home} ${text}`, files: files.map(({ path }) => path) });
	const unmerged = changed.filter((f) => UNMERGED.test(f.code));
	const stopped = stoppedIn(join(home, '.git'));
	if (stopped) return say(`has an unfinished ${stopped}${unmerged.length ? ` (in conflict: ${names(unmerged)})` : ''}; end it there with git ${stopped} --continue or git ${stopped} --abort`, unmerged);
	if (unmerged.length) return say(`has files that git could not merge: ${names(unmerged)}; join the texts and git add each file there`, unmerged);
	const marked = changed.filter(({ path }) => hasMarker(join(home, path)));
	if (marked.length) return say(`has conflict markers in ${names(marked)}; join the texts there, or git commit the file by hand when the lines are meant`, marked);
	return undefined;
}
