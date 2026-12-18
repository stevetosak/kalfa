// The Core's own handlers: the session report (open Plans; open Tasks, or the
// Task the session goes on with after /clear, /compact or a fork), the
// continue word and the task-list mapping. After /clear the Operator sees the
// brief of the session's line of work (line-of-work.ts: the Task this host
// session worked on last, in any repository, open or closed), else of the
// branch's open Task, and the Handoff loads only when the first prompt is a
// continue word: any other prompt starts a new task without it. A continue
// word in a host session with no line of its own lists the lines of all
// sessions, and the agent asks: it never guesses. A session that gives its work
// away (core/delegation.ts) goes on by starting a worker. After /compact or a fork
// the session goes on with the branch's Task, so the Handoff loads at once. An
// orchestrator session, and a worker whose Task has a name, have no branch: their
// own Task stands in for the branch's in all of this (core/own-task.ts).
// Before a compaction (the Operator's /compact, or the harness's own near the
// limit or after idle time) the summary is told what the branch's Task needs;
// after it, the summary is kept as the Task's Checkpoint.
// After some days with no activity in the repository, a new session starts
// with the Recap instead of the list of open Tasks.
// On a machine that syncs, the Shared home is brought up to date before any of
// it is read (core/home-sync.ts), and a rule that came with that is in the
// report, since the harness has read its files by then (core/rules/news.ts).
// The Agent of the session and its role come first, in one line (ADR 0005).
// Rules: each layer's Rule pack loads from its Instruction files; a layer whose
// files are not there for this harness gets its rules in the report (ADR 0003).
// Standing memory: the Personal layer in every session, and the project's
// layer inside a repository: the Loaded tier under their budgets, and a line
// for the Stored tier (ADR 0002), fitted under the Adapter's cap on one hook's
// context (amendment 2026-11-12). Past the cap the parts of the report give way
// in one order with those of the Modules (core/context-fit.ts): each list here
// says how it gets shorter. A layer with a Root Hub loads no index
// lines: the memory Module loads the Root Hub, and the report keeps room for
// it (ADR 0003).
import { basename } from 'node:path';
import { markActiveDay } from '../core/active-days.ts';
import { writeCheckpoint } from '../core/checkpoint.ts';
import { type ContextPart, cutEnd, cutList } from '../core/context-fit.ts';
import { delegatesWork } from '../core/delegation.ts';
import { homeProblems, type Layer, type LayerScan, scanLayer } from '../core/memory/home.ts';
import { placeOfProject, readsProjectAt, twoHomes } from '../core/memory/homes.ts';
import { holdsHere, recordsHere } from '../core/memory/on-machine.ts';
import { sessionContext } from '../core/memory/session-layers.ts';
import { isLeftBehind, isPersonalLeftBehind, PERSONAL_LEFT_BEHIND } from '../core/memory/share.ts';
import { sessionAgentLine, taskRoleOf } from '../core/agents.ts';
import type { SyncView } from '../core/home-sync.ts';
import { rootHubOf } from '../core/memory/root-hub.ts';
import { budgetOf, type LayerView, layerView, overBudgetNotice, renderLayer } from '../core/memory/standing.ts';
import { readUsage } from '../core/memory/usage.ts';
import { type Packs, packsOf, ruleNews } from '../core/rules/news.ts';
import { type RuleLayouts, sessionRules } from '../core/rules/session.ts';
import { hostSessionOf } from '../core/host-session.ts';
import { thisMachine } from '../core/machine-name.ts';
import { type LineOfWork, readLine, recentLines } from '../core/line-of-work.ts';
import { ago, lastActivity, idleDays, markSession, recapTask, recapView } from '../core/recap.ts';
import { type MemoryBudgets, memoryBudgets, recapAfterDays, type Settings } from '../core/settings.ts';
import { isContinueWord } from '../core/continue-word.ts';
import type { CoreEvent, HandlerResult, SessionStartSource } from '../core/events.ts';
import type { ModuleManifest } from '../core/module-source.ts';
import { CORE_MODULE, type Handler, type HandlerContext, type ModuleDefinition } from '../core/modules.ts';
import { hasNamedTask, heldElsewhere, isOrchestrator, lineRecord, ownOpenTask, ownTaskId } from '../core/own-task.ts';
import { findPlans, isOpenPlan, planSummary } from '../core/plans.ts';
import type { Project } from '../core/project.ts';
import { samePath } from '../core/same-path.ts';
import { briefView, compactFocus, LISTED_MAX, taskInShort, type TaskRecord } from '../core/task-record.ts';
import { missingBranches } from '../core/task-branches.ts';
import { lastWrite, readRecord, scanRecords } from '../core/task-store.ts';
import { resultOfPrompt } from '../core/waiting-results.ts';
import { GO_ON_HERE, handoffPart, heldWords } from './parts.ts';

/** One part of the session report: what the agent reads, and a short summary the Operator sees. */
interface ReportPart {
	context?: string;
	/** What of `context` can give way to the harness's cap. */
	gives?: ContextPart[];
	summary?: string;
	notice?: string;
	wake?: HandlerResult['wake'];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A list that gives way to the harness's cap: its long lines first, then its last lines. */
const givingList = (kind: ContextPart['kind'], text: string, what: string, show: string): ContextPart => ({ kind, text, what, show, shorten: (room) => cutList(text, room, show) });

/** A text that gives way from its end. */
const givingEnd = (kind: ContextPart['kind'], text: string, what: string, show: string): ContextPart => ({ kind, text, what, show, shorten: (room) => cutEnd(text, room, show) });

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

/**
 * Characters of the hook's context the session report leaves for the other
 * Modules (recall, the missed Cleanups and idle Tasks, the deferred items'
 * count, the meter's Auto mode line). Measured in kalfa on 2026-11-22: 1,987, of which Task recall
 * (5 hits) took 1,547.
 */
const OTHER_MODULES_ROOM = 2500;

/** Open Tasks other than the branch's that the session report names, the most recently written first. */
const OTHER_TASKS_SHOWN = 3;

/** After these the session goes on with the work it had, so the Handoff loads at once. */
const RELOAD_SOURCES: ReadonlySet<SessionStartSource> = new Set(['compact', 'fork']);

function handoffContext(record: TaskRecord, repo: string, env: NodeJS.ProcessEnv): { context: string; gives: ContextPart[] } {
	const handoff = handoffPart(record, repo, env);
	return { context: `Continue the Task from its record (${handoff.show}):\n\n${handoff.text}`, gives: [handoff] };
}

/** The lines of work that a continue word in a session with no line of its own lists. */
const LINES_SHOWN = 5;

/** The wake data of a continue word that lists the lines of work. */
const LIST_LINES = { list: 'lines' } as const;

/** What a continue word goes on with: a Task Record, the repository it belongs to, and why it is this one. */
interface Continuation {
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
function continuation(project: Project, env: NodeJS.ProcessEnv): Continuation | undefined {
	const line = sessionLine(project, env);
	if (line) return line;
	const own = ownOpenTask(project.root, env);
	return own && { record: own, repo: project.root, from: 'branch' };
}

/** After /clear: the brief for the Operator, a pointer for the agent, and a wake for the first prompt. */
function clearReport({ record, repo, from }: Continuation, root: string, env: NodeJS.ProcessEnv): ReportPart {
	const elsewhere = samePath(repo, root) ? '' : ` in ${repo}`;
	const what = from === 'line' ? `the line of work of this session, ${record.header.status}${elsewhere}` : 'open on this branch';
	const handoff = `kalfa planner task show --handoff --task ${record.id}${elsewhere}`;
	// A worker and an orchestrator have no work but their Task: the first prompt can be the Operator's answer to what they asked, or the result of an orchestrator's part.
	const other = taskRoleOf(env)
		? `Any other first prompt is about this Task too (${isOrchestrator(env) ? 'a result or an answer of a part, or ' : ''}the Operator's word): read the Handoff first (${handoff}).`
		: `Any other first prompt is a new task: read the Handoff (${handoff}) only when the prompt is about Task ${record.id}.`;
	return {
		wake: { event: 'prompt.submit', data: { task: record.id, repo } },
		context: [
			`Task ${record.id} is ${what}; the Operator sees its brief.`,
			`If the first prompt is a continue word, the Task's Handoff comes with it. ${other}`,
		].join(' '),
		notice: `kalfa: ${briefView(record)}${elsewhere ? `\n  Repository: ${repo}` : ''}\nType "continue" to load its Handoff, or give a new task.`,
	};
}

/** A host session's first prompt when no brief gave a wake: a continue word goes on with its line of work, or lists the lines of all sessions. */
function lineWake(project: Project, env: NodeJS.ProcessEnv, source: SessionStartSource): HandlerResult['wake'] {
	if ((source !== 'startup' && source !== 'clear') || !hostSessionOf(env)) return undefined;
	const line = sessionLine(project, env);
	return { event: 'prompt.submit', data: line ? { task: line.record.id, repo: line.repo } : LIST_LINES };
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
function taskReport(project: Project, event: Extract<CoreEvent, { name: 'session.start' }>, env: NodeJS.ProcessEnv, code: SyncView['code']): ReportPart {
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
function recapReport(project: Project, settings: Settings, event: Extract<CoreEvent, { name: 'session.start' }>, env: NodeJS.ProcessEnv): ReportPart | undefined {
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

const MEMORY_HEADER = 'Standing memory (kalfa memory). Write a rule only through `kalfa rules add|change|remove`, a record only through `kalfa memory add|supersede|confirm`; what you find yourself goes in the **Remember:** part of a Section first.';
/** What a layer's index heading costs, with the blank line before it. */
const INDEX_HEADING = 'Index (the body: kalfa memory show <id>):'.length + 3;

/**
 * The layers' views. Within `room` characters the rules and the Stored line
 * always load, and the index lines fill what is left, in layer order, each
 * layer still under its own budget.
 */
function fitViews(scans: readonly LayerRead[], budgets: MemoryBudgets, env: NodeJS.ProcessEnv, room: number | undefined): LayerView[] {
	const viewOf = (layer: Layer, records: LayerScan['records'], indexBytes?: number) => {
		const budget = budgetOf(layer, budgets);
		return layerView(layer, records, indexBytes === undefined ? budget : { ...budget, 'index-bytes': Math.max(0, Math.min(budget['index-bytes'], indexBytes)) }, readUsage(layer, env));
	};
	if (room === undefined) return scans.map(({ layer, scan }) => viewOf(layer, scan.records));
	const fixed = scans.reduce((sum, { layer, scan }) => {
		const view = viewOf(layer, scan.records, 0);
		return sum + renderLayer(view).length + 2 + (view.rootHub ? 0 : INDEX_HEADING);
	}, 0);
	let left = room - MEMORY_HEADER.length - fixed;
	return scans.map(({ layer, scan }) => {
		const view = viewOf(layer, scan.records, left);
		left -= view.indexBytes;
		return view;
	});
}

/** What the layers of a session hold, read once for the report. */
interface LayerRead {
	layer: Layer;
	/** The records that hold on this machine, and the files that are none. */
	scan: LayerScan;
	/** Whether a record was left out because it holds on another machine. */
	elsewhere: boolean;
}

function readLayers(project: Project | undefined, env: NodeJS.ProcessEnv): LayerRead[] {
	const here = holdsHere(env);
	return sessionContext(env, project).layers.map((layer) => {
		const { records, problems } = scanLayer(layer);
		const mine = recordsHere(records, here);
		return { layer, scan: { records: mine, problems }, elsewhere: mine.length < records.length };
	});
}

/** Standing memory for the session report, in at most `room` characters. */
function memoryReport(project: Project | undefined, settings: Settings, env: NodeJS.ProcessEnv, all: readonly LayerRead[], room: number | undefined): ReportPart {
	const budgets = memoryBudgets(settings);
	const { place } = sessionContext(env, project);
	// The memory Module loads every Root Hub in the report, the Personal one too, each at most its limit.
	const rootHubs = all.filter(({ scan }) => rootHubOf(scan.records)).length;
	const views = fitViews(all, budgets, env, room === undefined ? undefined : room - rootHubs * budgets.rootHubChars);
	const blocks = views.map(renderLayer).filter(Boolean);
	// A broken file is left out and named; the other records still load.
	const unreadable = all.flatMap(({ scan }) => scan.problems.map((p) => `kalfa: memory: left out: ${p}`));
	const home = place.reads.flatMap((dir) => homeProblems(dir).map((p) => `kalfa: Memory home: ${p}`));
	const notices = [...home, ...views.map((v) => overBudgetNotice(v, budgetOf(v.layer, budgets))).filter(Boolean), ...unreadable];
	const rules = views.reduce((n, v) => n + v.rules.length, 0);
	const lines = views.reduce((n, v) => n + v.index.length, 0);
	const stored = views.reduce((n, v) => n + v.stored.length, 0);
	const context = blocks.length ? [MEMORY_HEADER, ...blocks].join('\n\n') : undefined;
	return {
		context,
		// The line that counts the Stored records is too short to give way.
		gives: context && rules + lines ? [givingEnd('memory', context, 'the Standing memory', 'kalfa memory list')] : [],
		summary: blocks.length ? `memory: ${rules ? `${plural(rules, 'rule')}, ` : ''}${plural(lines, 'index line')}${stored ? `, ${stored} Stored` : ''}` : undefined,
		notice: notices.length ? notices.join('\n') : undefined,
	};
}

/** The session's Agent and role in one line (ADR 0005), and what does not fit in the registry. */
function agentReport(project: Project | undefined, env: NodeJS.ProcessEnv): ReportPart {
	const { agent, notes } = sessionContext(env, project);
	const notice = notes.map((n) => `kalfa: agents: ${n}`).join('\n') || undefined;
	if (!agent) return { notice };
	return { context: `This session: ${sessionAgentLine(agent)}.`, summary: `Agent ${agent.agent.name}${agent.role ? ` (${agent.role})` : ''}`, notice };
}

/**
 * On a machine with a sync list, what a session has to know of its project's
 * place: that a Local project's memory stays here and how to share it, or that
 * a Shared one's has not moved yet. A Shared project in its place needs no line.
 */
function placeReport(project: Project | undefined, env: NodeJS.ProcessEnv): ReportPart {
	const { place, key } = sessionContext(env, project);
	if (!place.kind) return {};
	const notice = isPersonalLeftBehind(env) ? `kalfa: ${PERSONAL_LEFT_BEHIND}` : undefined;
	if (!key) return { notice };
	if (place.kind === 'local') {
		return {
			notice,
			context: 'This is a Local project: its memory, its Agent and its requests stay on this machine, and nothing of them goes into the Shared home. Only the Operator decides to share it (kalfa sync add).',
			summary: 'Local project: its memory stays on this machine (kalfa sync add shares it)',
		};
	}
	if (!isLeftBehind(env, key)) return { notice };
	const left = 'This project is on the sync list, but its memory is still in the Local home, so this session has none of it';
	return { context: `${left}. Tell the Operator; kalfa sync add shows what moves, and moves it with --yes after the Operator's yes.`, notice: [notice, `kalfa: ${left}: kalfa sync add moves it`].filter(Boolean).join('\n') };
}

/** What the sync at a session start gave: its state in words, and the Rule packs as they were before it. */
interface Synced {
	view: SyncView;
	packs?: Packs;
}

/** Brings the Shared home up to date, before anything of it is read. A session that goes on after a compaction has read it already, so it only hears how the sync stands. */
async function syncFirst(event: Extract<CoreEvent, { name: 'session.start' }>, { project, env, homeSync }: HandlerContext): Promise<Synced | undefined> {
	const sync = event.subagent ? undefined : await homeSync?.();
	if (!sync) return undefined;
	if (event.source === 'compact') return { view: sync.view() };
	const { layers, place, key, agent } = sessionContext(env, project);
	const packs = packsOf(env, layers);
	const withOperator = !agent?.role || agent.role === 'main';
	return { view: await sync.arrive({ project: place.kind === 'shared' ? key : undefined, withOperator }), packs };
}

/** The lines on the sync and on the other machines, which never give way to the harness's cap: what is not here yet, and what is in work elsewhere, decide how far the rest of the report can be trusted. */
function syncReport(synced: Synced | undefined): ReportPart {
	if (!synced) return {};
	const { line, short, held = [], machines = [], closed = [] } = synced.view;
	return { context: [line, ...held, ...machines, ...closed].join('\n'), summary: short, notice: short ? undefined : `kalfa: ${line}` };
}

/**
 * This machine's name (ADR 0004), where the memory is of more than one machine:
 * it syncs, or a record or a rule was left out (`elsewhere`) because it names
 * another one. A session elsewhere cannot tell what such a name means.
 */
function machineReport(env: NodeJS.ProcessEnv, elsewhere: boolean): ReportPart {
	const name = elsewhere || twoHomes(env) ? thisMachine(env) : undefined;
	if (!name) return {};
	return {
		context: `This machine is ${name}. A rule or a Memory record that names another machine does not load here; kalfa memory search shows such a record last, with the name. What you write that holds on this machine only gets \`--machine ${name}\` (kalfa memory, kalfa rules).`,
	};
}

/** What of the rules comes in the report. */
interface RulesReport extends ReportPart {
	/** Whether a rule was left out because it holds on another machine. */
	elsewhere: boolean;
}

/** The rules the harness cannot load from files, and those that the sync changed after it had read them, for the report. */
function rulesReportPart(project: Project | undefined, env: NodeJS.ProcessEnv, harness: string, layouts: RuleLayouts, capabilities: HandlerContext['capabilities'], before: Packs | undefined): RulesReport {
	const part = sessionRules(project, env, harness, layouts, capabilities);
	const news = before && ruleNews(env, before, sessionContext(env, project).layers, part.context);
	const texts = [news, part.context].filter((text) => text !== undefined);
	return {
		elsewhere: part.elsewhere,
		context: texts.join('\n\n') || undefined,
		gives: texts.map((text) => givingList('rules', text, 'the rules', 'kalfa rules list')),
		summary: [part.inReport ? `${plural(part.inReport, 'rule')} in the report` : undefined, news ? 'rules changed on another machine' : undefined].filter(Boolean).join(' · ') || undefined,
		notice: part.notice,
	};
}

/**
 * The agent gets the full report; the Operator sees one line of what it
 * holds (harnesses show a notice to the Operator, not the context).
 */
const sessionReport: Handler = async (event, context) => {
	if (event.name !== 'session.start') return undefined;
	const { project, settings, env, capabilities, contextCap, rules: layouts } = context;
	const synced = await syncFirst(event, context);
	// Every session start is an Active day, whatever started it (a /clear on a new day too).
	if (project) markActiveDay(project.root, env);
	const agent = agentReport(project, env);
	const placed = placeReport(project, env);
	const sync = syncReport(synced);
	const rules = rulesReportPart(project, env, event.harness, layouts ?? {}, capabilities, synced?.packs);
	const layers = readLayers(project, env);
	const machine = machineReport(env, rules.elsewhere || layers.some((layer) => layer.elsewhere));
	// The Recap comes first: a harness can show only the start of a long report.
	const recap = project ? recapReport(project, settings, event, env) : undefined;
	const rest = recap ? [recap, planReport(project!)] : project ? [planReport(project), taskReport(project, event, env, synced?.view.code)] : [];
	const used = [agent, placed, sync, machine, rules, ...rest].reduce((sum, part) => sum + (part.context ? part.context.length + 2 : 0), 0);
	const memory = memoryReport(project, settings, env, layers, contextCap === undefined ? undefined : contextCap - OTHER_MODULES_ROOM - used);
	const parts = recap ? [recap, agent, placed, sync, machine, rules, memory, rest[1]!] : [agent, placed, sync, machine, rules, memory, ...rest];
	const text = parts.map((p) => p.context).filter(Boolean).join('\n\n');
	const summary = parts.map((p) => p.summary).filter(Boolean).join(' · ');
	const notice = [summary ? `kalfa: ${summary}` : undefined, ...parts.map((p) => p.notice)].filter(Boolean).join('\n');
	const wake = parts.find((p) => p.wake)?.wake ?? (project && lineWake(project, env, event.source));
	if (!text && !notice && !wake) return undefined;
	return { context: text || undefined, gives: parts.flatMap((p) => p.gives ?? []), notice: notice || undefined, ...(wake && { wake }) };
};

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
const continueWord: Handler = (event, { project, settings, wake, env }) => {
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

/** What the summary must keep for the session's own Task. A subagent's compaction is its own. */
const compactBefore: Handler = (event, { project, env }) => {
	if (event.name !== 'compact.before' || event.subagent || !project) return undefined;
	const own = ownOpenTask(project.root, env);
	return own ? { context: compactFocus(own) } : undefined;
};

/** The summary becomes the Task's newest Checkpoint. */
const compactAfter: Handler = (event, { project, env }) => {
	if (event.name !== 'compact.after' || event.subagent || !project || !event.summary.trim()) return undefined;
	const own = ownOpenTask(project.root, env);
	if (!own) return undefined;
	const path = writeCheckpoint(project.root, { task: own.id, trigger: event.trigger, at: new Date().toISOString(), session: event.sessionId, summary: event.summary }, env);
	return { notice: `kalfa: checkpoint of Task ${own.id} saved (${event.trigger} compaction): ${path}` };
};

/** Without a task list the Section stays in the record only. */
const taskListMapping: Handler = (event, { capabilities }) => {
	if (event.name !== 'section.close' || !capabilities.has('task-list')) return undefined;
	return { context: `Task list: mark the item for "${event.section.title}" completed.` };
};

/** What the Core does on a harness without each Capability; `kalfa setup doctor` lists it like a Module's `needs`. */
export const coreNeeds: ModuleManifest['needs'] = [
	{ capability: 'context-injection', without: 'no session report; the agent runs kalfa planner plan list and kalfa planner task list itself' },
	{ capability: 'task-list', without: 'a closed Section stays in the Task Record only' },
	{ capability: 'compaction', without: "a compaction keeps what the harness chooses, and the Task gets no Checkpoint" },
	{ capability: 'instruction-file', without: "the Personal layer's rules load in the session report, under the harness's cap" },
	{ capability: 'path-rules', without: 'a path-scoped rule loads in every session, with its paths named after it' },
	{ capability: 'skills', without: 'a skill-form rule loads as a pointer line among the rules that load always' },
];

export const coreModule: ModuleDefinition = {
	name: CORE_MODULE,
	handlers: { 'session.start': sessionReport, 'prompt.submit': continueWord, 'compact.before': compactBefore, 'compact.after': compactAfter, 'section.close': taskListMapping },
	wakeOnly: { 'prompt.submit': true },
};
