// A file that is put in place in one step: a reader, and a process that is
// killed, leave the old file or the new one, and never half of it.
import { mkdirSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const HALF_A_MICROSECOND = 0.5e-6;

/** When a file was last written, in seconds as utimesSync takes them: a Date would cut off what is below a millisecond. */
export const timeOf = (path: string): number => statSync(path).mtimeMs / 1000;

/**
 * Gives a file the time `at`, in seconds. On macOS some versions of Node (24.15)
 * cut a time to the microsecond below it, and a number can lie just under the one
 * it stands for: then each copy of a time would lose a microsecond.
 */
export function setTime(path: string, at: number): void {
	utimesSync(path, at, at);
	if (at - timeOf(path) > HALF_A_MICROSECOND) utimesSync(path, at + HALF_A_MICROSECOND, at + HALF_A_MICROSECOND);
}

function putInPlace(whole: string, path: string, content: string | Buffer, at?: number): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(whole, content);
	if (at !== undefined) setTime(whole, at);
	renameSync(whole, path);
}

/** Writes `content` to `path`, in a folder that is made when it is not there. Several processes can do so at the same moment: each puts a file of its own in place. */
export const writeWhole = (path: string, content: string | Buffer): void => putInPlace(`${path}.${process.pid}.new`, path, content);

/**
 * The same for a caller that holds a lock, so no one else writes the file now:
 * what a killed process left beside it is taken by the next write. `at`: the
 * time the file gets, in seconds; else it is now.
 */
export const writeWholeLocked = (path: string, content: string | Buffer, at?: number): void => putInPlace(`${path}.new`, path, content, at);
