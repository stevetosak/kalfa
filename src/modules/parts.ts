// The parts of an orchestrator's work (ADR 0005) with their state: the Tasks of
// its workers and its request threads. The Task Record names them, and each
// state is read here from the part's own record at the moment it is asked for,
// so no copy can go stale. A part whose record cannot be read is named with the
// reason, and the others still show. A thread is the requests Module's record,
// so this stands here and not in the Core.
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

function partLine({ kind, id, status, title, verdict, next, to, waits, problem }: PartState): string {
	const name = kind === 'task' ? `Task ${id}` : `Request ${id}${to ? ` to Agent ${to}` : ''}`;
	if (problem) return `- ${name}: its record cannot be read (${problem})`;
	const state = [status, ...(verdict ? [`Done when ${verdict}`] : []), ...(waits ? ['waits for the Operator'] : [])].join(', ');
	return `- ${name} (${state}): ${oneLine(title ?? '', TITLE_MAX)}${next ? `\n  Next: ${oneLine(next, NEXT_MAX)}` : ''}`;
}

function partLines(parts: readonly PartState[] | undefined): string[] {
	if (!parts) return [];
	if (!parts.length) return ['Parts: none started yet'];
	return ['Parts, each with its state from its own record now (kalfa task show --handoff --task <id>; kalfa request show <id>):', ...parts.map(partLine)];
}

/** The Handoff of the Task `record` of the repository at `root`, an orchestrator's with the state of each part. */
export const handoffOf = (record: TaskRecord, root: string, env: NodeJS.ProcessEnv): string => handoffView(record, partLines(partsOf(record, root, env)));
