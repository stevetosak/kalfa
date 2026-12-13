// The meter Module's code: the context meter and the idle guard on every
// prompt and after every tool (guard.ts decides). The shim starts Node for it
// only from GUARD_FROM tokens of context, or for a /meter prompt, or on its
// wake after a Reset. In Auto mode a logical point from RESET_FROM starts the
// Reset (reset.ts) through the session's host (host.ts): a Section close with
// --switch, a Task close, or `kalfa meter reset`. The session then always goes
// on by itself (the host types the continue word, and the Core loads the
// Handoff); a Next that waits for the Operator is asked by the new session at
// once. A prompt or a compaction that comes before the /clear ends that Reset
// (claim.ts). At session start the agent is told the rule.
import { z } from 'zod';
import { ROLE_ENV, type Role } from '../../src/core/agents.ts';
import { isContinueWord } from '../../src/core/continue-word.ts';
import { isOperatorSession } from '../../src/core/delegation.ts';
import type { CoreEvent, HandlerResult } from '../../src/core/events.ts';
import { isNotification } from '../../src/core/notification.ts';
import { type HandlerContext, type ModuleDefinition, moduleSettings } from '../../src/core/modules.ts';
import { ownOpenTask } from '../../src/core/own-task.ts';
import type { Project } from '../../src/core/project.ts';
import { readRecord } from '../../src/core/task-store.ts';
import type { UsageSource } from '../../src/core/usage.ts';
import { handoffPart } from '../../src/modules/parts.ts';
import { COMPACT_AT, GUARD_FROM, RESET_FROM } from './budget.ts';
import { claimReset, endClaimOf } from './claim.ts';
import { AUTO_START, autoOn, decide, type Verdict } from './guard.ts';
import { type HostSession, hostOf } from './host.ts';
import { type HandoffMark, logReset, type ResetJob, type ResetTrigger, type SpawnWaiter, spawnWaiter, takeHandoff } from './reset.ts';
import { readState, stateDir, writeState } from './state.ts';

const settings = z.strictObject({
	/** The compact point in tokens; the meter does not run below GUARD_FROM. */
	'compact-at': z.number().int().min(GUARD_FROM).default(COMPACT_AT),
	/** Auto mode in every session that a session host runs, unless /meter on|off ends it for one session. */
	auto: z.boolean().default(false),
});

/** What the Operator can do instead of writing the whole context again. */
export function freshStart(project: Project | undefined, env: NodeJS.ProcessEnv): string {
	const record = project && ownOpenTask(project.root, env);
	if (record) return `Task ${record.id} is open: record the Section with \`kalfa section close\`, then /clear shows its brief and \"continue\" loads its Handoff in a fresh, small session.`;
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
		fresh: () => freshStart(context.project, context.env),
		withOperator: () => isOperatorSession(context),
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
	const record = readRecord(repo, task, context.env);
	if (!record) return undefined;
	const state = record.header.status === 'open' ? 'open' : 'closed';
	const handoff = handoffPart(record, repo, context.env);
	return {
		context: `Auto mode reset this session at a logical point of Task ${task} (${state}); its record, with the question or report the Operator may answer in Next (${handoff.show}):\n\n${handoff.text}`,
		gives: [handoff],
		notice: `kalfa: Handoff of Task ${task} loaded`,
	};
}

/** The conversation goes on past the point of a Reset that still waits, so that Reset ends. */
function endReset(event: CoreEvent, context: HandlerContext): void {
	const host = event.subagent ? undefined : hostOf(context.env);
	if (host && event.sessionId) endClaimOf(stateDir(context.env), host, event.sessionId);
}

/**
 * Every prompt: the Handoff after a Reset, else the meter and the idle guard. One that begins a turn ends the Reset
 * that waits; a notification does not, since it is the agent's own work, which a Reset waits for.
 */
function promptSubmit(event: CoreEvent, context: HandlerContext): HandlerResult | undefined {
	const result = afterReset(event, context) ?? meter(event, context);
	if (event.name === 'prompt.submit' && !result?.block && !isNotification(event.prompt)) endReset(event, context);
	return result;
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
	trigger: ResetTrigger;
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
	const claim = claimReset(dir, host, point.sessionId, deps.now());
	if (!claim) return { refused: 'pending' };
	const job: ResetJob = { ...host, session: point.sessionId, claim, repo: point.project?.root ?? point.cwd, task: point.task, model: last.model, context: last.context, trigger: point.trigger };
	deps.spawn(job, dir);
	return { job };
}

const pointOf = (event: CoreEvent, context: HandlerContext, task: string, trigger: ResetTrigger): ResetPoint => ({
	env: context.env,
	settings: context.settings,
	project: context.project,
	usage: context.usage,
	sessionId: event.sessionId,
	transcript: event.transcript,
	cwd: event.cwd,
	task,
	trigger,
});

/** What the agent does before a Reset: the new session goes on from the Next, so a question for the Operator goes there, not into this turn's report. */
const GOES_ON = 'The Next part must name the next work, or the question or yes the Operator must give, because the new session goes on from it and asks that at once. Stop the monitors and background tasks you started, report in a few lines, and end your turn; start no new work and ask the Operator nothing in this turn: the /clear hides it.';

/** Auto mode at a Section close: --switch starts the Reset from RESET_FROM; a close without --switch is a keep. */
export function sectionClose(event: CoreEvent, context: HandlerContext, deps: ResetDeps): HandlerResult | undefined {
	if (event.name !== 'section.close' || event.subagent) return undefined;
	if (!event.switch) {
		// No Reset: logged from RESET_FROM in Auto mode, so the usage report can weigh what followed.
		const host = hostOf(context.env);
		const last = event.transcript && context.usage?.lastRequest(event.transcript);
		if (host && event.sessionId && last && last.context >= RESET_FROM && autoOn(readState(stateDir(context.env), event.sessionId), settingsOf(context).auto, true)) {
			logReset(stateDir(context.env), { at: deps.now(), kind: 'keep', repo: context.project?.root ?? event.cwd, task: event.task, model: last.model, context: last.context, from: event.sessionId });
		}
		return undefined;
	}
	const { refused } = startReset(pointOf(event, context, event.task, 'switch'), deps);
	switch (refused) {
		case undefined:
			return { context: `Auto mode: this session resets when your turn ends: /clear, then the host types "continue", which loads the Task's Handoff. ${GOES_ON}` };
		case 'pending':
			return { context: 'Auto mode: a Reset of this session already waits for your turn to end.' };
		case 'no-host':
			return { context: 'Auto mode is on, but no session host (booster or Herdr) runs this session, so it cannot reset itself. Go on; Claude Code compacts when it needs to. Do not ask the Operator to compact.' };
		default:
			return undefined;
	}
}

/** The roles whose session does one Task and ends with it. */
const ONE_TASK_ROLES: ReadonlySet<string | undefined> = new Set<Role>(['worker', 'orchestrator']);

/** Auto mode at a Task close: the Reset follows the Cleanup, when the turn ends; the session then goes on. */
export function taskClose(event: CoreEvent, context: HandlerContext, deps: ResetDeps): HandlerResult | undefined {
	if (event.name !== 'task.close' || event.subagent) return undefined;
	// The Task of a worker or an orchestrator is its whole work: no next work to go on with, and the requests Module closes the session when it is done.
	if (ONE_TASK_ROLES.has(context.env[ROLE_ENV])) return undefined;
	const { refused } = startReset(pointOf(event, context, event.task, 'task'), deps);
	if (refused) return undefined;
	return { context: `Auto mode: after the Cleanup, when your turn ends, this session resets (/clear), and the host types "continue", which loads this Task's record; the new session goes on with the work its Next names (the next Task of the Plan). ${GOES_ON}` };
}

/** Where the Reset came from, in the notice: a Section switch is no Task close. */
const POINT_NAMES: Record<ResetTrigger, (task: string) => string> = {
	task: (task) => `after Task ${task} closed`,
	switch: (task) => `at a Section close of Task ${task} (the work moved on)`,
	command: (task) => (task ? `at a break in Task ${task}` : 'at a break'),
};

/** The notice after a Reset: where it came from, and that the session goes on. */
const resetNotice = (mark: HandoffMark): string => `kalfa: Auto mode reset this session ${POINT_NAMES[mark.trigger](mark.task)}; it goes on by itself.`;

/** Auto mode at session start: the agent learns the rule once; after a Reset the first prompt brings the Handoff. */
function sessionStart(event: CoreEvent, context: HandlerContext, now = Date.now()): HandlerResult | undefined {
	if (event.name !== 'session.start' || event.subagent) return undefined;
	if (event.source === 'compact') endReset(event, context);
	const host = hostOf(context.env);
	if (!host) return undefined;
	const dir = stateDir(context.env);
	const mark = event.source === 'clear' ? takeHandoff(dir, host.host, host.id, now) : undefined;
	const state = event.sessionId ? readState(dir, event.sessionId) : { level: 0 };
	const rule = autoOn(state, settingsOf(context).auto, true) ? AUTO_START : undefined;
	if (!mark) return rule ? { context: rule } : undefined;
	return {
		context: rule,
		notice: resetNotice(mark),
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
			'prompt.submit': (event, context) => promptSubmit(event, context),
			'tool.after': (event, context) => meter(event, context),
			'section.close': (event, context) => sectionClose(event, context, deps),
			'task.close': (event, context) => taskClose(event, context, deps),
		},
	} satisfies ModuleDefinition & { settings: typeof settings };
}

export const meterModule = meterModuleWith({ spawn: spawnWaiter, now: () => Date.now() });
