// What goes to the other machines with no one waiting for it (ADR 0004): at the
// end of a turn, after a Section or a Task closed, and once more when nothing
// happened here for the idle minutes, for what was changed by hand since and for
// a turn that the Operator interrupted. It runs in a process of its own
// (apart.ts) and says nothing: what went wrong is in the sync's own state, which
// the next session start and kalfa setup doctor read.
import { existsSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import type { HostOf } from '../../src/core/agent-host.ts';
import { tryFileLock } from '../../src/core/memory/home-lock.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { builtAt, startApart, type When } from './apart.ts';
import { sendMachine } from './machine-ref.ts';
import { syncTarget } from './settings.ts';
import { syncHome, type SyncResult } from './sync.ts';
import { waiterPath, workPath } from './sync-folder.ts';

/** The most that one run takes, the wait for another sync included, so a remote that hangs does not hold up the next session start for longer. */
const RUN_MS = 2 * 60_000;
/** How often the waiter looks whether the time is over, since a machine that slept has another clock than its timers. */
const LOOK_MS = 30_000;

export interface Apart {
	/** What a caller does with a sync: the harnesses' rule files have to follow a changed Rule pack. */
	after: (result: SyncResult) => void;
	/** Who knows the sessions of this machine. */
	hostOf?: HostOf;
}

/**
 * Sends what waits here. Each part goes out on its own, so one that is held up
 * holds up no other: a merge that waits for a person stops the branch alone.
 * The second part is what this machine says of itself, with the unfinished code
 * of its checkouts (machine-ref.ts): of those where a turn ended and those that
 * had some before, and of every stored one when the machine is idle (`all`).
 * While the branch is held up, this part also asks what the other machines say,
 * since the branch brings none of it in then.
 */
export async function sendWaiting(env: NodeJS.ProcessEnv, { after, hostOf }: Apart, all = false): Promise<void> {
	let branch: SyncResult | undefined;
	try {
		branch = await syncHome(env, { ifNeeded: true, limitMs: RUN_MS, waitMs: RUN_MS });
		after(branch);
	} finally {
		const isHeld = branch?.outcome === 'stopped' || branch?.outcome === 'refused';
		await sendMachine(env, { hostOf, branchSent: !!branch?.sent, fetch: isHeld, all, limitMs: RUN_MS, waitMs: RUN_MS });
	}
}

/**
 * What is the user's only while the user is logged in: the runtime folder on
 * Linux, which goes with the last logout, and the console on macOS.
 */
function isLoggedIn(env: NodeJS.ProcessEnv): boolean {
	if (process.platform === 'darwin') return statSync('/dev/console').uid === userInfo().uid;
	return env.XDG_RUNTIME_DIR !== undefined && existsSync(env.XDG_RUNTIME_DIR);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const lastWork = (home: string): number => statSync(workPath(home), { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** Waits until nothing happened here for `idleMs`; false when the user logged out first. */
async function untilIdle(env: NodeJS.ProcessEnv, home: string, idleMs: number): Promise<boolean> {
	const loggedIn = isLoggedIn(env);
	for (;;) {
		const left = lastWork(home) + idleMs - Date.now();
		if (left <= 0) return true;
		await pause(Math.min(left, LOOK_MS));
		if (loggedIn && !isLoggedIn(env)) return false;
	}
}

/** The one process of a machine that waits for the idle minutes, then sends once more and ends. Work can keep it waiting for hours, so it leaves the send to a new process when kalfa was built again meanwhile (`built`). */
async function sendWhenIdle(env: NodeJS.ProcessEnv, apart: Apart, built: () => number): Promise<void> {
	const idleMs = syncTarget(env)?.idleMs;
	const home = twoHomes(env)?.shared;
	if (!idleMs || !home) return;
	const startedWith = built();
	const lock = tryFileLock(waiterPath(home));
	if (!lock) return;
	try {
		// What happened during the send has no waiter of its own, since this one had the lock.
		for (let seen = 0; (await untilIdle(env, home, idleMs)) && seen !== lastWork(home); ) {
			if (built() !== startedWith) break;
			seen = lastWork(home);
			await sendWaiting(env, apart, true);
		}
	} finally {
		lock.release();
	}
	if (built() !== startedWith) startApart(env, 'now');
}

export async function runApart(env: NodeJS.ProcessEnv, when: When, apart: Apart, built = builtAt): Promise<void> {
	if (!syncTarget(env)) return;
	if (when === 'now') await sendWaiting(env, apart);
	await sendWhenIdle(env, apart, built);
}
