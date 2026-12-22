// A worker session (ADR 0005): a session of an Agent that does one Task. Two
// starts give it its work: `kalfa agents worker --for` gives the work of a taken
// request thread, and `kalfa agents worker` gives work the Operator asked of the
// session that runs it (the Agent's main session, mostly). Work whose result is
// a file of the repository gets a branch, and a worktree of its own to do it in;
// work with none (research, a diagnosis, an install) gets a name, and runs in
// the main checkout, where it changes no file (named-start.ts). Both start the
// Task with its source in the record (the thread, or the starting session), and
// start the worker through the Agent host with the Task as its first prompt. The
// Task's close reports to that source: in the thread, with a nudge to the
// session on it, or to the starting session as a prompt. In a session the
// Operator talks to, that prompt comes once the session is free, and one of the
// Operator's before it brings the result instead (results.ts). A result that
// waits is reported. A worker whose Done when holds has nothing left to do, so
// its session closes once its turn has ended, and the host shows it as finished,
// with its proof, until the Operator has seen the result; one whose Done when
// does not hold stays open to be looked at. A worker starts no workers. An
// orchestrator's Task reports and ends its session the same way (orchestrator.ts
// starts one).
import { basename, dirname, join } from 'node:path';
import { startTask } from '../../src/cli/commands/task.ts';
import { taskWorktree, type TaskWorktreeDeps } from '../../src/cli/task-worktree.ts';
import type { Agent, Role } from '../../src/core/agents.ts';
import type { AgentHost } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { type HostSession, hostSessionOf, isElsewhere, sessionHere, sessionWords } from '../../src/core/host-session.ts';
import { writeLine } from '../../src/core/line-of-work.ts';
import { oneLine } from '../../src/core/one-line.ts';
import { namedRole } from '../../src/core/own-task.ts';
import { loadProject } from '../../src/core/project.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import { samePath } from '../../src/core/same-path.ts';
import { DONE_WHEN_PART, proofOf, type TaskRecord, taskIdOf, verdictOf } from '../../src/core/task-record.ts';
import { readRecord } from '../../src/core/task-store.ts';
import type { WorkKind } from '../../src/core/work-kind.ts';
import { worktreePath } from '../../src/core/worktree.ts';
import { goOnHere, heldTask, heldThread, sideHeldBy, taskHeldBy } from './elsewhere.ts';
import { type NamedOrder, startNamed } from './named-start.ts';
import { type Nudge, nudgeTo } from './nudge.ts';
import { isActor, leaveFor, receiverOf, type ResultKind, takesPrompts } from './results.ts';
import { kindLine, reportingCheckout, requireWork, setStarter, type StartDeps, type Started, type Work, type WorkSource } from './start.ts';
import { applyVerb, type Thread } from './threads.ts';

/** Work whose result is a file of the repository, such as code, a Plan page or a mockup. */
export interface BranchOrder extends Work {
	branch: string;
	/** The commit a new branch starts from; origin's default branch when none. */
	base?: string;
}

/** Work under a name has no such file: its result is the answer in the Task Record. */
export type WorkerOrder = BranchOrder | NamedOrder;

/** A worker's start can also make its worktree. */
export type WorkerDeps = StartDeps & TaskWorktreeDeps;

const sourceWords = (agent: string, source: WorkSource): { work: string; report: string } =>
	'thread' in source
		? { work: `Agent ${agent} gives this session the work of request thread ${source.thread} (kalfa agents request show ${source.thread})`, report: "The close reports to the thread's own session, which answers the thread." }
		: { work: `Agent ${agent} gives this session work the Operator asked for in session ${source.starter.id}`, report: 'The close reports to that session.' };

const readTask = (task: string): string => `Read the Task: kalfa planner task show --handoff --task ${task}.`;

/** The first prompt of a worker on a branch: one line, since the host types it into the session. */
export function workerPrompt(agent: string, source: WorkSource, task: string, branch: string, kind?: WorkKind): string {
	const { work, report } = sourceWords(agent, source);
	return [
		`kalfa worker: ${work} as Task ${task}, in this worktree on branch ${branch}.`,
		readTask(task),
		...kindLine(kind),
		'Do it under this repository\'s rules; record each logical Section with kalfa planner section close, and close the Task with kalfa planner task close when its Done when holds or cannot hold.',
		report,
	].join(' ');
}

/** How a worker with a name works, since its Task has no checkout of its own; its first prompt and each of its session starts say it. */
export const NAMED_WORKER_LINE =
	"This worker has no branch: it works in the repository's main checkout, which other sessions use too, so change no file of a repository there and commit nothing. Keep your files in your scratch folder. The result is the answer in the Task Record: write it in the Sections (kalfa planner section close) and in the Task close.";

/** The first prompt of a worker with a name. */
export function namedWorkerPrompt(agent: string, source: WorkSource, task: string, kind?: WorkKind): string {
	const { work, report } = sourceWords(agent, source);
	return [`kalfa worker: ${work} as Task ${task}.`, readTask(task), ...kindLine(kind), NAMED_WORKER_LINE, 'Do the work under this repository\'s rules, and close the Task with kalfa planner task close when its Done when holds or cannot hold.', report].join(' ');
}

/** The command that gives work of this source to a worker, up to the branch or the name. */
const commandOf = (source: WorkSource): string => ('thread' in source ? `kalfa agents worker --for ${source.thread}` : 'kalfa agents worker');

/** Whether the Task Record is one an earlier start for the same source made, on a branch; an orchestrator's Task has a starter too and is no worker's. */
const isFrom = (record: TaskRecord, source: WorkSource): boolean => !namedRole(record) && ('thread' in source ? record.header.thread === source.thread : !!record.header.starter);

/** The Task of an earlier start for this source, so a start that failed after the Task is made can run again, and one that a session on another machine holds (`moves`) goes on here; `notes` say what is known of that one. */
function earlierTask(root: string, task: string, source: WorkSource, branch: string, { env, here }: StartDeps): { record: TaskRecord; notes: string[]; moves: boolean } | undefined {
	const record = readRecord(root, task, env);
	if (!record) return undefined;
	if (!isFrom(record, source) || record.header.status !== 'open') {
		throw new KalfaError(`Task '${task}' exists (${record.header.status}${record.header.thread ? `, for thread ${record.header.thread}` : ''}); name another branch`);
	}
	// The worker runs on the machine of the session that started it.
	const held = taskHeldBy(task, root, record.header.starter, env);
	if (!held) return { record, notes: [], moves: false };
	return { record, notes: goOnHere(heldTask(record, root, held, `${commandOf(source)} --branch ${branch} --here`, env), here, env), moves: true };
}

/** Starts a worker on a branch, in a worktree of the Agent's repository. */
function startOnBranch(source: WorkSource, agent: Agent, order: BranchOrder, deps: WorkerDeps): Started {
	const main = reportingCheckout(agent, 'worker', deps);
	const task = taskIdOf(order.branch);
	const earlier = earlierTask(main, task, source, order.branch, deps);
	const path = worktreePath(main, task);
	const running = deps.host.sessions().find((s) => s.role === 'worker' && samePath(s.dir, path));
	if (running) throw new KalfaError(`worker session ${running.id} already works in ${path}; name another branch for other work`);
	if (!earlier) requireWork(order, `'${task}'`);
	if (earlier?.moves && 'starter' in source) setStarter(main, earlier.record, source.starter, deps.env);
	const worktree = taskWorktree(main, order.branch, deps, order.base);
	const notes = [...(earlier?.notes ?? []), worktree.note];
	if (earlier) {
		notes.push(`Task ${task} exists for this ${'thread' in source ? 'thread' : 'work'}: using it`);
	} else {
		const project = loadProject(worktree.path);
		if (!project) throw new KalfaError(`${worktree.path} is not a repository`);
		notes.push(`Task ${task} started: ${startTask(project, task, { goal: order.goal, doneWhen: order.doneWhen, kind: order.kind, ...source }, deps.env)}`);
	}
	let session: string;
	try {
		session = deps.host.start(worktree.path, agent.name, 'worker', workerPrompt(agent.name, source, task, order.branch, earlier ? earlier.record.header.kind : order.kind));
	} catch (error) {
		throw new KalfaError(`${deps.host.name} could not start the worker session: ${(error as Error).message}. Task ${task} and its worktree stay, so the same command can run again`);
	}
	// The worker's Resets go on with its Task before it has written a line of its own.
	writeLine(deps.env, sessionHere(deps.host.name, session, deps.env), { task, repo: worktree.path });
	return { task, dir: worktree.path, session, notes };
}

/** Starts a worker of `agent` for `source`, on a branch or under a name, after the checks that keep its close able to report. */
export const startWorker = (source: WorkSource, agent: Agent, order: WorkerOrder, deps: WorkerDeps): Started =>
	'branch' in order
		? startOnBranch(source, agent, order, deps)
		: startNamed({ role: 'worker', source, command: commandOf(source), prompt: (task, workKind) => namedWorkerPrompt(agent.name, source, task, workKind) }, agent, order, deps);

/** A worktree by its folder and the one it lies in, for the text of a thread: a thread goes to the other machines, and the whole path holds on this one alone. */
const worktreeWords = (path: string): string => join(basename(dirname(path)), basename(path));

/** Starts a worker for a taken thread; returns the note of the start too, for the thread, and whether `taker`, the session that gives the work, has the receiver's side from now on, since the thread goes on here. */
export function startThreadWorker(thread: Thread, agent: Agent, order: WorkerOrder, taker: HostSession | undefined, deps: WorkerDeps): { started: Started; note: string; moves: boolean } {
	if (thread.status !== 'taken') throw new KalfaError(`'${thread.id}' is ${thread.status}; a worker takes over a taken thread (kalfa agents request take ${thread.id} first)`);
	const held = sideHeldBy(thread, 'receiver', deps.env);
	if (held && !taker) throw new KalfaError(`run it in a session of ${deps.host.name}: the result of the worker's Task is for the session that has the thread`);
	const source = { thread: thread.id };
	const form = 'branch' in order ? `--branch ${order.branch}` : `--name ${order.name}`;
	const notes = held ? goOnHere(heldThread(thread, held, `${commandOf(source)} ${form} --here, with the goal and --done-when of the work`), deps.here, deps.env) : [];
	const started = startWorker(source, agent, order, deps);
	started.notes.unshift(...notes);
	const { session, task, dir } = started;
	const { goal, 'done-when': doneWhen } = readRecord(dir, task, deps.env)!.header;
	const where = 'branch' in order ? `worktree ${worktreeWords(dir)}, branch ${order.branch}` : 'in its main checkout, with no branch: it changes no file there';
	const note = [`Worker session ${session} on Task ${task}: ${goal}`, `Done when: ${doneWhen}`, `Repository ${agent.store}, ${where}.`].join('\n');
	return { started, note, moves: !!held };
}

/** Whether the Task's work is done: its finish line holds. */
export const isDone = (record: TaskRecord): boolean => verdictOf(record) === 'holds';

/** The note a worker's Task close writes in its thread: the Task's result. */
export function closeNote(record: TaskRecord, root: string): string {
	const part = (name: string) => record.close?.get(name);
	return [
		`Task ${record.id} closed by its worker, in ${worktreeWords(root)}.`,
		...(part(DONE_WHEN_PART) ? [`Done when: ${part(DONE_WHEN_PART)}`] : []),
		...(part('Done') ? [`Done: ${part('Done')}`] : []),
		...(part('Next') ? [`Next: ${part('Next')}`] : []),
	].join('\n');
}

/** The nudge of a worker's Task close: to the session that took the thread, else its request session, else a new one. */
export const closeNudge = (thread: Thread, record: TaskRecord, root: string): Nudge =>
	nudgeTo(
		thread,
		'receiver',
		`kalfa request ${thread.id}: the worker's Task ${record.id} closed (Done when ${verdictOf(record)}). Read its result (kalfa agents request show ${thread.id}; kalfa planner task show --handoff --task ${record.id} in ${root}), check it, then answer the thread with its proof (kalfa agents request answer ${thread.id}), or give what is left to another worker.`,
	);

/** The prompt that tells a starting session the Operator does not talk to, an orchestrator, of its worker's result. */
export const resultPrompt = (record: TaskRecord, root: string): string =>
	`kalfa worker result: Task ${record.id} closed (Done when ${verdictOf(record)}): ${oneLine(record.header.goal, GOAL_MAX)}. Read its result (kalfa planner task show --handoff --task ${record.id} in ${root}), check its proof, then go on with the parts that waited for it, or give what is left to another worker.`;

/** The most characters of a goal and of a finish line's answer in a result; the Task Record holds the rest. */
const GOAL_MAX = 200;
const ANSWER_MAX = 300;

/** Who did the Task: an orchestrator's has parts. */
const doerOf = (record: TaskRecord): ResultKind & Role => (record.header.parts ? 'orchestrator' : 'worker');

/** How the session that started the worker or orchestrator reads a closed Task. The command names the main checkout, which holds the record, since the worktree can be gone by then. */
export function resultOf(record: TaskRecord, root: string): { text: string; line: string; turn: string } {
	const goal = oneLine(record.header.goal, GOAL_MAX);
	const show = `kalfa planner task show --handoff --task ${record.id}, in ${mainCheckout(root)}`;
	const check = namedRole(record) === 'worker' ? 'see that it answers the goal, without doing the work again,' : 'check its proof once with a read-only command';
	return {
		text: [`Task ${record.id} closed by its ${doerOf(record)}: ${goal}`, `  Done when: ${oneLine(record.close?.get(DONE_WHEN_PART) ?? 'not answered', ANSWER_MAX)}`, `  Its record: ${show}`].join('\n'),
		line: `Task ${record.id} closed, Done when ${verdictOf(record)}: ${goal}`,
		turn: `Read its record (${show}), ${check} and tell the Operator in a few lines.`,
	};
}

/**
 * Reports the closed Task of a worker or an orchestrator to the session that started it, or to the
 * Agent's main session when that one has ended: the result is left for it and sent as a prompt
 * (results.ts); a starting session the Operator does not talk to gets only a prompt.
 * Returns whether the result is where its session finds it, and the line that
 * says so; nothing when the session that closes the Task, the one of `env`, would get its own result.
 * A starting session on another machine finds it in the Task Record and gets nothing from here.
 */
export function reportResult(record: TaskRecord, starter: HostSession, agent: string, root: string, host: AgentHost | undefined, env: NodeJS.ProcessEnv): { reached: boolean; line: string } | undefined {
	if (isElsewhere(starter, env)) return { reached: false, line: `the result of Task ${record.id} is for ${sessionWords(starter)}, another machine, and nothing is sent there from here; its Task Record holds it` };
	const receiver = receiverOf(starter, agent, host, env);
	if (isActor(receiver, hostSessionOf(env), host, env)) return undefined;
	try {
		if (host && receiver.session && takesPrompts(receiver.session, env)) {
			host.prompt(receiver.session.id, resultPrompt(record, root));
			return { reached: true, line: `told session ${receiver.session.id}, which started this work, of the result` };
		}
		return { reached: true, line: `the result of Task ${record.id} waits for ${leaveFor({ kind: doerOf(record), asked: starter, agent, ...resultOf(record, root) }, receiver, host, env)}` };
	} catch (error) {
		return { reached: false, line: `the result of Task ${record.id} reached no session (${(error as Error).message}); its Task Record holds it` };
	}
}

/** Closes the own session of a worker or an orchestrator that did the Task `record` once its turn has ended, so the Cleanup of the Task still runs in it. The host shows it as finished, with the proof, or with the goal where the close gave none. */
export function closeOwnSession(role: Role, record: TaskRecord, session: HostSession | undefined, host: AgentHost | undefined): string | undefined {
	if (!host || session?.host !== host.name) return undefined;
	try {
		host.closeFinished(session.id, record.id, oneLine(proofOf(record) || record.header.goal, ANSWER_MAX));
		return `This ${role} session closes once your turn has ended: do the Cleanup of the Task in this turn, and start no new work.`;
	} catch (error) {
		return `this ${role} session stays open: ${(error as Error).message}`;
	}
}
