// The meter Module's code: the context meter and the idle guard on every
// prompt and after every tool (guard.ts decides). The shim starts Node for it
// only from GUARD_FROM tokens of context, or for a /meter prompt, or on its
// wake after a Reset. In Auto mode a logical point from RESET_FROM starts the
// Reset (reset.ts) through the session's host (host.ts): a Section close with
// --switch or --go-on, a Task close, or `kalfa meter reset`. The new
// session's first prompt then brings the Task's Handoff. At session start the
// agent is told the rule.
import { z } from 'zod';
import { isContinueWord } from '../../src/core/continue-word.ts';
import type { CoreEvent, HandlerResult } from '../../src/core/events.ts';
import { currentBranch } from '../../src/core/git.ts';
import { type HandlerContext, type ModuleDefinition, moduleSettings } from '../../src/core/modules.ts';
import type { Project } from '../../src/core/project.ts';
import { handoffView, readRecord, taskIdOf } from '../../src/core/task-record.ts';
import type { UsageSource } from '../../src/core/usage.ts';
import { COMPACT_AT, GUARD_FROM, RESET_FROM } from './budget.ts';
import { AUTO_START, autoOn, decide, type Verdict } from './guard.ts';
import { type HostSession, hostOf } from './host.ts';
import { claimPending, logReset, type ResetJob, type SpawnWaiter, spawnWaiter, takeHandoff } from './reset.ts';
import { readState, stateDir, writeState } from './state.ts';

const settings = z.strictObject({
	/** The compact point in tokens; the meter does not run below GUARD_FROM. */
	'compact-at': z.number().int().min(GUARD_FROM).default(COMPACT_AT),
	/** Auto mode in every session that a session host runs, unless /meter on|off ends it for one session. */
	auto: z.boolean().default(false),
});

/** What the Operator can do instead of writing the whole context again. */
export function freshStart(project: Project | undefined): string {
	const branch = project && currentBranch(project.root);
	const record = branch ? readRecord(project.root, taskIdOf(branch)) : undefined;
	if (record?.header.status === 'open') return `Task ${record.id} is open: record the Section with \`kalfa section close\`, then /clear shows its brief and \"continue\" loads its Handoff in a fresh, small session.`;
	return '/clear starts a fresh, small session.';
}

function toResult(verdict: Verdict): HandlerResult | undefined {
	switch (verdict.action) {
		case 'block':
			return { block: verdict.reason, quiet: verdict.quiet };
		case 'stop':
			return { stop: verdict.reason };
		case 'allow':
			return verdict.note ? { context: verdict.note } : undefined;
	}
}

const settingsOf = (context: Pick<HandlerContext, 'project' | 'settings'>) => moduleSettings(meterModule, context.project, context.settings);
const compactPointOf = (context: HandlerContext) => settingsOf(context)['compact-at'];

function meter(event: CoreEvent, context: HandlerContext, now = Date.now()): HandlerResult | undefined {
	if (event.name !== 'prompt.submit' && event.name !== 'tool.after') return undefined;
	if (event.subagent || !event.sessionId || !event.transcript || !context.usage) return undefined;
	const last = context.usage.lastRequest(event.transcript);
	if (!last) return undefined;
	const dir = stateDir(context.env);
	const before = readState(dir, event.sessionId);
	const { verdict, state } = decide({
		event: event.name === 'prompt.submit' ? 'prompt' : 'tool',
		prompt: event.name === 'prompt.submit' ? event.prompt : undefined,
		tool: event.name === 'tool.after' ? event.tool : undefined,
		durationMs: event.name === 'tool.after' ? event.durationMs : undefined,
		last,
		now,
		state: before,
		compactAt: compactPointOf(context),
		fresh: () => freshStart(context.project),
		host: !!hostOf(context.env),
		autoDefault: settingsOf(context).auto,
	});
	if (JSON.stringify(state) !== JSON.stringify(before)) writeState(dir, event.sessionId, state);
	return toResult(verdict);
}

/** The first prompt after a Reset (the meter's wake): the Task's Handoff, unless a continue word already brings it (the Core). */
function afterReset(event: CoreEvent, context: HandlerContext): HandlerResult | undefined {
	const task = context.wake?.task;
	const repo = context.wake?.repo;
	if (event.name !== 'prompt.submit' || !task || !repo || isContinueWord(event.prompt)) return undefined;
	const record = readRecord(repo, task);
	if (!record) return undefined;
	const state = record.header.status === 'open' ? 'open' : 'closed';
	return {
		context: `Auto mode reset this session at a logical point of Task ${task} (${state}); its record, with the question or report the Operator may answer in Next (kalfa task show --handoff):\n\n${handoffView(record)}`,
		notice: `kalfa: Handoff of Task ${task} loaded`,
	};
}

export interface ResetDeps {
	spawn: SpawnWaiter;
	now: () => number;
}

/** Where a Reset happens: the session, its host, and the size it carries. */
export interface ResetPoint {
	env: NodeJS.ProcessEnv;
	settings: HandlerContext['settings'];
	project: Project | undefined;
	usage: UsageSource | undefined;
	sessionId: string | undefined;
	transcript: string | undefined;
	cwd: string;
	task: string;
	trigger: ResetJob['trigger'];
	goOn: boolean;
}

/** Why a Reset did not start, for the one who asked; `undefined` when it did. */
export type ResetRefusal = 'auto-off' | 'no-host' | 'small' | 'pending' | 'no-session';

/** Starts the Reset of the session at a logical point: one waiter per session, from RESET_FROM, in Auto mode with a host. */
export function startReset(point: ResetPoint, deps: ResetDeps): { job?: ResetJob; refused?: ResetRefusal } {
	if (!point.sessionId || !point.transcript || !point.usage) return { refused: 'no-session' };
	const host: HostSession | undefined = hostOf(point.env);
	const dir = stateDir(point.env);
	if (!autoOn(readState(dir, point.sessionId), settingsOf(point).auto, true)) return { refused: 'auto-off' };
	if (!host) return { refused: 'no-host' };
	const last = point.usage.lastRequest(point.transcript);
	if (!last || last.context < RESET_FROM) return { refused: 'small' };
	const job: ResetJob = { host: host.host, id: host.id, session: point.sessionId, repo: point.project?.root ?? point.cwd, task: point.task, model: last.model, context: last.context, trigger: point.trigger, goOn: point.goOn };
	if (!claimPending(dir, host.host, host.id, deps.now())) return { refused: 'pending' };
	deps.spawn(job, dir);
	return { job };
}

const pointOf = (event: CoreEvent, context: HandlerContext, task: string, trigger: ResetJob['trigger'], goOn: boolean): ResetPoint => ({
	env: context.env,
	settings: context.settings,
	project: context.project,
	usage: context.usage,
	sessionId: event.sessionId,
	transcript: event.transcript,
	cwd: event.cwd,
	task,
	trigger,
	goOn,
});

const WAITS = 'Finish the Operator\'s request as usual; if you end with a question or a report the Operator must answer, it must be in the Next part. Ask the Operator nothing about the Reset.';

/** Auto mode at a Section close: --switch or --go-on starts the Reset from RESET_FROM; a close without them is a keep. */
export function sectionClose(event: CoreEvent, context: HandlerContext, deps: ResetDeps): HandlerResult | undefined {
	if (event.name !== 'section.close' || event.subagent) return undefined;
	const goOn = !!event.goOn;
	if (!event.switch && !goOn) {
		// No Reset: logged from RESET_FROM in Auto mode, so the usage report can weigh what followed.
		const host = hostOf(context.env);
		const last = event.transcript && context.usage?.lastRequest(event.transcript);
		if (host && event.sessionId && last && last.context >= RESET_FROM && autoOn(readState(stateDir(context.env), event.sessionId), settingsOf(context).auto, true)) {
			logReset(stateDir(context.env), { at: deps.now(), kind: 'keep', repo: context.project?.root ?? event.cwd, task: event.task, model: last.model, context: last.context, from: event.sessionId });
		}
		return undefined;
	}
	const { refused } = startReset(pointOf(event, context, event.task, 'switch', goOn), deps);
	switch (refused) {
		case undefined:
			return goOn
				? { context: 'Auto mode: this session resets when your turn ends: /clear, then "continue" loads the Task\'s Handoff. Stop the monitors and background tasks you started, then end your turn now; start no new work and ask the Operator nothing.' }
				: { context: `Auto mode: this session resets (/clear) when your turn ends, and the Operator's next prompt loads the Task's Handoff. ${WAITS}` };
		case 'pending':
			return { context: 'Auto mode: a Reset of this session already waits for your turn to end.' };
		case 'no-host':
			return { context: 'Auto mode is on, but no session host (booster or Herdr) runs this session, so it cannot reset itself. Go on; Claude Code compacts when it needs to. Do not ask the Operator to compact.' };
		default:
			return undefined;
	}
}

/** Auto mode at a Task close: the Reset follows the Cleanup, when the turn ends; the session then waits for the Operator. */
export function taskClose(event: CoreEvent, context: HandlerContext, deps: ResetDeps): HandlerResult | undefined {
	if (event.name !== 'task.close' || event.subagent) return undefined;
	const { refused } = startReset(pointOf(event, context, event.task, 'task', false), deps);
	if (refused) return undefined;
	return { context: `Auto mode: after the Cleanup, when your turn ends, this session resets (/clear), and the Operator's next prompt loads this Task's record. ${WAITS}` };
}

/** Auto mode at session start: the agent learns the rule once; after a Reset the first prompt brings the Handoff. */
function sessionStart(event: CoreEvent, context: HandlerContext, now = Date.now()): HandlerResult | undefined {
	if (event.name !== 'session.start' || event.subagent) return undefined;
	const host = hostOf(context.env);
	if (!host) return undefined;
	const dir = stateDir(context.env);
	const mark = event.source === 'clear' ? takeHandoff(dir, host.host, host.id, now) : undefined;
	const state = event.sessionId ? readState(dir, event.sessionId) : { level: 0 };
	const rule = autoOn(state, settingsOf(context).auto, true) ? AUTO_START : undefined;
	if (!mark) return rule ? { context: rule } : undefined;
	return {
		context: rule,
		notice: `kalfa: Auto mode reset this session after Task ${mark.task}; your next prompt brings its Handoff.`,
		wake: { event: 'prompt.submit', data: { task: mark.task, repo: mark.repo } },
	};
}

export function meterModuleWith(deps: ResetDeps) {
	return {
		name: 'meter',
		settings,
		filters: { 'prompt.submit': '"prompt"[[:space:]]*:[[:space:]]*"[[:space:]]*/meter([[:space:]]|")' },
		minContext: { 'prompt.submit': GUARD_FROM, 'tool.after': GUARD_FROM },
		handlers: {
			'session.start': (event, context) => sessionStart(event, context),
			'prompt.submit': (event, context) => afterReset(event, context) ?? meter(event, context),
			'tool.after': (event, context) => meter(event, context),
			'section.close': (event, context) => sectionClose(event, context, deps),
			'task.close': (event, context) => taskClose(event, context, deps),
		},
	} satisfies ModuleDefinition & { settings: typeof settings };
}

export const meterModule = meterModuleWith({ spawn: spawnWaiter, now: () => Date.now() });
