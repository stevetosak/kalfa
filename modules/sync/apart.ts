// Starts the sync in a process of its own (background.ts): at the end of a
// turn, after a Section or a Task closed, and after a command that wrote to the
// Shared home. This file and what it imports are in every hook, so the sync
// itself is not.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, statSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { KalfaError } from '../../src/core/errors.ts';
import { hasWritten } from '../../src/core/memory/home.ts';
import { tryFileLock } from '../../src/core/memory/home-lock.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { packageRoot } from '../../src/core/package-root.ts';
import { noteTurn } from './checkout-store.ts';
import { syncTarget } from './settings.ts';
import { waiterPath, workPath } from './sync-folder.ts';

/** `now`: what waits goes out at once, and once more after the idle minutes. `idle`: after these alone. */
export type When = 'now' | 'idle';

/** The word of the command that the process runs, behind `kalfa sync`. */
export const BACKGROUND = 'background';

/** kalfa as this process runs it: the bundle, or the source in a test. */
const program = (): string => join(packageRoot(), import.meta.url.endsWith('.ts') ? 'src/cli/bin.ts' : 'dist/kalfa.mjs');

/** When the program on disk was built, which changes while a process of the build before still runs. */
export const builtAt = (): number => statSync(program(), { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** Notes that something happened here, which the idle minutes count from. */
export function noteWork(home: string, at = new Date()): void {
	const path = workPath(home);
	mkdirSync(dirname(path), { recursive: true });
	closeSync(openSync(path, 'a'));
	utimesSync(path, at, at);
}

/** Whether this process started the sync already, which waits for the idle minutes too. */
let started = false;

/** Whether a process waits for the idle minutes already. */
function isWaitedFor(home: string): boolean {
	const lock = tryFileLock(waiterPath(home));
	lock?.release();
	return !lock;
}

/**
 * Starts the sync apart from this process, its output and its terminal, so it
 * goes on when the harness or its window ends. `checkout`: where the turn was,
 * whose unfinished code goes along. Nothing on a machine that does not sync.
 */
export function startApart(env: NodeJS.ProcessEnv, when: When, checkout?: string): void {
	const target = syncTarget(env);
	const home = target && twoHomes(env)?.shared;
	if (!home) return;
	noteWork(home);
	if (checkout) noteTurn(home, checkout);
	if (when === 'idle' && (!target.idleMs || isWaitedFor(home))) return;
	const args = [program(), 'sync', BACKGROUND, ...(when === 'idle' ? ['--idle'] : [])];
	// In the folder of the sync, which is there as long as the machine syncs; a worktree can go.
	const child = spawn(process.execPath, args, { cwd: dirname(workPath(home)), env, detached: true, stdio: 'ignore' });
	// No process is no fault of the turn: the next session start says what waits.
	child.on('error', () => undefined);
	child.unref();
	started = true;
}

/**
 * After a command that wrote to the Shared home: the write goes out with the
 * end of the turn, and after the idle minutes at the latest, since a turn that
 * the Operator interrupts raises no event.
 */
export function followWrite(env: NodeJS.ProcessEnv): void {
	if (started || !hasWritten()) return;
	try {
		const home = syncTarget(env) && twoHomes(env)?.shared;
		if (home && hasWritten(home)) startApart(env, 'idle');
	} catch (error) {
		// Settings that cannot be read are told at the session start; the write itself is done.
		if (!(error instanceof KalfaError)) throw error;
	}
}
