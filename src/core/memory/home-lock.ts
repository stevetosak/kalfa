// The lock of a Memory home: one process at a time changes its files and its
// git history (ADR 0002, amendment 2026-12-13). Whoever changes a file holds it
// from the read to the commit, so that two changes of one file both stay; a
// read takes no lock.
// The lock is SQLite's exclusive lock on an empty file beside the home. Node
// brings SQLite on every platform, and the kernel holds the lock for the
// process: it ends with the process, also when that one is killed, so no lock
// has to be judged stale.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { KalfaError } from '../errors.ts';

/**
 * How long a change waits for the one before it. A change holds the lock for
 * about 0.05 s and at most 0.1 s, so this is a queue of 50 writers and more;
 * the most seen in one second was 6. It stays under the 10 s a harness gives a hook.
 */
export const LOCK_WAIT_MS = 5_000;

/** Beside the home, not in it: it is there before the home is, and the home's git never sees it. */
export const homeLockPath = (home: string): string => `${home}.lock`;

/** SQLite's result code for a lock another process holds. */
const SQLITE_BUSY = 5;

/** The homes this process holds. A change is synchronous, so whatever runs while a home is in here is a call inside that change. */
const held = new Set<string>();

/**
 * Runs `change` as the only one that writes to `home`; inside another change of
 * the same process it just runs. Refused after LOCK_WAIT_MS, before `change`
 * starts. The second parameter refuses an async `change` at compile time: it
 * would give the lock back at its first `await`.
 */
export function withHomeLock<T>(home: string, change: () => T, ..._sync: T extends PromiseLike<unknown> ? [never] : []): T {
	if (held.has(home)) return change();
	const lock = takeLock(homeLockPath(home));
	held.add(home);
	try {
		return change();
	} finally {
		held.delete(home);
		lock.close();
	}
}

/** Holds the lock file until the returned connection closes; nothing is ever written to it. */
function takeLock(path: string): DatabaseSync {
	// Loaded here: only a write needs it, and Node 22 prints a warning when it loads.
	const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined;
	if (!sqlite) throw new KalfaError(`Memory home: a write needs Node 22.13 or later (this is ${process.version}), so nothing was written`);
	mkdirSync(dirname(path), { recursive: true });
	let lock: DatabaseSync | undefined;
	try {
		lock = new sqlite.DatabaseSync(path);
		lock.exec(`PRAGMA busy_timeout = ${LOCK_WAIT_MS}; BEGIN EXCLUSIVE`);
		return lock;
	} catch (error) {
		lock?.close();
		const busy = (error as { errcode?: number }).errcode === SQLITE_BUSY;
		const why = busy ? `another kalfa process has held the lock for ${LOCK_WAIT_MS / 1000} s` : `the lock cannot be taken: ${(error as Error).message}`;
		throw new KalfaError(`Memory home: ${why} (${path}), so this change was not written; run the command again`);
	}
}
