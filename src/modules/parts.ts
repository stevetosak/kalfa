// The parts of an orchestrator's work (ADR 0005) with their state: the Tasks of
// its workers and its request threads. The Task Record names them, and each
// state is read here from the part's own record at the moment it is asked for,
// so no copy can go stale. A part whose record cannot be read is named with the
// reason, and the others still show. A thread is the requests Module's record,
// so this stands here and not in the Core.
import type { ContextPart } from '../core/context-fit.ts';
import { projectKey } from '../core/memory/home.ts';
import { placeOf } from '../core/memory/homes.ts';
import { oneLine } from '../core/one-line.ts';
import { handoffView, nextLine, readRecord, type TaskRecord, type Verdict, verdictOf, type WorkPart } from '../core/task-record.ts';
import { readThread } from '../../modules/requests/threads.ts';

/** The most characters of a part's title, its Next and the reason it cannot be read. */
const TITLE_MAX = 160;
const NEXT_MAX = 160;
const PROBLEM_MAX = 200;

/** A part as its own record shows it now. */
export interface PartState {
	kind: 'task' | 'thread';
	id: string;
	/** A Task's `open` or `closed`, or a thread's status; none when the record cannot be read. */
	status?: string;
	/** The Task's goal, or the request's summary. */
	title?: string;
	/** A closed Task: whether its Done when holds. */
	verdict?: Verdict;
	/** The first line of the Task's Next. */
	next?: string;
	/** The Agent that received the request. */
	to?: string;
	/** Set while the request waits for the Operator's release. */
	waits?: 'operator';
	/** Why the record cannot be read. */
	problem?: string;
}

function taskState(id: string, repo: string): PartState {
	const record = readRecord(repo, id);
	if (!record) return { kind: 'task', id, problem: `no Task Record in ${repo}` };
	const { status, goal } = record.header;
	return { kind: 'task', id, status, title: goal, verdict: status === 'closed' ? verdictOf(record) : undefined, next: nextLine(record) };
}

/** A thread that a session in the repository at `root` reads. */
function threadState(id: string, root: string, env: NodeJS.ProcessEnv): PartState {
	const { status, summary, to, waits } = readThread(placeOf(env, projectKey(root)).reads, id);
	return { kind: 'thread', id, status, title: summary, to, waits };
}

function partState(part: WorkPart, root: string, env: NodeJS.ProcessEnv): PartState {
	try {
		return 'task' in part ? taskState(part.task, part.repo ?? root) : threadState(part.thread, root, env);
	} catch (error) {
		const problem = oneLine((error as Error).message, PROBLEM_MAX);
		return 'task' in part ? { kind: 'task', id: part.task, problem } : { kind: 'thread', id: part.thread, problem };
	}
}

/** The parts of the Task `record` of the repository at `root`, in the order they started; none for a Task that is no orchestrator's. */
export const partsOf = (record: TaskRecord, root: string, env: NodeJS.ProcessEnv): PartState[] | undefined => record.header.parts?.map((part) => partState(part, root, env));

/** A part in one or two lines; `short` gives its state alone. */
function partLine({ kind, id, status, title, verdict, next, to, waits, problem }: PartState, short: boolean): string {
	const name = kind === 'task' ? `Task ${id}` : `Request ${id}${to ? ` to Agent ${to}` : ''}`;
	if (problem) return `- ${name}: its record cannot be read (${problem})`;
	const state = [status, ...(verdict ? [`Done when ${verdict}`] : []), ...(waits ? ['waits for the Operator'] : [])].join(', ');
	if (short) return `- ${name} (${state})`;
	return `- ${name} (${state}): ${oneLine(title ?? '', TITLE_MAX)}${next ? `\n  Next: ${oneLine(next, NEXT_MAX)}` : ''}`;
}

function partLines(parts: readonly PartState[] | undefined, short = false): string[] {
	if (!parts) return [];
	if (!parts.length) return ['Parts: none started yet'];
	return ['Parts, each with its state from its own record now (kalfa task show --handoff --task <id>; kalfa request show <id>):', ...parts.map((part) => partLine(part, short))];
}

/** The Handoff of the Task `record` of the repository at `root`, an orchestrator's with the state of each part. */
export const handoffOf = (record: TaskRecord, root: string, env: NodeJS.ProcessEnv): string => handoffView(record, partLines(partsOf(record, root, env)));

/** The least that each text of a Handoff keeps when it gives way to the harness's cap. */
const HANDOFF_TEXT_LEAST = 300;

/** The largest whole number from `least` up to `most` that `fits`, or `least` when none does. */
function largest(least: number, most: number, fits: (n: number) => boolean): number {
	let [low, high] = [least, most];
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (fits(middle)) low = middle;
		else high = middle - 1;
	}
	return low;
}

/** The Handoff as a part of a hook's context: a goal and a Next of some thousand characters can pass the harness's cap, so then each text is cut and the first line sends the agent to the command that has them whole. */
export function handoffPart(record: TaskRecord, root: string, env: NodeJS.ProcessEnv): ContextPart {
	const parts = partsOf(record, root, env);
	const show = `kalfa task show --handoff --task ${record.id}`;
	const lead = `This Handoff is too long for this place, so a text that ends in … is cut. Read it whole before you go on: ${show}`;
	return {
		kind: 'handoff',
		text: handoffView(record, partLines(parts)),
		what: `the Handoff of Task ${record.id}`,
		show,
		shorten(room) {
			const within = (max: number) => `${lead}\n${handoffView(record, partLines(parts, true), max)}`;
			return within(largest(HANDOFF_TEXT_LEAST, Math.max(HANDOFF_TEXT_LEAST, room), (max) => within(max).length <= room));
		},
	};
}
