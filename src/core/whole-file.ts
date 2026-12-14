// A file that is put in place in one step: a reader, and a process that is
// killed, leave the old file or the new one, and never half of it.
import { mkdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Writes `content` to `path`, in a folder that is made when it is not there. `at`: the time the file gets, in seconds; else it is now. */
export function writeWhole(path: string, content: string | Buffer, at?: number): void {
	// Two processes can write one file at the same moment; each puts its own in place.
	const whole = `${path}.${process.pid}.new`;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(whole, content);
	if (at !== undefined) utimesSync(whole, at, at);
	renameSync(whole, path);
}
