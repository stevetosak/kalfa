// An orchestrator session (ADR 0005): it holds one piece of the Operator's work
// with several parts together, so the main session stays free. `kalfa
// agents orchestrator` starts it from a session the Operator talks to: a Task in the
// main checkout of the Agent's repository, with that session as its starter,
// and a session there with the Task as its first prompt (named-start.ts). The
// Task has a name of its own and no branch, since an orchestrator changes no
// file. Its parts are the Tasks of the workers it starts (`kalfa agents worker`) and
// the request threads it sends (`kalfa agents request new`): both commands add the part
// to the Task Record, and the part's own record keeps the state
// (src/modules/parts.ts). It lives on the results and the answers, so they come
// as plain prompts. The close of its Task reports and ends the session as a
// worker's does (worker.ts).
import type { Agent } from '../../src/core/agents.ts';
import { KalfaError } from '../../src/core/errors.ts';
import type { HostSession } from '../../src/core/host-session.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { isOrchestrator, type NamedTask, namedTask } from '../../src/core/own-task.ts';
import { samePath } from '../../src/core/same-path.ts';
import type { WorkPart } from '../../src/core/task-record.ts';
import { changeRecord } from '../../src/core/task-store.ts';
import type { WorkKind } from '../../src/core/work-kind.ts';
import { type NamedOrder, startNamed } from './named-start.ts';
import { kindLine, type StartDeps, type Started } from './start.ts';

/** The orchestrator's first prompt. */
export const orchestratorPrompt = (agent: string, starter: HostSession, task: string, kind?: WorkKind): string =>
	[
		`kalfa orchestrator: Agent ${agent} gives this session work with several parts, which the Operator asked for in session ${starter.id}, as Task ${task}.`,
		`Read the Task: kalfa planner task show --handoff --task ${task}.`,
		...kindLine(kind),
		"Give each part to a worker (kalfa agents worker, this Agent's repository) or to another Agent (kalfa agents request new), and change no file yourself; the orchestrator skill says how. Record each logical Section with kalfa planner section close. Test the whole against the Done when line, then close the Task with kalfa planner task close when it holds or cannot hold.",
		'The close reports to that session.',
	].join(' ');

/** Starts an orchestrator of `agent` for the session `starter`. */
export const startOrchestrator = (starter: HostSession, agent: Agent, order: NamedOrder, deps: StartDeps): Started =>
	startNamed(
		{
			role: 'orchestrator',
			source: { starter },
			command: 'kalfa agents orchestrator',
			prompt: (task, workKind) => orchestratorPrompt(agent.name, starter, task, workKind),
			meanwhile: 'Until then this session starts the parts itself, with kalfa agents worker and kalfa agents request new',
		},
		agent,
		order,
		deps,
	);

/** The open Task of the orchestrator session this runs in, to list a new part in; none in any other session. An orchestrator without one starts no part. */
export function partsList(env: NodeJS.ProcessEnv): NamedTask | undefined {
	if (!isOrchestrator(env)) return undefined;
	const own = namedTask(env);
	if (!own) throw new KalfaError('this orchestrator session has no Task to list the part in; record a Section in it first, which makes it the session\'s own again: kalfa planner section close "<title>" --task <id>');
	if (own.record.header.status !== 'open') throw new KalfaError(`Task ${own.record.id} of this orchestrator session is closed, so it starts no new part`);
	return own;
}

/** The project a part that is a Task names, if any; a part from before 2026-12-13 names the folder. */
const projectOf = ({ project, repo }: Extract<WorkPart, { task: string }>): string | undefined => project ?? (repo && projectKey(repo));

const isSamePart = (a: WorkPart, b: WorkPart): boolean => ('task' in a ? 'task' in b && a.task === b.task && projectOf(a) === projectOf(b) : 'thread' in b && a.thread === b.thread);

/** Adds `part` to the list, once; returns the line that says so. */
export function listPart({ record: { id }, repo }: NamedTask, part: WorkPart, env: NodeJS.ProcessEnv): string {
	changeRecord(repo, id, env, `part ${'task' in part ? part.task : part.thread}`, (record) => {
		if (!record) throw new KalfaError(`no Task Record '${id}' in ${repo} to list the part in`);
		const parts = record.header.parts ?? [];
		return parts.some((p) => isSamePart(p, part)) ? record : { ...record, header: { ...record.header, parts: [...parts, part] } };
	});
	return `Task ${id} lists it as a part.`;
}

/** The part a worker's Task is, in the main checkout `main` of its repository; it names the project where that is not the checkout of the orchestrator's own record. */
export const taskPart = (own: NamedTask, task: string, main: string): WorkPart => (samePath(main, own.repo) ? { task } : { task, project: projectKey(main) });
