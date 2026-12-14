// A file that is put in place in one step: a reader, and a process that is
// killed, leave the old file or the new one, and never half of it.
import { mkdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function putInPlace(whole: string, path: string, content: string | Buffer, at?: number): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(whole, content);
	if (at !== undefined) utimesSync(whole, at, at);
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
