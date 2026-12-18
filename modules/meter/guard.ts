// The meter's decisions, kept apart from the harness and the disk so tests
// reach every branch. Every request sends the whole context again, so a
// request costs more the longer a session runs, and a compact brings it down
// again. After an hour without a request the prompt cache has expired, and the
// next request writes the whole context again. Measured on 2026-10-04: a
// request at 400k tokens cost about five times one at 65k, and stale Monitor
// expiry notices woke a 391k session for $3.13 (API-equivalent).
//   Meter: from the compact point, then from the compact point plus
//   COMPACT_NOW_AFTER and every REPEAT_EVERY tokens after it, the agent is told
//   the size and to keep the Task Record current; it never asks the Operator to
//   compact (Operator, 2026-12-04). `/meter off|on|<N>k` sets it for one
//   session; the meter answers it itself, so the prompt never reaches the model.
//   Auto mode (the `auto` setting or `/meter auto`, only in a session host,
//   host.ts): no token count triggers anything. From RESET_FROM a logical
//   point resets the session when its turn ends (reset.ts): a Section close
//   with --switch, a Task close, `kalfa meter reset`; so the work, not the
//   size, decides. The session always goes on by itself after it, and asks at
//   once when the Next waits for the Operator. From LARGE_AT the agent gets a
//   note, nothing more.
//   Idle guard: after IDLE_MS without a request, from GUARD_FROM tokens,
//   nothing writes the context again unasked: a typed prompt is held once; a
//   Monitor expiry notice is dropped; a tool result that waited on the
//   Operator ends the turn before the request. Some prompts pass: one kalfa
//   types for another session (a request's nudge, the result of work that
//   ended, a worker's first prompt), since with no one there to send it again a
//   held one is lost and its thread stands still; notifications, scheduled
//   prompts and slash commands. The Operator's own words pass, a prompt and a
//   late answer or approval, in a session that waits for them (hearsOperator in
//   src/core/delegation.ts): one they talk to, and since 2026-12-14 a worker
//   and an orchestrator, which ask them in their own session. So the hold and
//   the stop are for request sessions, for free folders and for sessions
//   outside booster. A result that waits in a session comes with a prompt that
//   passes, so a held one does not use it up. A prompt that passes begins a
//   turn, and a wait counts from it: the first tools of the turn can end before
//   the transcript holds its request, and the last request there is then the
//   one from before the pause.
// The prompt and tool names below are Claude Code's; another harness adds its own.
import { isAgentPrompt } from '../../src/core/agent-host.ts';
import { isNotification } from '../../src/core/notification.ts';
import type { LastRequest } from '../../src/core/usage.ts';
import { COMPACT_NOW_AFTER, GUARD_FROM, IDLE_MS, LARGE_AT, LARGE_EVERY, REPEAT_EVERY, RESET_FROM } from './budget.ts';
import { rewriteCost } from './pricing.ts';

/** Tools whose run time is the Operator's answer, not work. */
const OPERATOR_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

export interface MeterState {
	/** The meter level the agent was last told about. */
	level: number;
	/** The `at` of the last request when the idle guard last stopped something; the Operator has seen it. */
	guardedFor?: number;
	/** When the last prompt that passed was submitted: the session works since then, also while the transcript does not show it yet. */
	promptAt?: number;
	/** This session's compact point, set by /meter: tokens, or null when the meter is off. Unset is the project's. */
	compactAt?: number | null;
	/** Auto mode for this session, set by /meter or `kalfa meter auto`; unset is the `auto` setting. */
	auto?: boolean;
}

/**
 * 0 below the compact point, 1 up to COMPACT_NOW_AFTER past it, then one more
 * per REPEAT_EVERY; null (the meter is off) is always 0.
 */
export function meterLevel(context: number, compactAt: number | null): number {
	if (compactAt === null || context < compactAt) return 0;
	const now = compactAt + COMPACT_NOW_AFTER;
	if (context < now) return 1;
	return 2 + Math.floor((context - now) / REPEAT_EVERY);
}

const k = (tokens: number) => `${Math.round(tokens / 1000)}k`;

/** Auto mode's level: 0 below LARGE_AT, then one more per LARGE_EVERY. */
export function largeLevel(context: number): number {
	return context < LARGE_AT ? 0 : 1 + Math.floor((context - LARGE_AT) / LARGE_EVERY);
}

/** What Auto mode does, for the agent: at session start and in the note at a large context. */
export const AUTO_RULE = `Close a Section (\`kalfa planner section close\`) at each logical end, with what the next work needs in Found and Next. Where the work moves to another subject or part, pass \`--switch\`: from ${k(RESET_FROM)} this session then resets (/clear) when your turn ends, without the Operator, and goes on by itself from the Next; a Task close resets it the same way, and \`kalfa meter reset\` at another break. When the next step waits for the Operator (a question, a yes, a test), write it in the Next: the new session asks it at once. Never ask the Operator to compact.`;

/** The rule in one short line for session start, where every character counts against the harness's hook cap. */
export const AUTO_START = `Auto mode (kalfa meter): close a Section at each logical end; from ${k(RESET_FROM)}, \`--switch\` (the work moves on) or a Task close resets this session when your turn ends, and it goes on by itself from the Next, asking at once what waits for the Operator. Never ask the Operator to compact.`;

/** Auto mode's note at a large context: the size, and the rule; nothing resets. */
export function largeNote(context: number): string {
	return `Context: ${k(context)} tokens (Auto mode). A large context is fine while the work needs its details. ${AUTO_RULE}`;
}

/** The note at a new level, outside Auto mode: the size, and to keep the Task Record current. */
export function meterNote(context: number, level: number, compactAt: number): string {
	if (level === 1) {
		return `Context: ${k(context)} tokens (compact point ${k(compactAt)}). Every request re-sends all of it. Close a Section at each logical end (\`kalfa planner section close\` if a Task is open), with what the next work needs in Found and Next. The Operator compacts when they choose: do not ask them to. Do not hand off.`;
	}
	return `Context: ${k(context)} tokens, past the compact point. Keep the Task Record current: close a Section at the next logical end. Do not ask the Operator to compact. Do not hand off.`;
}

/** The /meter prompt: `off`, `on`, `auto`, `<N>k`, or nothing to show the setting. */
const METER = /^\/meter(?:\s+(\S+))?\s*$/;

/**
 * The setting a /meter prompt asks for; `undefined` when the prompt is not
 * /meter. `on` is the project's compact point; `auto` keeps the compact
 * point; `off` and `on` end Auto mode, a compact point keeps it (`auto` unset).
 */
export function parseMeter(prompt: string, projectCompactAt: number): { compactAt?: number | null; auto?: boolean; show?: true; error?: string } | undefined {
	const m = METER.exec(prompt.trim());
	if (!m) return undefined;
	const arg = m[1]?.toLowerCase();
	if (arg === undefined) return { show: true };
	if (arg === 'off') return { compactAt: null, auto: false };
	if (arg === 'on') return { compactAt: projectCompactAt, auto: false };
	if (arg === 'auto') return { auto: true };
	const n = /^(\d+)k$/.exec(arg);
	if (!n) return { error: `/meter takes off, on, auto, or a compact point such as 300k; not "${m[1]}".` };
	const tokens = Number(n[1]) * 1000;
	if (tokens < GUARD_FROM) return { error: `/meter: the compact point is ${k(GUARD_FROM)} or more; below it the meter does not run.` };
	return { compactAt: tokens };
}

function meterSetting(compactAt: number | null, auto?: boolean): string {
	if (auto) return `Auto mode for this session: from ${k(RESET_FROM)} a Section close where the agent marks a work switch, a Task close or \`kalfa meter reset\` resets it (/clear) when its turn ends, without you, and your next prompt loads the Task's Handoff; no token count resets it, and from ${k(LARGE_AT)} the agent gets a note. /meter on or off ends Auto mode`;
	if (compactAt === null) return 'off for this session: no context notes to the agent. The idle guard stays on';
	return `compact point ${k(compactAt)} for this session, then a note to the agent every ${k(REPEAT_EVERY)} from ${k(compactAt + COMPACT_NOW_AFTER)}`;
}

function idleText(ms: number): string {
	const minutes = Math.round(ms / 60_000);
	return minutes < 120 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** True when every event in a task notification is a Monitor expiry notice. */
export function onlyMonitorExpiry(prompt: string): boolean {
	if (!isNotification(prompt)) return false;
	const events = [...prompt.matchAll(/<event>([\s\S]*?)<\/event>/g)].map((m) => m[1]!.trim());
	return events.length > 0 && events.every((e) => e.startsWith('[Monitor expired after'));
}

export interface GuardInput {
	event: 'prompt' | 'tool';
	prompt?: string;
	tool?: string;
	durationMs?: number;
	last: LastRequest;
	now: number;
	state: MeterState;
	/** The compact point of the project, when /meter did not move it. */
	compactAt: number;
	/** What the Operator can do instead of going on here; read only when the idle guard speaks. */
	fresh: () => string;
	/** This session waits for the Operator's words, so their prompt is not held and their late answer ends no turn; read only when the idle guard would do one of them. */
	withOperator: () => boolean;
	/** The session runs in a session host (booster, Herdr), so Auto mode can type its Reset. */
	host?: boolean;
	/** The `auto` setting: Auto mode for a session that /meter did not set. */
	autoDefault?: boolean;
}

/** Auto mode is on: the session's own choice, else the setting; only in a session host, which types the Reset. */
export const autoOn = (state: MeterState, autoDefault: boolean | undefined, host: boolean | undefined): boolean => !!host && (state.auto ?? autoDefault ?? false);

export type Verdict = { action: 'allow'; note?: string } | { action: 'block'; reason: string; quiet: boolean } | { action: 'stop'; reason: string };

/** How long the Operator kept the session waiting before this event, or 0 when it was work. */
function operatorWait(input: GuardInput): number {
	const sinceWork = input.now - Math.max(input.last.at, input.state.promptAt ?? 0);
	if (input.event === 'prompt') return sinceWork;
	if (OPERATOR_TOOLS.has(input.tool ?? '')) return sinceWork;
	// The run time leaves out the approval prompt: what remains is the wait for approval.
	return input.durationMs === undefined ? 0 : sinceWork - input.durationMs;
}

/** Notifications, scheduled prompts, slash commands and the prompts of other sessions: work, or asked for. */
const isWorkPrompt = (prompt: string): boolean => prompt.startsWith('<') || prompt.startsWith('/') || isAgentPrompt(prompt);

/** The idle guard's decision, or undefined when it does not apply. */
function idleVerdict(input: GuardInput): Verdict | undefined {
	const { last, state } = input;
	const wait = operatorWait(input);
	if (wait < IDLE_MS || last.context < GUARD_FROM) return undefined;
	const cost = `${k(last.context)} tokens of context again (about $${rewriteCost(last.model, last.context, last.ttl).toFixed(2)}, API-equivalent)`;
	const idle = idleText(wait);
	const prompt = input.prompt?.trimStart() ?? '';

	if (input.event === 'prompt' && onlyMonitorExpiry(prompt)) {
		return { action: 'block', quiet: true, reason: `Dropped a Monitor expiry notice: this session was idle ${idle}, and a reply would write ${cost}. Nothing waits on that watch.` };
	}
	if (state.guardedFor === last.at) return undefined;
	if ((input.event === 'prompt' && isWorkPrompt(prompt)) || input.withOperator()) return undefined;

	if (input.event === 'prompt') {
		return { action: 'block', quiet: false, reason: `Not sent. This session was idle ${idle}, so its prompt cache has expired: the next request writes ${cost}. ${input.fresh()} To go on here anyway, send the prompt again (↑ recalls it).` };
	}
	return { action: 'stop', reason: `Paused before the next request. This session waited ${idle} for you, so its prompt cache has expired: going on writes ${cost}. Your answer is kept. ${input.fresh()} To go on here, type "go on".` };
}

/** The whole decision for one event, and the state to keep. */
export function decide(input: GuardInput): { verdict: Verdict; state: MeterState } {
	const compactPoint = input.state.compactAt === undefined ? input.compactAt : input.state.compactAt;
	const meter = input.event === 'prompt' ? parseMeter(input.prompt ?? '', input.compactAt) : undefined;
	if (meter) {
		// Answered here and never sent: a setting is not worth a request.
		if (meter.error) return { verdict: { action: 'block', quiet: true, reason: meter.error }, state: input.state };
		if (meter.show) return { verdict: { action: 'block', quiet: true, reason: `Context meter: ${meterSetting(compactPoint, autoOn(input.state, input.autoDefault, input.host))}.` }, state: input.state };
		if (meter.auto && !input.host) return { verdict: { action: 'block', quiet: true, reason: '/meter auto: a session host (booster or Herdr) types the Reset of Auto mode, and no host runs this session. The setting did not change.' }, state: input.state };
		const compactAt = meter.compactAt === undefined ? (compactPoint ?? input.compactAt) : meter.compactAt;
		// A compact point alone keeps the session's choice; off and on store false, so the `auto` setting does not turn it on again.
		const state: MeterState = { ...input.state, compactAt, ...(meter.auto !== undefined && { auto: meter.auto }) };
		const auto = autoOn(state, input.autoDefault, input.host);
		// The level the context is at now counts as told; at /meter auto it does not, so a session past LARGE_AT hears it next.
		state.level = auto ? (meter.auto ? 0 : largeLevel(input.last.context)) : meterLevel(input.last.context, compactAt);
		return { verdict: { action: 'block', quiet: true, reason: `Context meter: ${meterSetting(compactAt, auto)}. The context is ${k(input.last.context)} tokens.` }, state };
	}
	const idle = idleVerdict(input);
	if (idle) {
		const seen = idle.action === 'block' && idle.quiet ? input.state.guardedFor : input.last.at;
		return { verdict: idle, state: { ...input.state, guardedFor: seen } };
	}
	const passed: MeterState = input.event === 'prompt' ? { ...input.state, promptAt: input.now } : input.state;
	const auto = autoOn(input.state, input.autoDefault, input.host);
	const level = auto ? largeLevel(input.last.context) : meterLevel(input.last.context, compactPoint);
	if (level > input.state.level) {
		const note = auto ? largeNote(input.last.context) : meterNote(input.last.context, level, compactPoint ?? input.compactAt);
		return { verdict: { action: 'allow', note }, state: { ...passed, level } };
	}
	// After a compact the context shrinks: start counting again.
	return { verdict: { action: 'allow' }, state: { ...passed, level: Math.min(level, input.state.level) } };
}
