// A worktree that can be made by a command that is killed. git leaves a
// worktree that is not whole then: locked, half filled, and refused by the next
// try. A note stands while one is made, so the next run takes such a one away;
// one that the Operator made is never touched.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { samePath } from '../../src/core/same-path.ts';
import { taskIdOf } from '../../src/core/task-record.ts';
import { type Worktree, worktreePath } from '../../src/core/worktree.ts';
import { gitIn } from './git-run.ts';
import { makingPath, readJson, writeJson } from './sync-folder.ts';

const makingSchema = z.object({ main: z.string(), path: z.string() });

/** git as `make` has to run it: in plain words, since what it writes into a lock is in the language of the Operator. */
export const PLAIN = { LC_ALL: 'C' };

/** Whether git has the lock on a worktree itself, which it has until the worktree is whole; one of a person says something else. */
function isBeingMade(admin: string): boolean {
	const lock = join(admin, 'locked');
	return existsSync(lock) && readFileSync(lock, 'utf8').trim() === 'initializing';
}

/** git's folders for the worktree at `path` that it has not finished. */
function unfinishedOf(main: string, path: string): string[] {
	const dir = join(gitIn(main).run(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(), 'worktrees');
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.map((name) => join(dir, name))
		.filter((admin) => {
			if (!isBeingMade(admin)) return false;
			const link = join(admin, 'gitdir');
			// The file that names the worktree comes after the lock.
			return existsSync(link) ? samePath(dirname(readFileSync(link, 'utf8').trim()), path) : basename(admin).startsWith(basename(path));
		});
}

/** Takes away the worktree whose making a run before this one did not end. */
export function clearUnfinished(home: string): void {
	const making = readJson(makingPath(home), makingSchema);
	if (!making) return;
	const unfinished = existsSync(making.main) ? unfinishedOf(making.main, making.path) : [];
	if (unfinished.length) for (const dir of [making.path, ...unfinished]) rmSync(dir, { recursive: true, force: true });
	rmSync(makingPath(home), { force: true });
}

/** Runs `make`, which makes the worktree of the branch, or takes the one that is there. It runs git with PLAIN. */
export function makeWorktree(home: string, main: string, branch: string, make: () => Worktree): Worktree {
	const path = worktreePath(main, taskIdOf(branch));
	if (existsSync(path)) return make();
	writeJson(makingPath(home), { main, path });
	try {
		return make();
	} finally {
		// A git that fails takes away itself what it began.
		rmSync(makingPath(home), { force: true });
	}
}
