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
export function withHomeLock<T>(home: string, change: () => T, ...sync: T extends PromiseLike<unknown> ? [never] : []): T {
	return changeWithin<T>(home, LOCK_WAIT_MS, change, ...sync);
}

/** The same, refused after `waitMs`: for a change that has less time than a write, such as the sync of a session start. */
export function changeWithin<T>(home: string, waitMs: number, change: () => T, ..._sync: T extends PromiseLike<unknown> ? [never] : []): T {
	if (held.has(home)) return change();
	const lock = takeLock(homeLockPath(home), waitMs);
	held.add(home);
	try {
		return change();
	} finally {
		held.delete(home);
		lock.close();
	}
}

/** Opens the lock file at `path`; nothing is ever written to it. */
function openLock(path: string): DatabaseSync {
	// Loaded here: only a write needs it, and Node 22 prints a warning when it loads.
	const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined;
	if (!sqlite) throw new Error(`a lock needs Node 22.13 or later (this is ${process.version})`);
	mkdirSync(dirname(path), { recursive: true });
	return new sqlite.DatabaseSync(path);
}

/**
 * Takes a lock of this kind on a file of the caller's own, without a wait;
 * `undefined` while another process holds it. For work that takes longer than a
 * write waits, which leaves the work to the one that has it.
 */
export function tryFileLock(path: string): { release(): void } | undefined {
	const lock = openLock(path);
	try {
		if (tryLock(lock)) return { release: () => lock.close() };
	} catch (error) {
		lock.close();
		throw error;
	}
	lock.close();
	return undefined;
}

/** Holds the lock of a home until the returned connection closes. */
function takeLock(path: string, waitMs: number): DatabaseSync {
	const end = Date.now() + waitMs;
	let lock: DatabaseSync | undefined;
	try {
		lock = openLock(path);
		while (!tryLock(lock)) {
			if (Date.now() >= end) throw new Error(`another kalfa process has held it for ${waitMs / 1000} s`);
			sleepSync(1 + Math.random() * POLL_MS);
		}
		return lock;
	} catch (error) {
		lock?.close();
		throw new KalfaError(`Memory home: this change was not written, because the lock ${path} cannot be taken: ${(error as Error).message}`);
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
