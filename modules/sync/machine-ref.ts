// This machine's ref on the remote (machines.ts): what it says of itself to the
// others. Each send replaces the one commit there, which has no parent, so the
// remote keeps no history of it. It goes out beside the branch and not with it:
// a merge that waits for a person holds the branch alone.
import { isDeepStrictEqual } from 'node:util';
import type { HostOf } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { machineName } from '../../src/core/machine-name.ts';
import { tryFileLock } from '../../src/core/memory/home-lock.ts';
import { formatText } from '../../src/core/memory/home-format.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import type { Git } from './git-run.ts';
import { commitOf, homeGit } from './home-git.ts';
import { sessionsInWork } from './in-work.ts';
import { FORMAT_FILE, KNOWN_MACHINES, lastPrompt, machineText, type MachineState, openPromptNote, readMachine, STATE_FILE, twinHelp, twinLine } from './machines.ts';
import { type AskWithoutLogin, provePrivate } from './private-remote.ts';
import { Late, RemoteHome } from './remote-home.ts';
import { syncTarget } from './settings.ts';
import { knownHostsPath, machineLockPath, noteOwnRef, ownRef, readState } from './sync-folder.ts';

/** The commit that this machine sent last, so it knows what the remote has from it. A ref of its own, since a fetch at the same moment writes to the ones of the machines. */
const SENT_REF = 'refs/kalfa/sent';

export interface MachineSend {
	/** Who knows the sessions of this machine (in-work.ts). */
	hostOf?: HostOf;
	/** The branch went out, so the last sync is another one. */
	branchSent?: boolean;
	/** Read what the other machines say too: nothing else does while the branch is held up. */
	fetch?: boolean;
	/** How long it may take as a whole, and how long it waits for another send. */
	limitMs?: number;
	waitMs?: number;
	ask?: AskWithoutLogin;
}

export interface MachineSent {
	/** `off`: this machine does not sync. `same`: the remote has it. `busy`: another process is at it. `held`: it did not go out. */
	outcome: 'off' | 'same' | 'busy' | 'sent' | 'held';
	reason?: string;
}

/** How often a send starts again because the remote had another commit than the one known here. */
const ROUNDS = 3;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function machineLock(home: string, waitMs: number) {
	for (const end = Date.now() + waitMs; ; await pause(100)) {
		const lock = tryFileLock(machineLockPath(home));
		if (lock || Date.now() >= end) return lock;
	}
}

/** Whether the two say the same of the mark and of the work; the time of the last sync alone is no news. */
const isSame = (a: MachineState, b: MachineState): boolean => a.prompt === b.prompt && isDeepStrictEqual(a.sessions, b.sessions);

/** A commit without a parent that holds the state, in the number of this kalfa's home format. */
function commitState(git: Git, state: MachineState): string {
	const blob = (text: string) => git.run(['hash-object', '-w', '--stdin'], { input: text }).trim();
	const files = { [FORMAT_FILE]: formatText, [STATE_FILE]: machineText(state) };
	const tree = git.run(['mktree'], { input: Object.entries(files).map(([path, text]) => `100644 blob ${blob(text)}\t${path}\n`).join('') }).trim();
	return git.run(['commit-tree', '-m', state.machine, tree]).trim();
}

/** Sends what this machine says of itself when the remote has something else. It throws only on a fault of kalfa's own. */
export async function sendMachine(env: NodeJS.ProcessEnv, options: MachineSend): Promise<MachineSent> {
	const home = syncTarget(env) && twoHomes(env)?.shared;
	if (!home || !commitOf(homeGit(home), 'HEAD')) return { outcome: 'off' };
	const deadline = options.limitMs === undefined ? Infinity : Date.now() + options.limitMs;
	openPromptNote(home);
	const lock = await machineLock(home, options.waitMs ?? 0);
	if (!lock) return { outcome: 'busy' };
	try {
		const sent = await sendUnderLock(env, home, deadline, options);
		noteOwnRef(home, sent.reason);
		return sent;
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		const reason = error instanceof Late ? 'the remote did not answer in time' : error.message;
		noteOwnRef(home, reason);
		return { outcome: 'held', reason };
	} finally {
		lock.release();
	}
}

async function sendUnderLock(env: NodeJS.ProcessEnv, home: string, deadline: number, { hostOf, branchSent, fetch, ask }: MachineSend): Promise<MachineSent> {
	const target = syncTarget(env)!;
	const git = homeGit(home);
	const remote = new RemoteHome(home, target, knownHostsPath(home), deadline);
	const { name } = machineName(env);
	const own = ownRef(home);
	if (fetch) await remote.fetchMachines();
	const state: MachineState = { schema: 1, machine: name, id: own.id, ...optional({ synced: readState(home).synced, prompt: lastPrompt(home), sessions: sessionsInWork(env, hostOf) }) };
	let known = ofName(git, SENT_REF, name);
	const there = ofName(git, `${KNOWN_MACHINES}${name}`, name);
	const isOwn = !there || there.state?.id === own.id;
	if (known?.state && isSame(known.state, state) && isOwn && !branchSent && !own.fault) return { outcome: 'same' };
	const open = await provePrivate(home, target.remote, { ask, deadline });
	if (open) return { outcome: 'held', reason: open.reason };
	const commit = commitState(git, state);
	for (let round = 0; round < ROUNDS; round++) {
		if ((await remote.replaceMachine(name, known?.commit, commit)) === 'sent') {
			git.run(['update-ref', SENT_REF, commit]);
			return { outcome: 'sent' };
		}
		// The answer to an earlier send was lost, someone took the ref away, or another machine has this name.
		await remote.fetchMachines();
		known = ofName(git, `${KNOWN_MACHINES}${name}`, name);
		if (known && known.state?.id !== own.id) return { outcome: 'held', reason: `${twinLine({ name, at: '', ...known })} ${twinHelp(name)}` };
	}
	return { outcome: 'held', reason: 'the remote moved during each try; the next one goes on' };
}

/** The entries that have a value: the state names nothing that is not known. */
const optional = <T extends object>(entries: T): T => Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined)) as T;

/** The commit at `ref` with what it says; none when it is one from before this machine had the name `name`, which is at another place on the remote. */
function ofName(git: Git, ref: string, name: string): { commit: string; state?: MachineState; problem?: string } | undefined {
	const commit = commitOf(git, ref);
	if (!commit) return undefined;
	const { state, problem } = readMachine(git, name, commit, '');
	return state && state.machine !== name ? undefined : { commit, state, problem };
}

/**
 * Takes the ref of a machine that is gone, or has another name now, off the
 * remote. A machine that is still there sends its own again with its next
 * prompt. Refused for what this machine says of itself.
 */
export async function forgetMachine(env: NodeJS.ProcessEnv, name: string, limitMs: number): Promise<void> {
	const target = syncTarget(env);
	const home = target && twoHomes(env)?.shared;
	if (!home) throw new KalfaError('this machine does not sync, so it knows no other one');
	const git = homeGit(home);
	const remote = new RemoteHome(home, target, knownHostsPath(home), Date.now() + limitMs);
	await remote.fetchMachines();
	const ref = `${KNOWN_MACHINES}${name}`;
	const commit = commitOf(git, ref);
	if (!commit) throw new KalfaError(`the remote knows no machine ${name}`);
	if (readMachine(git, name, commit, '').state?.id === ownRef(home).id) throw new KalfaError(`${name} is what this machine says of itself`);
	if ((await remote.replaceMachine(name, commit, undefined)) === 'moved') throw new KalfaError(`${name} sent something new at this moment, so it is there; nothing was removed`);
	git.run(['update-ref', '-d', ref]);
}
