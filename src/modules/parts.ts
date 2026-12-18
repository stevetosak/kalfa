// The parts of an orchestrator's work (ADR 0005) with their state: the Tasks of
// its workers and its request threads. The Task Record names them, and each
// state is read here from the part's own record at the moment it is asked for,
// so no copy can go stale. A part whose record cannot be read is named with the
// reason, and the others still show. A thread is the agents Module's record,
// so this stands here and not in the Core.
import { existsSync } from 'node:fs';
import { agentHostOf, type HostOf } from '../core/agent-host.ts';
import type { ContextPart } from '../core/context-fit.ts';
import { KalfaError } from '../core/errors.ts';
import { hasCommit } from '../core/git.ts';
import { thisMachine } from '../core/machine-name.ts';
import { projectKey, projectLayerOfKey } from '../core/memory/home.ts';
import { homeOfKey, placeOf } from '../core/memory/homes.ts';
import { oneLine } from '../core/one-line.ts';
import { heldElsewhere } from '../core/own-task.ts';
import { handoffView, nextLine, notPushed, type TaskRecord, type Verdict, verdictOf, type WorkPart } from '../core/task-record.ts';
import { readRecord, readRecordOf } from '../core/task-store.ts';
import { readThread } from '../../modules/agents/threads.ts';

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

type TaskPart = Extract<WorkPart, { task: string }>;

/** The checkout of a project whose records are not in its layer: the one the session host knows for it, else the orchestrator's own at `root` when it is of that project. */
function checkoutOf(project: string, root: string, env: NodeJS.ProcessEnv, hostOf: HostOf): string {
	const folder = hostOf(env)?.folderOf(project) ?? (project === projectKey(root) ? root : undefined);
	if (!folder) throw new KalfaError(`it is not in the layer of ${project}, and this machine's session host has no folder of that project`);
	return folder;
}

/** The record of a part that names a project: from its layer, so this machine needs no checkout of it. */
function recordOfProject(project: string, id: string, root: string, env: NodeJS.ProcessEnv): TaskRecord | undefined {
	const home = homeOfKey(env, project);
	if (!placeOf(env, projectKey(root)).reads.includes(home)) throw new KalfaError('its project is a Local one, which a session in a Shared project does not read');
	return readRecordOf(projectLayerOfKey(home, project), id);
}

function taskState({ task: id, project, repo }: TaskPart, root: string, env: NodeJS.ProcessEnv, hostOf: HostOf): PartState {
	const inLayer = project && recordOfProject(project, id, root, env);
	const checkout = inLayer || !project || (repo && existsSync(repo)) ? (repo ?? root) : checkoutOf(project, root, env, hostOf);
	const record = inLayer || readRecord(checkout, id, env);
	if (!record) return { kind: 'task', id, problem: `no Task Record in ${checkout}` };
	const { status, goal } = record.header;
	return { kind: 'task', id, status, title: goal, verdict: status === 'closed' ? verdictOf(record) : undefined, next: nextLine(record) };
}

/** A thread that a session in the repository at `root` reads. */
function threadState(id: string, root: string, env: NodeJS.ProcessEnv): PartState {
	const { status, summary, to, waits } = readThread(placeOf(env, projectKey(root)).reads, id);
	return { kind: 'thread', id, status, title: summary, to, waits };
}

function partState(part: WorkPart, root: string, env: NodeJS.ProcessEnv, hostOf: HostOf): PartState {
	try {
		return 'task' in part ? taskState(part, root, env, hostOf) : threadState(part.thread, root, env);
	} catch (error) {
		const problem = oneLine((error as Error).message, PROBLEM_MAX);
		return 'task' in part ? { kind: 'task', id: part.task, problem } : { kind: 'thread', id: part.thread, problem };
	}
}

/** The parts of the Task `record` of the repository at `root`, in the order they started; none for a Task that is no orchestrator's. */
export const partsOf = (record: TaskRecord, root: string, env: NodeJS.ProcessEnv, hostOf: HostOf = agentHostOf): PartState[] | undefined => record.header.parts?.map((part) => partState(part, root, env, hostOf));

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
	return ['Parts, each with its state from its own record now (kalfa planner task show --handoff --task <id>; kalfa agents request show <id>):', ...parts.map((part) => partLine(part, short))];
}

/** The characters of a commit in a line for people. */
const COMMIT_SHOWN = 12;

/**
 * Where the last Section of `record` was made, when that was on another
 * machine: a Task that came here without its code is seen before the work
 * starts. None for a Section of this machine, or from before its origin was kept.
 */
export function originLines({ sections }: TaskRecord, root: string, env: NodeJS.ProcessEnv): string[] {
	const { machine, commit, unpushed = 0 } = sections.at(-1) ?? {};
	if (!machine || machine === thisMachine(env)) return [];
	const line = `The last Section closed on ${machine}, another machine`;
	if (!commit) return [`${line}, in a checkout without a commit.`];
	const at = `${line}, at commit ${commit.slice(0, COMMIT_SHOWN)}${unpushed ? ` with ${notPushed(unpushed)}` : ''}`;
	if (hasCommit(root, commit)) return [`${at}; that commit is here.`];
	return [`${at}. That commit is NOT in this repository: ${unpushed ? `push it on ${machine}, or bring it here, then` : 'run'} git fetch before you go on, or the work continues without its code.`];
}

/** Who has the Task on another machine, as the end of a line or a line of its own; none when nobody there has it. */
export function heldWords(record: TaskRecord, env: NodeJS.ProcessEnv): string | undefined {
	const by = heldElsewhere(record, env);
	return by && `Held on ${by.machine}, another machine: ${by.host} session ${by.id} there ${record.header.session ? 'works on it' : 'started it and gets its result'}`;
}

/** How a Task that is held on another machine goes on here. */
export const GO_ON_HERE = 'A Task that is held on another machine goes on here only when the Operator says so (kalfa agents worker or kalfa agents orchestrator, with --here)';

/** What the record of a Task does not say itself, where it is of another machine: who has it there, and where its last Section was made. */
function awayLines(record: TaskRecord, root: string, env: NodeJS.ProcessEnv): string[] {
	const held = heldWords(record, env);
	return [...(held ? [`${held}. ${GO_ON_HERE}.`] : []), ...originLines(record, root, env)];
}

/** The Handoff of the Task `record` of the repository at `root`: who has it and where its last Section was made when on another machine, and for an orchestrator's Task the state of each part. */
export const handoffOf = (record: TaskRecord, root: string, env: NodeJS.ProcessEnv): string => handoffView(record, [...awayLines(record, root, env), ...partLines(partsOf(record, root, env))]);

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
	const away = awayLines(record, root, env);
	const parts = partsOf(record, root, env);
	const show = `kalfa planner task show --handoff --task ${record.id}`;
	const lead = `This Handoff is too long for this place, so a text that ends in … is cut. Read it whole before you go on: ${show}`;
	return {
		kind: 'handoff',
		text: handoffView(record, [...away, ...partLines(parts)]),
		what: `the Handoff of Task ${record.id}`,
		show,
		shorten(room) {
			const within = (max: number) => `${lead}\n${handoffView(record, [...away, ...partLines(parts, true)], max)}`;
			return within(largest(HANDOFF_TEXT_LEAST, Math.max(HANDOFF_TEXT_LEAST, room), (max) => within(max).length <= room));
		},
	};
}
