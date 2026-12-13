// Whether two paths name one file. One file has more than one spelling: macOS
// has its temp folder behind a symbolic link (/var is /private/var), and its
// file system ignores case, so `cd ~/work/repo` enters ~/Work/Repo. git and
// `process.cwd()` answer with the spelling on disk, while a shell, a settings
// file and a session host keep the one that was typed. Compare a path that came
// from outside (a session host, a link, a file) with these, never as text.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/** The file system's own spelling of `path`; a path that is not there stays as it is, made absolute. */
export function realPath(path: string): string {
	try {
		// Not the plain realpathSync: it resolves links, but keeps the case as typed.
		return realpathSync.native(path);
	} catch {
		return resolve(path);
	}
}

export const samePath = (a: string, b: string): boolean => a === b || realPath(a) === realPath(b);
