// The Core's own handlers: the refusal of the Operator's commands in an agent's
// shell (operators-commands.ts), and the session report. That puts together what each
// session has to know before its first step, in one order, and takes the parts
// on the work (Plans, Tasks, the Recap) from the core Module planner
// (modules/planner/session-report.ts): how much of the memory loads follows from
// the room that those parts leave.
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
import { markActiveDay } from '../core/active-days.ts';
import { homeProblems, type Layer, type LayerScan, scanLayer } from '../core/memory/home.ts';
import { twoHomes } from '../core/memory/homes.ts';
import { holdsHere, recordsHere } from '../core/memory/on-machine.ts';
import { sessionContext } from '../core/memory/session-layers.ts';
import { isLeftBehind, isPersonalLeftBehind, PERSONAL_LEFT_BEHIND } from '../core/memory/share.ts';
import { sessionAgentLine } from '../core/agents.ts';
import type { SyncView } from '../core/home-sync.ts';
import { rootHubOf } from '../core/memory/root-hub.ts';
import { budgetOf, type LayerView, layerView, overBudgetNotice, renderLayer } from '../core/memory/standing.ts';
import { readUsage } from '../core/memory/usage.ts';
import { type Packs, packsOf, ruleNews } from '../core/rules/news.ts';
import { type RuleLayouts, sessionRules } from '../core/rules/session.ts';
import { thisMachine } from '../core/machine-name.ts';
import { type MemoryBudgets, memoryBudgets, type Settings } from '../core/settings.ts';
import type { CoreEvent } from '../core/events.ts';
import type { ModuleManifest } from '../core/module-source.ts';
import { CORE_MODULE, type Handler, type HandlerContext, type ModuleDefinition } from '../core/modules.ts';
import type { Project } from '../core/project.ts';
import { workReport } from '../../modules/planner/session-report.ts';
import { OPERATORS_COMMANDS_FILTER, refuseOperatorsCommands } from './operators-commands.ts';
import { givingEnd, givingList, plural, type ReportPart } from './report-part.ts';

/**
 * Characters of the hook's context the session report leaves for the other
 * Modules (recall, the missed Cleanups and idle Tasks, the deferred items'
 * count, the meter's Auto mode line). Measured in kalfa on 2026-11-22: 1,987, of which Task recall
 * (5 hits) took 1,547.
 */
const OTHER_MODULES_ROOM = 2500;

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
	const { recap, parts: work } = project ? workReport(project, settings, event, env, synced?.view.code) : { parts: [] };
	const lead = recap ? [recap] : [];
	const used = [...lead, agent, placed, sync, machine, rules, ...work].reduce((sum, part) => sum + (part.context ? part.context.length + 2 : 0), 0);
	const memory = memoryReport(project, settings, env, layers, contextCap === undefined ? undefined : contextCap - OTHER_MODULES_ROOM - used);
	const parts = [...lead, agent, placed, sync, machine, rules, memory, ...work];
	const text = parts.map((p) => p.context).filter(Boolean).join('\n\n');
	const summary = parts.map((p) => p.summary).filter(Boolean).join(' · ');
	const notice = [summary ? `kalfa: ${summary}` : undefined, ...parts.map((p) => p.notice)].filter(Boolean).join('\n');
	if (!text && !notice) return undefined;
	return { context: text || undefined, gives: parts.flatMap((p) => p.gives ?? []), notice: notice || undefined };
};

/** What the Core does on a harness without each Capability; `kalfa setup doctor` lists it like a Module's `needs`. */
export const coreNeeds: ModuleManifest['needs'] = [
	{ capability: 'context-injection', without: 'no session report; the agent runs kalfa agents list and kalfa memory list itself' },
	{ capability: 'instruction-file', without: "the Personal layer's rules load in the session report, under the harness's cap" },
	{ capability: 'path-rules', without: 'a path-scoped rule loads in every session, with its paths named after it' },
	{ capability: 'skills', without: 'a skill-form rule loads as a pointer line among the rules that load always' },
];

export const coreModule: ModuleDefinition = {
	name: CORE_MODULE,
	kind: 'core',
	// Built into the shim, as those of the core Modules.
	filters: { 'command.before': OPERATORS_COMMANDS_FILTER },
	failClosed: ['command.before'],
	handlers: { 'session.start': sessionReport, 'command.before': refuseOperatorsCommands },
};
