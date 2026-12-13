// The files of a folder that moves as a whole, and the empty folders it leaves.
import { existsSync, readdirSync, rmdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

/** Every file below `dir`, by its path from there. */
export function filesBelow(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(dir, join(entry.parentPath, entry.name)))
		.sort();
}

/** Removes `dir` and the folders above it, up to `top`, that hold nothing any more. */
export function dropEmptyFolders(top: string, dir: string): void {
	for (let at = dir; at !== top && existsSync(at) && !readdirSync(at).length; at = dirname(at)) rmdirSync(at);
}
