// A worker session (ADR 0005): the session that took a request thread gives
// its work to a session of its own Agent, in a repository the Agent owns.
// `kalfa request worker` makes the Task's worktree next to that repository,
// starts the Task there with the thread in its record, starts the worker
// through the Agent host with the Task as its first prompt, and notes it in
// the thread. The worker's Task close writes the Task's result in the thread
// and nudges the session that took it (else the Agent's main session), which
// checks the result and answers the asker. A worker starts no workers.
import { startTask } from '../../src/cli/commands/task.ts';
import type { Agent } from '../../src/core/agents.ts';
import type { AgentHost } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { writeLine } from '../../src/core/line-of-work.ts';
import { isModuleOn } from '../../src/core/modules.ts';
import { loadProject } from '../../src/core/project.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import type { Settings } from '../../src/core/settings.ts';
import { DONE_WHEN_PART, readRecord, type TaskRecord, taskIdOf } from '../../src/core/task-record.ts';
import { type GitRun, prepareWorktree, type Worktree } from '../../src/core/worktree.ts';
import type { Nudge } from './nudge.ts';
import { applyVerb, type Thread } from './threads.ts';

const MODULE = 'requests';

/** What the session that took a thread gives a worker. */
export interface WorkerOrder {
	/** The project key of the repository the worker works in. */
	repo: string;
	branch: string;
	goal: string;
	doneWhen: string;
	/** The commit a new branch starts from; origin's default branch when none. */
	base?: string;
}

/** What a worker start needs from the machine. */
export interface WorkerDeps {
	host: AgentHost;
	env: NodeJS.ProcessEnv;
	settings: Settings;
	git?: GitRun;
	now: string;
}

export interface WorkerStart {
	task: string;
	worktree: Worktree;
	/** The host's id of the worker session. */
	session: string;
	/** What was done before the session started, for the output. */
	notes: string[];
	/** The thread with the start noted, to be written. */
	thread: Thread;
}

/** The worker's first prompt: one line, since the host types it into the session. */
export const workerPrompt = (agent: string, thread: string, task: string, branch: string): string =>
	[
		`kalfa worker: Agent ${agent}'s main session gives this session the work of request thread ${thread} (kalfa request show ${thread}) as Task ${task}, in this worktree on branch ${branch}.`,
		`Read the Task: kalfa task show --handoff --task ${task}.`,
		'Do it under this repository\'s rules; record each logical Section with kalfa section close, and close the Task with kalfa task close when its Done when holds or cannot hold.',
		'The close reports to the main session, which answers the thread.',
	].join(' ');

/** The Task of an earlier start for this thread, so a start that failed after the Task is made can run again. */
function earlierTask(root: string, task: string, thread: string): TaskRecord | undefined {
	const record = readRecord(root, task);
	if (!record) return undefined;
	if (record.header.thread !== thread || record.header.status !== 'open') {
		throw new KalfaError(`Task '${task}' exists (${record.header.status}${record.header.thread ? `, for thread ${record.header.thread}` : ''}); name another branch`);
	}
	return record;
}

/** Starts a worker for `thread` as `agent`, after the checks that keep its close able to report. */
export function startWorker(thread: Thread, agent: Agent, order: WorkerOrder, deps: WorkerDeps): WorkerStart {
	if (thread.status !== 'taken') throw new KalfaError(`'${thread.id}' is ${thread.status}; a worker takes over a taken thread (kalfa request take ${thread.id} first)`);
	if (!agent.repositories.includes(order.repo)) {
		throw new KalfaError(`Agent ${agent.name} does not own ${order.repo} (it owns ${agent.repositories.join(', ') || 'none'}); work in another Agent's repository is a request to that Agent`);
	}
	const folder = deps.host.folderOf(order.repo);
	if (!folder) throw new KalfaError(`${order.repo} is not in ${deps.host.name}'s Project list, so kalfa cannot find its folder`);
	const main = mainCheckout(folder);
	if (!isModuleOn(MODULE, loadProject(main), deps.settings)) {
		throw new KalfaError(`the ${MODULE} Module is not on in ${main}, so the worker's Task close could not report in the thread; turn it on (modules: in its kalfa.yaml, or in the machine settings)`);
	}
	const task = taskIdOf(order.branch);
	const earlier = earlierTask(main, task, thread.id);
	const worktree = prepareWorktree(main, order.branch, deps.git, order.base);
	const notes = [worktree.note];
	if (earlier) {
		notes.push(`Task ${task} exists for this thread: using it`);
	} else {
		const project = loadProject(worktree.path);
		if (!project) throw new KalfaError(`${worktree.path} is not a repository`);
		notes.push(`Task ${task} started: ${startTask(project, task, { goal: order.goal, doneWhen: order.doneWhen, thread: thread.id })}`);
	}
	let session: string;
	try {
		session = deps.host.start(worktree.path, agent.name, 'worker', workerPrompt(agent.name, thread.id, task, order.branch));
	} catch (error) {
		throw new KalfaError(`${deps.host.name} could not start the worker session: ${(error as Error).message}. Task ${task} and its worktree stay, so the same command can run again`);
	}
	// The worker's Resets go on with its Task before it has written a line of its own.
	writeLine(deps.env, { host: deps.host.name, id: session }, { task, repo: worktree.path });
	const text = [`Worker session ${session} on Task ${task}: ${order.goal}`, `Done when: ${order.doneWhen}`, `Repository ${order.repo}, worktree ${worktree.path}, branch ${order.branch}.`].join('\n');
	return { task, worktree, session, notes, thread: applyVerb(thread, 'note', { side: 'receiver', by: agent.name, at: deps.now, text }) };
}

/** `holds` or `not met`, from the close's Done when part. */
const verdictOf = (record: TaskRecord): string => /^(holds|not met)/i.exec(record.close?.get(DONE_WHEN_PART) ?? '')?.[1]?.toLowerCase() ?? 'not answered';

/** The note a worker's Task close writes in its thread: the Task's result. */
export function closeNote(record: TaskRecord, root: string): string {
	const part = (name: string) => record.close?.get(name);
	return [
		`Task ${record.id} closed by its worker, in ${root}.`,
		...(part(DONE_WHEN_PART) ? [`Done when: ${part(DONE_WHEN_PART)}`] : []),
		...(part('Done') ? [`Done: ${part('Done')}`] : []),
		...(part('Next') ? [`Next: ${part('Next')}`] : []),
	].join('\n');
}

/** The nudge of a worker's Task close: to the session that took the thread, else the Agent's main session. */
export const closeNudge = (thread: Thread, record: TaskRecord, root: string): Nudge => ({
	agent: thread.to,
	session: thread.taker,
	text: `kalfa request ${thread.id}: the worker's Task ${record.id} closed (Done when ${verdictOf(record)}). Read its result (kalfa request show ${thread.id}; kalfa task show --handoff --task ${record.id} in ${root}), check it, then answer the thread with its proof (kalfa request answer ${thread.id}), or give what is left to another worker.`,
});
