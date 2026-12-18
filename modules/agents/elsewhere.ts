// Work that a session on another machine holds (ADR 0004): what is known here
// of that side, and how the Operator goes on with the work on this machine. It
// never happens by itself, since the session there can still be at it, and its
// code can be there alone. Without `--here` a command changes nothing and says
// what is known; with it, it says the same, starts the work here, and the Task
// Record or the thread names the session here from then on.
import { KalfaError } from '../../src/core/errors.ts';
import { type HostSession, isElsewhere, sessionWords } from '../../src/core/host-session.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { withHomeLock } from '../../src/core/memory/home-lock.ts';
import { missingBranches } from '../../src/core/task-branches.ts';
import type { TaskRecord } from '../../src/core/task-record.ts';
import { originLines } from '../../src/modules/parts.ts';
import { codeElsewhere, codeThere } from '../sync/code-words.ts';
import { heardWords, inUseWords, type Machines, machinesOf, type WorkSession } from '../sync/machines.ts';
import type { NudgeSide } from './nudge.ts';
import { readThread, type Thread, writeThread } from './threads.ts';

type Away = HostSession & { machine: string };

/** What the work is that another machine's session holds. */
export interface HeldWork {
	/** As a sentence names it: `Task 'feat-x'`. */
	what: string;
	/** The session that holds it. */
	by: Away;
	/** Finds it among the sessions that a machine says are in work. */
	isOn: (session: WorkSession) => boolean;
	/** Whether its code is here. */
	code?: string[];
	/** The command that goes on with it here. */
	command: string;
}

const isTask = (task: string, project: string) => (session: WorkSession) => session.task === task && session.project === project;

/** What the machine of the session last said: when that was, and whether a session was at this work. */
function knownLine({ by, isOn }: HeldWork, machines: Machines | undefined, now: Date): string {
	const machine = machines?.others.find(({ name }) => name === by.machine);
	if (!machine) return `Nothing is known here of machine ${by.machine}: it has said nothing of itself.`;
	if (!machine.state) return `What machine ${by.machine} says of itself cannot be read here: ${machine.problem}`;
	const at = machine.state.sessions?.find(isOn);
	const work = machine.state.sessions ? (at ? `${at.host} session ${at.id} was in work on it then` : 'no session was in work on it then') : 'whether a session was in work on it is not known';
	return `Machine ${by.machine}: ${heardWords(machine, now)}; ${work}.`;
}

/** What is known of the other side of `work`, a line each. */
const otherSide = (work: HeldWork, env: NodeJS.ProcessEnv): string[] => [knownLine(work, machinesOf(env), new Date()), ...(work.code ?? [])];

/** Goes on here with `work`: gives the lines that say what is known of the other side. Refused, with the same lines, without the Operator's word (`here`). */
export function goOnHere(work: HeldWork, here: boolean | undefined, env: NodeJS.ProcessEnv): string[] {
	const known = otherSide(work, env);
	if (here) return [`${work.what} was held by ${sessionWords(work.by)}; it goes on here.`, ...known];
	throw new KalfaError([`${work.what} is held by ${sessionWords(work.by)}, another machine, so nothing starts for it here.`, ...known, `Tell the Operator. To go on with it on this machine, after their yes: ${work.command}`].join('\n'));
}

/** The session on another machine that has the Task: `named`, the one in its record, else one that its machine says is in work on it. */
export function taskHeldBy(id: string, root: string, named: HostSession | undefined, env: NodeJS.ProcessEnv): Away | undefined {
	if (isElsewhere(named, env)) return named;
	const isOn = isTask(id, projectKey(root));
	for (const { name, state } of machinesOf(env)?.others ?? []) {
		const session = state?.sessions?.find(isOn);
		if (session) return { host: session.host, id: session.id, machine: name };
	}
	return undefined;
}

/** The Task of `record` as work that the session `by` holds. */
export function heldTask(record: TaskRecord, root: string, by: Away, command: string, env: NodeJS.ProcessEnv): HeldWork {
	const missing = missingBranches([record], root, env, codeElsewhere(codeThere(env))).get(record.id);
	const code = [...(missing ? [`Its code: ${missing}.`] : []), ...originLines(record, root, env)];
	return { what: `Task '${record.id}'`, by, isOn: isTask(record.id, projectKey(root)), code, command };
}

/** The sessions of one side of a thread, the one that has it first. */
const sessionsOf = ({ from, taker, sessions }: Thread, side: NudgeSide): (HostSession | undefined)[] => (side === 'asker' ? [sessions?.asker, from.session] : [taker, sessions?.receiver]);

/** The session on another machine that holds a side of the thread. */
export const sideHeldBy = (thread: Thread, side: NudgeSide, env: NodeJS.ProcessEnv): Away | undefined => sessionsOf(thread, side).find((ref): ref is Away => isElsewhere(ref, env));

export const heldThread = (thread: Thread, by: Away, command: string): HeldWork => ({ what: `Thread '${thread.id}'`, by, isOn: ({ threads }) => !!threads?.includes(thread.id), command });

/** The side of the thread that has the next step. */
const turnOf = ({ status }: Thread): NudgeSide => (status === 'question' || status === 'answered' ? 'asker' : 'receiver');

/** The side that another machine's session holds, the one with the next step first. */
export function heldSide(thread: Thread, env: NodeJS.ProcessEnv): { side: NudgeSide; by: Away } | undefined {
	const turn = turnOf(thread);
	for (const side of [turn, turn === 'asker' ? 'receiver' : 'asker'] as const) {
		const by = sideHeldBy(thread, side, env);
		if (by) return { side, by };
	}
	return undefined;
}

/** Writes that `session`, here, has a side of the thread: the session that took it, or the one that asked. `request` is the request session that works it, when that is another one. */
export function moveSide({ home, id }: Thread, side: NudgeSide, session: HostSession, request?: HostSession): Thread {
	return withHomeLock(home, () => {
		const current = readThread([home], id);
		const { [side]: _gone, ...others } = current.sessions ?? {};
		const sessions = { ...others, ...(request && { [side]: request }) };
		const { sessions: _all, ...rest } = current;
		// A thread that nobody took has no taker before its new session takes it.
		const moved: Thread = side === 'asker' ? { ...rest, from: { ...rest.from, session } } : rest.taker ? { ...rest, taker: session } : rest;
		const next: Thread = { ...moved, ...(Object.keys(sessions).length && { sessions }) };
		writeThread(next, `request here ${id}: ${sessionWords(request ?? session)} has the side of the ${side}`);
		return next;
	});
}

/** Where the thread is in work when that is not here, for a list: `taken on one`. */
export function elsewhereWords(thread: Thread, env: NodeJS.ProcessEnv): string | undefined {
	const [receiver, asker] = [sideHeldBy(thread, 'receiver', env), sideHeldBy(thread, 'asker', env)];
	const words = [...(receiver ? [`${thread.taker ? 'taken' : 'its session is'} on ${receiver.machine}`] : []), ...(asker ? [`asked on ${asker.machine}`] : [])];
	return words.join(', ') || undefined;
}

/** Why no request session starts here for a thread that nobody took: the Operator is at another machine. None on the machine in use, and where no other one is known. */
export function waitsElsewhere(env: NodeJS.ProcessEnv): string | undefined {
	const machines = machinesOf(env);
	if (!machines || machines.inUse === machines.here) return undefined;
	return `${inUseWords(machines)}, so its request session starts there, and the thread waits for that. Once the Operator types a prompt here, kalfa agents request nudge starts it on this machine`;
}

/** Whether this machine knows another one, so a thread can have come here that was never nudged. */
export const knowsOthers = (env: NodeJS.ProcessEnv): boolean => !!machinesOf(env)?.others.length;
