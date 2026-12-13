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
import { sleepSync } from '../sleep.ts';

/**
 * How long a change waits for the ones before it. One holds the lock for 30 to
 * 60 ms, and the last of 80 that start at the same moment waits 3 s (measured
 * 2026-12-13 on a home of 2,000 files). It stays under the 10 s of a hook.
 */
export const LOCK_WAIT_MS = 5_000;

/**
 * A waiter tries again after a random time up to this one. SQLite's own wait
 * (busy_timeout) sleeps for 0.1 s at a time, which leaves the lock free while
 * a queue waits for it.
 */
const POLL_MS = 20;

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
	if (!sqlite) throw new KalfaError(`Memory home: a write needs Node 22.13 or later (this is ${process.version}), so this change was not written`);
	const end = Date.now() + LOCK_WAIT_MS;
	let lock: DatabaseSync | undefined;
	try {
		mkdirSync(dirname(path), { recursive: true });
		lock = new sqlite.DatabaseSync(path);
		while (!tryLock(lock)) {
			if (Date.now() >= end) throw new Error(`another kalfa process has held it for ${LOCK_WAIT_MS / 1000} s`);
			sleepSync(1 + Math.random() * POLL_MS);
		}
		return lock;
	} catch (error) {
		lock?.close();
		throw new KalfaError(`Memory home: this change was not written, because the lock ${path} cannot be taken: ${(error as Error).message}; run the command again`);
	}
}

/** Whether the lock was free and is now held. */
function tryLock(lock: DatabaseSync): boolean {
	try {
		lock.exec('BEGIN EXCLUSIVE');
		return true;
	} catch (error) {
		if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return false;
		throw error;
	}
}
