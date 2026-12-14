// How the sync of this machine stands, from its own files alone, and the sync
// of a session start, which the Core asks for before it reads the Shared home
// (src/core/home-sync.ts).
import { existsSync } from 'node:fs';
import { KalfaError } from '../../src/core/errors.ts';
import type { HomeSync, SyncView } from '../../src/core/home-sync.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { oneLine } from '../../src/core/one-line.ts';
import { ago } from '../../src/core/recap.ts';
import { machinesLines, machinesOf, openPromptNote } from './machines.ts';
import { closedElsewhere } from './news.ts';
import { syncTarget } from './settings.ts';
import { syncHome, waitingCommits } from './sync.ts';
import { readState, readStop, type Stop } from './sync-folder.ts';

/**
 * The limits of a session start. A fetch over ssh takes about 2 s, so 4 s let a
 * slow network through and leave more than half of the 10 s of a hook. Sessions
 * that start soon after one another share one try, also one that failed.
 */
export const ARRIVE_MS = 4_000;
export const ARRIVE_GAP_MS = 2 * 60_000;

/** A reason can name every file that cannot be read. */
const REASON_MAX = 300;
/** The files of a stop that the line names; kalfa sync shows them all. */
const FILES_SHOWN = 5;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A reason as the end of a sentence. */
const reason = (text: string): string => oneLine(text, REASON_MAX).replace(/\.$/, '');

function stopLine({ at, files }: Stop, now: Date): string {
	const named = files.slice(0, FILES_SHOWN).map(({ path, why }) => `${path} (${why})`);
	const more = files.length > named.length ? ` and ${files.length - named.length} more` : '';
	return `Shared home: a merge waits for a person since ${ago(new Date(at), now)}: ${named.join(', ')}${more}. Until it is repaired this machine neither sends nor receives; every session goes on reading and writing. Tell the Operator, and repair it together: kalfa sync shows both texts and what to do.`;
}

/** How the sync of this machine stands and what the others last said, without a sync. `busy`: another process is at one that this session did not wait for. */
export function syncView(env: NodeJS.ProcessEnv, { now = new Date(), busy = false } = {}): SyncView {
	const view = ownView(env, now, busy);
	const machines = othersOf(env, now);
	return { ...view, ...(machines.length && { machines }) };
}

function othersOf(env: NodeJS.ProcessEnv, now: Date): string[] {
	try {
		const machines = machinesOf(env);
		return machines ? machinesLines(machines, now) : [];
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return [`What the other machines say of themselves cannot be read: ${reason(error.message)}`];
	}
}

/** The state of this machine's own sync. */
function ownView(env: NodeJS.ProcessEnv, now: Date, busy: boolean): SyncView {
	let home: string;
	try {
		syncTarget(env);
		home = twoHomes(env)!.shared;
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { line: `Shared home: this machine does not sync before its settings are right: ${error.message}` };
	}
	const { synced, fault, unsent } = readState(home);
	const stop = readStop(home);
	if (stop) return { line: stopLine(stop, now) };
	const last = synced ? `last synced ${ago(new Date(synced), now)}` : 'never synced yet';
	const waiting = waitingCommits(home);
	const held = waiting > 0 && unsent !== undefined;
	const waits = waiting ? `${plural(waiting, 'commit')} ${waiting === 1 ? 'waits' : 'wait'} here${held ? `, because the last push did not go through: ${reason(unsent)}` : ''}` : 'nothing waits here';
	if (busy) return { line: `Shared home: ${last}; ${waits}. Another sync is still at work, so what another machine sent since can be missing here.` };
	if (fault) return { line: `Shared home: ${last}; ${waits}. What another machine sent since is not here, because the last try did not come to its end: ${reason(fault)}. kalfa sync tries again at once.` };
	return { line: `Shared home: ${last}; ${waits}.`, short: held ? undefined : `Shared home ${last}${waiting ? `, ${waits}` : ''}` };
}

function newsOf(env: NodeJS.ProcessEnv, home: string, project: string): string[] {
	try {
		return closedElsewhere(env, home, project);
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return [`The Tasks that closed on another machine since the last session here cannot be read: ${reason(error.message)}`];
	}
}

export const homeSync = (env: NodeJS.ProcessEnv): HomeSync => ({
	async arrive({ project, withOperator }) {
		const home = twoHomes(env)?.shared;
		// From the first session on, a prompt that the Operator types here moves the mark.
		if (home && existsSync(home)) openPromptNote(home);
		let busy = false;
		try {
			busy = (await syncHome(env, { limitMs: ARRIVE_MS, waitMs: ARRIVE_MS, gapMs: ARRIVE_GAP_MS, send: false })).outcome === 'busy';
		} catch {
			// A fault of kalfa itself is in the state of the sync too, and it must not take the report of the session with it.
		}
		const closed = home && project && withOperator ? newsOf(env, home, project) : [];
		return { ...syncView(env, { busy }), ...(closed.length && { closed }) };
	},
	view: () => syncView(env),
});
