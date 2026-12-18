// The continue word. After /clear it goes on with the session's line of work
// (core/line-of-work.ts: the Task this host session worked on last, in any
// repository, open or closed), else with the open Task of the branch: the
// Handoff loads only when the first prompt is a continue word, and any other
// prompt starts a new task without it. A continue word in a host session with no
// line of its own lists the lines of all sessions, and the agent asks: it never
// guesses. A session that gives its work away (core/delegation.ts) goes on by
// starting a worker. An orchestrator session, and a worker whose Task has a
// name, have no branch: their own Task stands in for the branch's in all of
// this (core/own-task.ts).
import { basename } from 'node:path';
import type { ContextPart } from '../../src/core/context-fit.ts';
import { isContinueWord } from '../../src/core/continue-word.ts';
import { delegatesWork } from '../../src/core/delegation.ts';
import type { HandlerResult, SessionStartSource } from '../../src/core/events.ts';
import { hostSessionOf } from '../../src/core/host-session.ts';
import { type LineOfWork, readLine, recentLines } from '../../src/core/line-of-work.ts';
import { placeOfProject, readsProjectAt } from '../../src/core/memory/homes.ts';
import type { Handler } from '../../src/core/modules.ts';
import { lineRecord, ownOpenTask } from '../../src/core/own-task.ts';
import type { Project } from '../../src/core/project.ts';
import { ago } from '../../src/core/recap.ts';
import { samePath } from '../../src/core/same-path.ts';
import { LISTED_MAX, taskInShort, type TaskRecord } from '../../src/core/task-record.ts';
import { resultOfPrompt } from '../../src/core/waiting-results.ts';
import { handoffPart } from '../../src/modules/parts.ts';

export function handoffContext(record: TaskRecord, repo: string, env: NodeJS.ProcessEnv): { context: string; gives: ContextPart[] } {
	const handoff = handoffPart(record, repo, env);
	return { context: `Continue the Task from its record (${handoff.show}):\n\n${handoff.text}`, gives: [handoff] };
}

/** The lines of work that a continue word in a session with no line of its own lists. */
const LINES_SHOWN = 5;

/** The wake data of a continue word that lists the lines of work. */
const LIST_LINES = { list: 'lines' } as const;

/** What a continue word goes on with: a Task Record, the repository it belongs to, and why it is this one. */
export interface Continuation {
	record: TaskRecord;
	repo: string;
	from: 'line' | 'branch';
}

/** Whether a session in `project` may go on with the work of the repository a line names: one in a Shared project does not read a Local one's (ADR 0004). */
const mayContinue = (project: Project | undefined, env: NodeJS.ProcessEnv) => {
	const place = placeOfProject(env, project);
	return (line: Pick<LineOfWork, 'repo'>): boolean => readsProjectAt(env, place, line.repo);
};

/** The line of work of the host session this runs in, while its Task Record is there and a session in `project` may read it. */
function sessionLine(project: Project | undefined, env: NodeJS.ProcessEnv): Continuation | undefined {
	const host = hostSessionOf(env);
	const line = host && readLine(env, host);
	const record = line && mayContinue(project, env)(line) ? lineRecord(line, env) : undefined;
	return line && record ? { record, repo: line.repo, from: 'line' } : undefined;
}

/** After /clear: the session's line of work, else the open Task of the branch. */
export function continuation(project: Project, env: NodeJS.ProcessEnv): Continuation | undefined {
	const line = sessionLine(project, env);
	if (line) return line;
	const own = ownOpenTask(project.root, env);
	return own && { record: own, repo: project.root, from: 'branch' };
}

/**
 * What the first prompt of this session wakes: after /clear the Task the
 * session goes on with, else a host session's line of work, or the list of the
 * lines of all sessions.
 */
export function firstPromptWake(project: Project, env: NodeJS.ProcessEnv, source: SessionStartSource): HandlerResult['wake'] {
	const next = source === 'clear' ? continuation(project, env) : undefined;
	if (next) return { event: 'prompt.submit', data: { task: next.record.id, repo: next.repo } };
	if ((source !== 'startup' && source !== 'clear') || !hostSessionOf(env)) return undefined;
	const line = sessionLine(project, env);
	return { event: 'prompt.submit', data: line ? { task: line.record.id, repo: line.repo } : LIST_LINES };
}

/** A continue word often follows a Reset that cleared the question from the screen: a Next that waits for the Operator is asked again. */
const ASK_WHAT_WAITS = 'When the Next waits for the Operator (a question, a yes, a test), ask it in a few lines, with what the Operator needs to answer, and end your turn.';

/** How a session that gives its work away goes on: a worker does the next work. */
const GO_ON_BY_WORKER = 'Go on with the work its Next names, but keep this session free: give that work, whatever its kind, to a worker session (kalfa agents worker; the worker skill says how, also for an open Task of this session), then end your turn.';

/** What the agent does with the Task a continue word names: go on with it, or after a closed one with the work its Next names. */
function continueContext(record: TaskRecord, repo: string, root: string, delegates: boolean, env: NodeJS.ProcessEnv): { context: string; gives: ContextPart[] } {
	const elsewhere = samePath(repo, root) ? '' : ` Its repository is ${repo}, not this session's folder: run its kalfa commands there.`;
	const open = record.header.status === 'open';
	if (open && !delegates) {
		const { context, gives } = handoffContext(record, repo, env);
		return { context: `The Operator continues Task ${record.id}.${elsewhere} ${ASK_WHAT_WAITS} ${context}`, gives };
	}
	const handoff = handoffPart(record, repo, env);
	const context = [
		open ? `The Operator continues Task ${record.id}.${elsewhere}` : `The Operator continues after Task ${record.id}, which is closed.${elsewhere}`,
		`${delegates ? GO_ON_BY_WORKER : 'Go on with the work its Next names; when that is new work, start its Task (kalfa planner task start).'} ${ASK_WHAT_WAITS}`,
		`Its record (${handoff.show}):\n\n${handoff.text}`,
	].join(' ');
	return { context, gives: [handoff] };
}

/** A continue word with no line of work to go on with: the lines of all sessions, for the Operator to choose. */
function linesContext(project: Project, env: NodeJS.ProcessEnv, delegates: boolean, now = new Date()): string {
	const shown = recentLines(env, LINES_SHOWN, mayContinue(project, env)).flatMap((line) => {
		const record = lineRecord(line, env);
		return record ? [`- ${basename(line.repo)}: Task ${record.id} (${record.header.status}), written ${ago(new Date(line.at), now)} by session ${line.session}; Next: ${taskInShort(record, LISTED_MAX).next ?? 'not recorded'}`] : [];
	});
	const byWorker = delegates ? ' Keep this session free: give what its Next names to a worker session (kalfa agents worker), unless a live session works on it.' : '';
	// The Operator allows the transcripts as a fallback (2026-12-10); the lines come first.
	const fallback = 'When no line fits, the last session transcripts are a fallback: read them, and confirm the work with the Operator before you go on.';
	if (!shown.length) return `The Operator typed "continue", and no session on this machine has a line of work. Do not guess it: ask the Operator what to continue (kalfa planner task list shows this repository's Tasks). ${fallback}`;
	return [
		`The Operator typed "continue" in a session with no line of work of its own (a new session, or one that has worked on no Task). Do not guess it: show the Operator these lines of work of the sessions on this machine, the newest first, and ask which one to continue; then read its Handoff (kalfa planner task show --handoff --task <id>, in its repository).${byWorker} ${fallback}`,
		...shown,
	].join('\n');
}

/**
 * The first prompt of a session that asked for a wake (after /clear, or a host
 * session's start): a continue word loads the Handoff of the Task the wake
 * names, or the lines of work to choose from; any other prompt only uses up
 * the wake. A result that the host types first is not the Operator's prompt, so
 * the wake stays for theirs.
 */
export const continueWord: Handler = (event, { project, settings, wake, env }) => {
	if (event.name !== 'prompt.submit' || event.subagent || !project || !wake) return undefined;
	if (resultOfPrompt(event.prompt)) return { wake: { event: 'prompt.submit', data: wake } };
	if (!isContinueWord(event.prompt)) return undefined;
	// A wake from before the lines of work (2026-12-10) names only a Task of this repository.
	const repo = wake.repo ?? project.root;
	const record = wake.task ? lineRecord({ task: wake.task, repo }, env) : undefined;
	const delegates = delegatesWork({ project, settings, env });
	if (!record) return { context: linesContext(project, env, delegates) };
	return { ...continueContext(record, repo, project.root, delegates, env), notice: `kalfa: Handoff of Task ${record.id} loaded` };
};
