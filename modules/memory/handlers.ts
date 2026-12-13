// The memory Module's code (ADR 0002, 0003): each layer's Root Hub at
// session start with the missed Cleanups and the idle Tasks, recall on the first prompt of a session with the prompt and
// the branch's Task (and on each prompt when a setting turns it on), the
// shadow log of each prompt's hits when a setting turns it on, and at
// Task close the copy of a Task Record that is still in `.kalfa/` into the Memory home, the steps of
// its Cleanup with the missed Cleanups it takes in and the upkeep of a layer
// over its budget, and the move of the records outside the Short-term window
// to the archive.
import { activeDays } from '../../src/core/active-days.ts';
import { type ContextPart, cutEnd } from '../../src/core/context-fit.ts';
import type { CoreEvent, HandlerResult, SessionStartSource } from '../../src/core/events.ts';
import { commitHome, layerChoiceOf, projectKey, scanLayer } from '../../src/core/memory/home.ts';
import { holdsHere, recordsHere } from '../../src/core/memory/on-machine.ts';
import { sessionContext, sessionLayers } from '../../src/core/memory/session-layers.ts';
import { type GateContext, type HandlerContext, type ModuleDefinition, moduleSettings } from '../../src/core/modules.ts';
import { ownOpenTask } from '../../src/core/own-task.ts';
import type { Project } from '../../src/core/project.ts';
import { memoryBudgets, type Settings } from '../../src/core/settings.ts';
import type { TaskRecord } from '../../src/core/task-record.ts';
import { changeStore, listRecords, readRecord, tasksLayer } from '../../src/core/task-store.ts';
import { cleanupSteps, machineToName, MISSED_PER_CLOSE, type MissedCleanup, rememberFindings, upkeepHere } from './cleanup.ts';
import { lint } from './lint.ts';
import { rootHubOf } from '../../src/core/memory/root-hub.ts';
import { type RootHubText, rootHubText } from './root-hubs.ts';
import { type Hit, hitLine, openIndex, type SearchIndex, type SearchOptions } from './search.ts';
import { type MemorySettings, memorySettings } from './settings.ts';
import { appendShadow, shadowEntry } from './shadow.ts';
import { idleTasks, lastWriteDay, missedCleanups, shortTermReport } from './short-term.ts';
import type { SourceScope } from './sources.ts';
import { archiveOutsideWindow, copyOf } from './window.ts';

const today = () => new Date().toLocaleDateString('sv-SE');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** A prompt shorter than this many words gives too little to search with. */
const PROMPT_MIN_WORDS = 3;
const PROMPT_MAX_CHARS = 600;
/**
 * The session starts after which the next prompt recalls: a new conversation,
 * or one the harness summarised. A resumed or forked one still holds its recall.
 */
const RECALL_SOURCES: ReadonlySet<SessionStartSource> = new Set(['startup', 'clear', 'compact']);

export const settingsOf = (context: GateContext): MemorySettings => moduleSettings(memoryModule, context.project, context.settings);

export const sourceScope = (project: Project | undefined, settings: MemorySettings, env: NodeJS.ProcessEnv): SourceScope => ({ project, env, archives: settings.archives });

/** The lint over the layers a session in `project` sees. */
export function lintHere(project: Project | undefined, coreSettings: Settings, settings: MemorySettings, env: NodeJS.ProcessEnv) {
	const scans = sessionLayers(env, project).map((layer) => ({ layer, scan: scanLayer(layer) }));
	return lint({ scans, budgets: memoryBudgets(coreSettings), ageLimits: settings['age-limits'], today: today(), here: holdsHere(env) });
}

/** What recall searches with for a Task: its goal and its last Next step. */
export function taskQuery(record: TaskRecord): string {
	const next = record.close?.get('Next') ?? record.sections.at(-1)?.parts.get('Next') ?? '';
	return `${record.header.goal}\n${next}`;
}

interface Part {
	context?: string;
	/** What of `context` can give way to the harness's cap. */
	gives?: ContextPart[];
	summary?: string;
	notice?: string;
}

/** One part of the session report; its failure is a notice, and the other parts still run. */
function attempt(name: string, run: () => Part): Part {
	try {
		return run();
	} catch (error) {
		return { notice: `kalfa: memory ${name}: ${(error as Error).message}` };
	}
}

/** The least a Root Hub keeps when it gives way: its heading, the first words and the line that says where the rest is. */
const ROOT_HUB_LEAST = 400;

/** Each layer's Root Hub, the Personal one first, cut at its limit; the Core left out these layers' index lines. */
function rootHubsPart(context: HandlerContext): Part {
	const limit = memoryBudgets(context.settings).rootHubChars;
	const here = holdsHere(context.env);
	const layers = sessionLayers(context.env, context.project).map((layer) => ({ layer, records: recordsHere(scanLayer(layer).records, here) }));
	const hubsWithin = (max: number) => layers.flatMap(({ layer, records }) => rootHubText(layer, records, max) ?? []);
	const textOf = (shown: readonly RootHubText[]) => shown.map((h) => h.text).join('\n\n');
	const hubs = hubsWithin(limit);
	if (!hubs.length) return {};
	const cut = hubs.filter((h) => h.cut);
	const text = textOf(hubs);
	const part: ContextPart = {
		kind: 'memory',
		text,
		what: plural(hubs.length, 'Root Hub'),
		show: hubs.map((h) => `kalfa memory show ${h.record.id} --layer ${layerChoiceOf(h.layer)}`).join(', '),
		shorten: (room) => textOf(hubsWithin(Math.min(limit, Math.max(ROOT_HUB_LEAST, Math.floor(room / hubs.length) - 2)))),
	};
	return {
		context: text,
		gives: [part],
		summary: `${plural(hubs.length, 'Root Hub')} (${hubs.map((h) => h.layer.label).join(', ')})`,
		notice: cut.length
			? cut.map((h) => `kalfa: memory: the Root Hub of ${h.layer.label} is ${h.chars} characters, over its limit of ${limit}; it loads cut (kalfa memory lint)`).join('\n')
			: undefined,
	};
}

/** The closed records that missed their Cleanup and the idle open Tasks of the repository. */
function shortTermPart(context: HandlerContext, settings: MemorySettings): Part {
	if (!context.project) return {};
	const root = context.project.root;
	const records = listRecords(root, context.env);
	const days = settings['idle-task-days'];
	return shortTermReport(missedCleanups(records), idleTasks(records, { activeDays: activeDays(root, context.env), days, lastWrite: lastWriteDay }), days);
}

function lintPart(context: HandlerContext, settings: MemorySettings): Part {
	const findings = lintHere(context.project, context.settings, settings, context.env);
	return findings.length ? { notice: `kalfa: memory lint: ${plural(findings.length, 'finding')} (kalfa memory lint)` } : {};
}

function sessionStart(event: CoreEvent, context: HandlerContext): HandlerResult | undefined {
	if (event.name !== 'session.start' || event.subagent) return undefined;
	const settings = settingsOf(context);
	const parts = [
		attempt('Root Hubs', () => rootHubsPart(context)),
		attempt('Short-term memory', () => shortTermPart(context, settings)),
		attempt('lint', () => lintPart(context, settings)),
	];
	const context_ = parts.map((p) => p.context).filter(Boolean).join('\n\n');
	const summary = parts.map((p) => p.summary).filter(Boolean).join(' · ');
	const notice = [summary ? `kalfa: memory: ${summary}` : undefined, ...parts.map((p) => p.notice)].filter(Boolean).join('\n');
	// The session start has no prompt to search with, so the first prompt recalls.
	const wake: HandlerResult['wake'] = RECALL_SOURCES.has(event.source) ? { event: 'prompt.submit' } : undefined;
	if (!context_ && !notice && !wake) return undefined;
	return { context: context_ || undefined, gives: parts.flatMap((p) => p.gives ?? []), notice: notice || undefined, ...(wake && { wake }) };
}

/** What separates the words of a prompt: the whitespace the shim's filter can see in the raw payload. */
const WORD_GAP = /[ \t\n\r]+/;

const wordCount = (prompt: string) => {
	const text = prompt.trim();
	return text ? text.split(WORD_GAP).length : 0;
};

/** What a prompt gives to search with: nothing for a slash command or a prompt of a word or two. */
export function promptWords(prompt: string): string {
	const text = prompt.trim();
	return text.startsWith('/') || wordCount(text) < PROMPT_MIN_WORDS ? '' : text.slice(0, PROMPT_MAX_CHARS);
}

// The shim's filter for `prompt.submit` (a POSIX extended regex over the raw
// JSON payload): a prompt `promptWords` keeps, at least three words and no
// slash first. In the payload a newline, tab or return is an escape, and `\\`
// and `\"` are one character each. It matches every prompt `promptWords`
// keeps; a prompt it matches in vain only starts Node.
const GAP = String.raw`( |\\[tnr])`;
const CHAR = String.raw`(\\.|[^"\\])`;
const WORD = String.raw`([^"\\ ]|\\[^tnr])`;
const FIRST = String.raw`([^"\\ /]|\\[^tnr])`;
export const SEARCHABLE_PROMPT = `"prompt"[[:space:]]*:[[:space:]]*"${GAP}*${FIRST}${CHAR}*${GAP}${WORD}${CHAR}*${GAP}${WORD}`;

/** The Root Hubs the session start loaded, as `<layer label> <id>`; a hit on one adds nothing. */
function rootHubKeys(project: Project | undefined, env: NodeJS.ProcessEnv): Set<string> {
	const here = holdsHere(env);
	return new Set(
		sessionLayers(env, project).flatMap((layer) => {
			const hub = rootHubOf(recordsHere(scanLayer(layer).records, here));
			return hub ? [`${layer.label} ${hub.id}`] : [];
		}),
	);
}

const searchNotice = (problems: readonly string[]) => (problems.length ? `kalfa: memory search left out: ${problems.join('; ')}` : undefined);

/** One prompt's search: its words, the branch's Task, what the session already holds, and the index, opened once on first use. A record of another machine is no hit of it: only `kalfa memory search` finds one. */
interface PromptScope {
	prompt: string;
	words: string;
	task?: TaskRecord;
	/** The Task's own record and the Root Hubs the session start loaded. */
	held: (hit: Hit) => boolean;
	index: () => SearchIndex;
	search: (query: string, limit: number, options?: SearchOptions) => Hit[];
}

function promptScope(prompt: string, context: HandlerContext, settings: MemorySettings): PromptScope {
	const task = context.project && ownOpenTask(context.project.root, context.env);
	const here = holdsHere(context.env);
	let hubs: Set<string> | undefined;
	let opened: SearchIndex | undefined;
	const index = () => (opened ??= openIndex(sourceScope(context.project, settings, context.env)));
	return {
		prompt,
		words: promptWords(prompt),
		task,
		held: (hit) =>
			(task !== undefined && hit.task === task.id) || (hit.record !== undefined && (hubs ??= rootHubKeys(context.project, context.env)).has(`${hit.record.layer} ${hit.record.id}`)),
		index,
		search: (query, limit, { keep = () => true, ...options } = {}) => index().search(query, limit, { ...options, keep: (hit) => here(hit) && keep(hit) }),
	};
}

/** What recall gives the prompt, and the hits it injected. */
interface Recall {
	result?: HandlerResult;
	injected: readonly Hit[];
}

const NO_RECALL: Recall = { injected: [] };

/** The hits as the context of a prompt; its last hits give way to the harness's cap. */
function recallContext(lead: string, hits: readonly Hit[]): Required<Pick<HandlerResult, 'context' | 'gives'>> {
	const context = [lead, ...hits.map(hitLine)].join('\n');
	const show = 'kalfa memory search "<words>"';
	return { context, gives: [{ kind: 'recall', text: context, what: 'the recall', show, shorten: (room) => cutEnd(context, room, show) }] };
}

/**
 * The first prompt of a session (the wake from the session start): one search
 * with the prompt and the branch's Task, the relevant hits only, without the
 * Task's own record and the Root Hubs the session already holds. A slash
 * command, or a short prompt on a branch without a Task, gives nothing to
 * search with and keeps the wake for the next prompt.
 */
function firstPromptRecall(scope: PromptScope, settings: MemorySettings): Recall {
	const { words, task } = scope;
	if (scope.prompt.trim().startsWith('/') || (!words && !task)) return { result: { wake: { event: 'prompt.submit' } }, injected: [] };
	const query = [words, ...(task ? [taskQuery(task)] : [])].filter(Boolean).join('\n');
	const hits = scope.search(query, settings['recall-hits'], { keep: (hit) => !scope.held(hit), relevantOnly: true });
	const problems = searchNotice(scope.index().problems);
	if (!hits.length) return { result: problems ? { notice: problems } : {}, injected: [] };
	return {
		result: {
			...recallContext(`Recall for this prompt${task ? ` and Task ${task.id}` : ''} (kalfa memory search "<words>" finds more; read a hit before you rely on it):`, hits),
			notice: [`kalfa: memory: recall ${plural(hits.length, 'hit')}`, problems].filter(Boolean).join('\n'),
		},
		injected: hits,
	};
}

/** Recall on each prompt, when the setting turns it on: the prompt alone. */
function promptRecall(scope: PromptScope, settings: MemorySettings): Recall {
	if (!scope.words) return NO_RECALL;
	const hits = scope.search(scope.words, settings['recall-hits']);
	if (!hits.length) return NO_RECALL;
	return { result: recallContext('Recall for this prompt (kalfa memory search; read a hit before you rely on it):', hits), injected: hits };
}

/**
 * The prompt's line in the shadow log: every hit of its own words, and what
 * recall injected. A prompt with no words to search and no recall writes none.
 * A failure is a notice; the prompt goes on.
 */
function writeShadow(scope: PromptScope, recall: Recall, first: boolean, session: string | undefined, context: HandlerContext): string | undefined {
	if (!scope.words && !recall.injected.length) return undefined;
	try {
		const at = new Date();
		const hits = scope.words ? scope.search(scope.words, Number.POSITIVE_INFINITY) : [];
		const project = context.project && projectKey(context.project.root);
		const entry = shadowEntry({ at, session, project, task: scope.task?.id, first, prompt: scope.prompt, words: wordCount(scope.prompt), hits, held: scope.held, injected: recall.injected });
		appendShadow(context.env, at, entry);
		return undefined;
	} catch (error) {
		return `kalfa: memory shadow log: ${(error as Error).message}`;
	}
}

function promptSubmit(event: CoreEvent, context: HandlerContext): HandlerResult | undefined {
	if (event.name !== 'prompt.submit' || event.subagent) return undefined;
	const settings = settingsOf(context);
	const scope = promptScope(event.prompt, context, settings);
	const first = Boolean(context.wake);
	const recall = first ? firstPromptRecall(scope, settings) : settings['recall-on-prompt'] ? promptRecall(scope, settings) : NO_RECALL;
	const problem = settings['shadow-log'] ? writeShadow(scope, recall, first, event.sessionId, context) : undefined;
	if (!problem) return recall.result;
	return { ...recall.result, notice: [recall.result?.notice, problem].filter(Boolean).join('\n') };
}

function taskClose(event: CoreEvent, context: HandlerContext): HandlerResult | undefined {
	if (event.name !== 'task.close' || !context.project) return undefined;
	const project = context.project;
	const { projectLayer, hostedLayer } = sessionContext(context.env, project);
	// A session in a project always has its layer.
	const layer = projectLayer!;
	const record = readRecord(project.root, event.task, context.env);
	if (!record) return undefined;
	const copied = copyRecord(project, record, context.env);
	const findings = rememberFindings(record);
	const missed: MissedCleanup[] = missedCleanups(listRecords(project.root, context.env))
		.filter((r) => r.id !== record.id)
		.map((r) => ({ id: r.id, closed: r.header.closed, findings: rememberFindings(r) }));
	const takenIn = missed.slice(0, MISSED_PER_CLOSE).map((m) => m.id);
	const upkeep = upkeepHere(project, context.settings, context.env);
	const notice = [
		`kalfa: memory: ${copied ? `${copied}; ` : ''}the Cleanup has ${plural(findings.length, 'finding')}`,
		...(takenIn.length ? [`kalfa: memory: the Cleanup takes in ${plural(takenIn.length, 'missed Cleanup')}: ${takenIn.join(', ')}`] : []),
		...(upkeep.length ? [`kalfa: memory: the Cleanup holds the upkeep of ${upkeep.map((u) => u.layer).join(', ')} (over budget)`] : []),
		...windowNotice(project, settingsOf(context)['window-days'], context.env),
	].join('\n');
	return { context: cleanupSteps({ id: record.id, key: layer.label, agent: hostedLayer?.agent, machine: machineToName(project, context.env) }, findings, upkeep, missed), notice };
}

/** Copies a closed Task Record that the checkout still has itself into the project's layer, and says so; a failure is only reported, since the Cleanup matters more and the move to the archive writes the record again. A record in the Memory home needs no copy. */
function copyRecord(project: Project, record: TaskRecord, env: NodeJS.ProcessEnv): string | undefined {
	try {
		return changeStore(project.root, env, ({ main, layer: own }) => {
			if (own) return undefined;
			const layer = tasksLayer(env, main);
			commitHome(layer.home, { write: [copyOf(record, layer)] }, `close task ${record.id} (${layer.label}): copy the record`);
			return 'Task Record copied to the Memory home';
		});
	} catch (error) {
		return `the Task Record is not copied to the Memory home; it stays in .kalfa until its move to the archive (${(error as Error).message})`;
	}
}

/** Moves the records outside the window to the archive; a failure keeps them and is only reported, since the close and its Cleanup matter more. */
function windowNotice(project: Project, days: number, env: NodeJS.ProcessEnv): string[] {
	try {
		const moved = archiveOutsideWindow(project, days, env);
		return moved.length ? [`kalfa: memory: ${plural(moved.length, 'closed Task Record')} left the Short-term window for the archive in the Memory home: ${moved.join(', ')}`] : [];
	} catch (error) {
		return [`kalfa: memory: the move to the archive failed, so the closed Task Records stay where they are: ${(error as Error).message}`];
	}
}

export const memoryModule = {
	name: 'memory',
	settings: memorySettings,
	// The first prompt's recall comes on a wake; recall on each prompt and the
	// shadow log need the shim on every prompt that has words to search.
	wakeOnly: {
		'prompt.submit': (context) => {
			const settings = settingsOf(context);
			return !settings['recall-on-prompt'] && !settings['shadow-log'];
		},
	},
	filters: { 'prompt.submit': SEARCHABLE_PROMPT },
	handlers: { 'session.start': sessionStart, 'prompt.submit': promptSubmit, 'task.close': taskClose },
} satisfies ModuleDefinition & { settings: typeof memorySettings };
