// The work in the session report: the open Plans, and the open Tasks or the Task
// that the session goes on with after /clear, /compact or a fork. After /clear
// the Operator sees the brief of that Task, and its Handoff waits for a continue
// word (continue.ts). After some days with no activity in the repository, a new
// session starts with the Recap instead of the list of open Tasks. The Core
// puts these parts into its report (src/modules/core.ts): it alone knows the
// room that they leave for the memory, and what the sync brought.
import type { ContextPart } from '../../src/core/context-fit.ts';
import { taskRoleOf } from '../../src/core/agents.ts';
import type { CoreEvent, SessionStartSource } from '../../src/core/events.ts';
import type { SyncView } from '../../src/core/home-sync.ts';
import { hasNamedTask, heldElsewhere, isOrchestrator, ownTaskId } from '../../src/core/own-task.ts';
import { findPlans, isOpenPlan, planSummary } from '../../src/core/plans.ts';
import type { Project } from '../../src/core/project.ts';
import { idleDays, lastActivity, markSession, recapTask, recapView } from '../../src/core/recap.ts';
import { samePath } from '../../src/core/same-path.ts';
import { recapAfterDays, type Settings } from '../../src/core/settings.ts';
import { missingBranches } from '../../src/core/task-branches.ts';
import { briefView, LISTED_MAX, taskInShort, type TaskRecord } from '../../src/core/task-record.ts';
import { lastWrite, scanRecords } from '../../src/core/task-store.ts';
import { GO_ON_HERE, heldWords } from '../../src/modules/parts.ts';
import { givingEnd, givingList, plural, type ReportPart } from '../../src/modules/report-part.ts';
import { type Continuation, continuation, handoffContext } from './continue.ts';

type SessionStart = Extract<CoreEvent, { name: 'session.start' }>;

function planReport(project: Project): ReportPart {
	const globs = project.file?.plans ?? [];
	if (!globs.length) return {};
	const { plans, problems } = findPlans(project.root, globs);
	const open = plans.filter(isOpenPlan);
	const context = open.length ? ['Open Plans in this repository (kalfa planner plan list):', ...open.map(planSummary)].join('\n') : undefined;
	return {
		context,
		gives: context ? [givingList('plans', context, 'the open Plans', 'kalfa planner plan list')] : [],
		summary: open.length ? plural(open.length, 'open Plan') : undefined,
		notice: problems.length ? `kalfa: Plans: ${problems.join('; ')}` : undefined,
	};
}

/** Open Tasks other than the branch's that the session report names, the most recently written first. */
const OTHER_TASKS_SHOWN = 3;

/** After these the session goes on with the work it had, so the Handoff loads at once. */
const RELOAD_SOURCES: ReadonlySet<SessionStartSource> = new Set(['compact', 'fork']);

/** After /clear: the brief for the Operator, and a pointer for the agent; the first prompt has a wake (continue.ts). */
function clearReport({ record, repo, from }: Continuation, root: string, env: NodeJS.ProcessEnv): ReportPart {
	const elsewhere = samePath(repo, root) ? '' : ` in ${repo}`;
	const what = from === 'line' ? `the line of work of this session, ${record.header.status}${elsewhere}` : 'open on this branch';
	const handoff = `kalfa planner task show --handoff --task ${record.id}${elsewhere}`;
	// A worker and an orchestrator have no work but their Task: the first prompt can be the Operator's answer to what they asked, or the result of an orchestrator's part.
	const other = taskRoleOf(env)
		? `Any other first prompt is about this Task too (${isOrchestrator(env) ? 'a result or an answer of a part, or ' : ''}the Operator's word): read the Handoff first (${handoff}).`
		: `Any other first prompt is a new task: read the Handoff (${handoff}) only when the prompt is about Task ${record.id}.`;
	return {
		context: [
			`Task ${record.id} is ${what}; the Operator sees its brief.`,
			`If the first prompt is a continue word, the Task's Handoff comes with it. ${other}`,
		].join(' '),
		notice: `kalfa: ${briefView(record)}${elsewhere ? `\n  Repository: ${repo}` : ''}\nType "continue" to load its Handoff, or give a new task.`,
	};
}

const heldLines = (record: TaskRecord, env: NodeJS.ProcessEnv): string[] => [heldWords(record, env)].flatMap((words) => (words ? [`  ${words}`] : []));

/** The session's own Task, at more length than the others, since the session works on it. */
function ownTaskLines(record: TaskRecord, env: NodeJS.ProcessEnv): string {
	const { goal, doneWhen, next } = taskInShort(record);
	return [`- ${record.id}: ${goal} (${record.sections.length} Section(s))`, ...heldLines(record, env), ...(doneWhen ? [`  Done when: ${doneWhen}`] : []), ...(next ? [`  Next: ${next}`] : [])].join('\n');
}

/** `missing`: what to say of its branch when this machine has none of it. */
function otherTaskLines(record: TaskRecord, missing: string | undefined, env: NodeJS.ProcessEnv): string {
	const { goal, next } = taskInShort(record, LISTED_MAX);
	return [`- ${record.id}: ${goal}`, ...heldLines(record, env), ...(missing ? [`  Not here: ${missing}`] : []), ...(next ? [`  Next: ${next}`] : [])].join('\n');
}

/** `code`: the unfinished code of the other machines. */
function taskReport(project: Project, event: SessionStart, env: NodeJS.ProcessEnv, code: SyncView['code']): ReportPart {
	const next = event.source === 'clear' ? continuation(project, env) : undefined;
	if (next) return clearReport(next, project.root, env);
	const { records, problems } = scanRecords(project.root, env);
	const notice = problems.length ? `kalfa: Task Records left out: ${problems.join('; ')}` : undefined;
	const open = records.filter((r) => r.header.status === 'open');
	if (!open.length) return { notice };

	const id = ownTaskId(project.root, env);
	const own = open.find((r) => r.id === id);
	if (own && RELOAD_SOURCES.has(event.source)) return { ...handoffContext(own, project.root, env), summary: `Handoff of Task ${own.id} loaded again`, notice };

	// The session's own Task, and of the others only the most recently written.
	const others = open.filter((r) => r !== own).sort((a, b) => lastWrite(b).getTime() - lastWrite(a).getTime());
	const shown = others.slice(0, OTHER_TASKS_SHOWN);
	const missing = missingBranches(shown, project.root, env, code);
	const otherLines = [...shown.map((record) => otherTaskLines(record, missing.get(record.id), env)), ...(others.length > shown.length ? [`- … and ${others.length - shown.length} more open (kalfa planner task list)`] : [])].join('\n');
	const lines = [...(own ? [ownTaskLines(own, env)] : []), ...(otherLines ? [otherLines] : [])];
	const isHeld = [...(own ? [own] : []), ...shown].some((record) => heldElsewhere(record, env));
	const hint = `Record each closed Section with \`kalfa planner section close "<title>"\` (parts on stdin); close the Task with \`kalfa planner task close\` once its Done when line holds.${isHeld ? ` ${GO_ON_HERE}.` : ''}`;
	const summary = [own ? `Task ${own.id} open ${hasNamedTask(env) ? 'in this session' : 'on this branch'} (after /clear, "continue" loads its Handoff)` : undefined, others.length ? plural(others.length, own ? 'other open Task' : 'open Task') : undefined]
		.filter(Boolean)
		.join(' · ');
	return { context: ['Open Tasks in this repository (a text that ends in … is cut; kalfa planner task show --handoff --task <id> has it whole):', ...lines, hint].join('\n'), gives: otherLines ? [givingList('tasks', otherLines, 'the other open Tasks', 'kalfa planner task list')] : [], summary, notice };
}

/**
 * A new session after `recap.after-days` days without activity: the agent
 * gets the Recap and tells it before other work; the Operator sees the brief.
 * Every new session counts as activity, so the Recap shows once per absence.
 */
function recapReport(project: Project, settings: Settings, event: SessionStart, env: NodeJS.ProcessEnv): ReportPart | undefined {
	if (event.source !== 'startup') return undefined;
	const since = lastActivity(project.root, env);
	markSession(project.root);
	const now = new Date();
	const days = since ? idleDays(since, now) : 0;
	const record = recapTask(project.root, env);
	if (days < recapAfterDays(settings) || !record) return undefined;
	const recap = recapView(project.root, project.file?.plans ?? [], env, { now });
	return {
		context: [
			`The Operator comes back to this repository after ${plural(days, 'day')} without activity. Before other work, tell the Operator in a few sentences where the work stood, why (the Decisions) and the next step, as /where-was-i does; read the last Checkpoint when the record does not tell enough. The Recap (kalfa planner recap):`,
			recap,
		].join('\n\n'),
		gives: [givingEnd('recap', recap, 'the Recap', 'kalfa planner recap')],
		summary: `Recap after ${plural(days, 'day')} away`,
		notice: `kalfa: ${plural(days, 'day')} since the last activity here.\n${briefView(record)}\n/where-was-i tells the line of thinking.`,
	};
}

/** What a session start says of the work: the Recap leads the whole report, the other parts end it. */
export interface WorkReport {
	recap?: ReportPart;
	parts: ReportPart[];
}

/** The work of the repository `project`; `code` is the unfinished code of the other machines. */
export function workReport(project: Project, settings: Settings, event: SessionStart, env: NodeJS.ProcessEnv, code: SyncView['code']): WorkReport {
	const recap = recapReport(project, settings, event, env);
	return recap ? { recap, parts: [planReport(project)] } : { parts: [planReport(project), taskReport(project, event, env, code)] };
}
