// How the sync of this machine stands, as another program reads it (ADR 0004,
// src/cli/json.ts): from this machine's own files alone, so it is quick and right
// without a network too. What a person has to do comes before all else: a machine
// that is offline as well is still blocked.
import { statSync } from 'node:fs';
import type { SyncBlockJson, SyncStateJson } from '../../src/cli/json.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { homeFormat, newerFormat } from '../../src/core/memory/home-format.ts';
import { tryFileLock } from '../../src/core/memory/home-lock.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { oneLine } from '../../src/core/one-line.ts';
import { settingsPath } from '../../src/core/settings.ts';
import type { Git } from './git-run.ts';
import { commitOf, homeGit } from './home-git.ts';
import { oldKalfaOn } from './machines.ts';
import { newerAt } from './merge.ts';
import { REMOTE_REF } from './remote-home.ts';
import { syncTarget } from './settings.ts';
import { NO_HOME, stopWords, waitingCommits } from './sync.ts';
import { lockPath, machineLockPath, readOwnRef, readState, readStop, type Stop } from './sync-folder.ts';
import { type Block, firstBlock, type Passing } from './trouble.ts';

/** A reason can hold what git said, or name every file. */
const REASON_MAX = 500;

const JOIN = 'kalfa sync now shows both texts and what to do; an agent joins them with you';

const ofStop = (stop: Stop): Block => ({ kind: 'merge', reason: stopWords(stop), wayOut: JOIN, files: stop.files.map(({ path }) => path).sort(), since: stop.at });

/** A block that no sync could note, since its place is not known or not there: it began when the settings became what they are. */
function ofSettings(env: NodeJS.ProcessEnv, reason: string): Block {
	const changed = statSync(settingsPath(env), { throwIfNoEntry: false })?.mtime ?? new Date();
	return { kind: 'settings', reason, since: changed.toISOString() };
}

/** Whether the home here, or the one on the remote as it was last seen, is still in a format that is too new for this kalfa: an update ends that without a sync. */
function isTooNew(home: string, git: Git): boolean {
	try {
		return newerFormat(homeFormat(home)) !== undefined || (commitOf(git, REMOTE_REF) !== undefined && newerAt(git, REMOTE_REF) !== undefined);
	} catch (error) {
		if (error instanceof KalfaError) return true;
		throw error;
	}
}

function isAtWork(home: string): boolean {
	return [lockPath(home), machineLockPath(home)].some((path) => {
		const lock = tryFileLock(path);
		lock?.release();
		return !lock;
	});
}

const blockJson = ({ kind, reason, wayOut, files, since }: Block): SyncBlockJson => ({ kind, reason: oneLine(reason, REASON_MAX), 'way-out': wayOut, since, files });

/** What waits for a person here, the thing that holds up the most first. */
function blockOf(home: string, git: Git): Block | undefined {
	const { blocks } = readState(home);
	const stop = readStop(home);
	const found = stop ? ofStop(stop) : firstBlock(blocks);
	if (found?.kind === 'old-kalfa' && !isTooNew(home, git)) return firstBlock({ send: blocks?.send });
	return found ?? readOwnRef(home)?.block;
}

/** How the sync stands. `isBusy`: the caller knows that another process is at one. */
export function syncState(env: NodeJS.ProcessEnv, isBusy = false): SyncStateJson {
	const blockedBySettings = (reason: string): SyncStateJson => ({ syncs: true, state: 'blocked', block: blockJson(ofSettings(env, reason)), busy: false, waiting: 0, 'old-kalfa-on': [] });
	let home: string | undefined;
	try {
		home = syncTarget(env) && twoHomes(env)?.shared;
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return blockedBySettings(error.message);
	}
	if (!home) return { syncs: false };
	const git = homeGit(home);
	if (!commitOf(git, 'HEAD')) return blockedBySettings(NO_HOME);

	const { tried, taken, synced, passing: ofBranch } = readState(home);
	const busy = isBusy || isAtWork(home);
	const waiting = waitingCommits(home);
	const block = blockOf(home, git);
	const passing = ofBranch ?? readOwnRef(home)?.passing;
	// One that was stopped half-way left no reason; one at work has not come to its end yet.
	const isCutOff = !busy && (!synced || (tried !== undefined && tried > synced));
	return {
		syncs: true,
		...(block ? { state: 'blocked', block: blockJson(block) } : standing(passing, waiting > 0 || isCutOff)),
		busy,
		synced,
		tried,
		taken,
		waiting,
		'old-kalfa-on': oldKalfaOn(env, home),
	};
}

const standing = (passing: Passing | undefined, isWaiting: boolean): Pick<SyncStateJson, 'state' | 'reason'> =>
	passing ? { state: passing.kind === 'offline' ? 'offline' : 'waiting', reason: oneLine(passing.reason, REASON_MAX) } : { state: isWaiting ? 'waiting' : 'in-step' };
