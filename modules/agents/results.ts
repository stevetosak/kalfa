// What ended while the Operator did not look, for a session they talk to (ADR
// 0005, amended 2026-12-12 and 2026-12-13): the closed Task of a worker or an
// orchestrator, and the end of a request thread. Each is left for the session
// (src/core/waiting-results.ts), then sent to it as a prompt of its own, and
// comes once. A result is for the session that started the work; when that one
// does not live, it is for the Agent's main session, the one that lives or the
// next one that starts. booster keeps a session's id when its core starts
// again, and a /clear does not change it. One on another machine (ADR 0004) has
// not ended: nothing is left for it, since nobody here would bring it, and the
// Task Record or the thread, which travels, holds the result for it.
//
// The host types the prompt only when the session is free, so a prompt of the
// Operator's can come first. That one brings the result as background, and the
// late one is stopped and starts no second turn. It is not blocked: Claude Code
// puts the text of a blocked prompt back into the input, where it is unsent
// text to booster, which then types no other prompt that waits (seen live on
// 2026-12-13).
//
// A result waits for the next prompt when no session lives or the host did not
// take its prompt. Who gets it is decided when that prompt comes, so a session
// that ends after the result was left loses none. The host is told of each one
// that waits, so the Operator learns of it with no window open; booster works
// out who gets it by the same rule.
//
// Only a prompt brings a result, never the session start: what a session start
// gives is gone when a /clear or a core restart comes before the first turn,
// and the session report leaves little room under the harness's cap. The start
// tells the Operator that results wait. A notification brings none either,
// since nobody may be there to read the report. A result is removed once the
// harness has the hook's output, so one whose prompt was held, or that did not
// fit, comes with the next prompt.
import { AGENT_ENV, ROLE_ENV } from '../../src/core/agents.ts';
import type { AgentHost, HostAgentSession, HostOf } from '../../src/core/agent-host.ts';
import { isOperatorHostSession } from '../../src/core/delegation.ts';
import type { Background, CoreEvent, HandlerResult } from '../../src/core/events.ts';
import { type HostSession, hostSessionOf, isElsewhere, sameSession, sessionHere } from '../../src/core/host-session.ts';
import type { HandlerContext } from '../../src/core/modules.ts';
import { isNotification } from '../../src/core/notification.ts';
import { leaveResult, promptOfResult, removeResults, resultOfPrompt, type WaitingResult, waitingResults } from '../../src/core/waiting-results.ts';

const plural = (n: number) => (n === 1 ? '1 result' : `${n} results`);

/** The live session of `host` that `ref` names. In a shell no agent listens, so it counts as none, and so does one of another machine, which `host` does not know. */
export const liveSession = (sessions: readonly HostAgentSession[], host: AgentHost, ref: HostSession | undefined, env: NodeJS.ProcessEnv): HostAgentSession | undefined =>
	ref?.host === host.name && !isElsewhere(ref, env) ? sessions.find((s) => s.id === ref.id && !s.shell) : undefined;

const NO_HOST = 'no session host with Agents (booster) on this machine';

/** Who gets a result now: a live session, none, or why the host cannot say. */
export interface Receiver {
	session?: HostAgentSession;
	failed?: string;
}

/** The one a result for `asked`, a session of this machine, goes to: that session, else the main session of `agent`; none when neither lives. */
export function receiverOf(asked: HostSession | undefined, agent: string, host: AgentHost | undefined, env: NodeJS.ProcessEnv): Receiver {
	if (!host) return { failed: NO_HOST };
	try {
		const sessions = host.sessions();
		return { session: liveSession(sessions, host, asked, env) ?? sessions.find((s) => !s.shell && s.agent === agent && s.role === 'main') };
	} catch (error) {
		return { failed: (error as Error).message };
	}
}

/** For whom a result for `asked` waits, in words, and how a live session gets it. */
function waitsFor(asked: HostSession | undefined, agent: string, { session, failed }: Receiver, how = 'its next prompt brings it'): string {
	const main = `the main session of Agent ${agent}`;
	if (failed) return `${asked ? `session ${asked.id}, or ${main} once that one has ended` : main}: ${how} (${failed})`;
	if (session && session.id === asked?.id) return `session ${session.id}: ${how}`;
	const why = asked ? ` (no agent lives in session ${asked.id})` : '';
	return session ? `session ${session.id}, ${main}${why}: ${how}` : `the next main session of Agent ${agent}, since none lives now${why}: its first prompt brings it`;
}

/** Whose work ended: a worker's or an orchestrator's Task, or a request thread. */
export type ResultKind = 'worker' | 'orchestrator' | 'request';

/** A result to leave: what it says, and whom it is for. */
export interface Left {
	kind: ResultKind;
	asked: HostSession | undefined;
	agent: string;
	/** What the session reads when it comes as background. */
	text: string;
	/** What ended and how, then the rest, in one short line: the host's notice shows only its start, and a late prompt is named by it up to the first comma or colon. */
	line: string;
	/** What the turn of its own prompt does first, in whole sentences, with the command that shows the whole. */
	turn: string;
}

/** The prompt that brings a result by itself. It stands alone, for a harness with no hook for prompts, and keeps the turn short, since the Operator cannot talk to the session while it runs. */
const ownPrompt = ({ kind, line, turn }: Left, id: string): string =>
	promptOfResult(
		kind,
		id,
		`${line}${/[.!?…]$/.test(line) ? '' : '.'} ${turn} Start the next step only where the Operator already approved it; otherwise ask. Then end the turn: the Operator did not start it, and waits while it runs.`,
	);

/** Sends the result `id` as a prompt to the live session it is for; returns whether the host took it, and why not when it refused. */
function sendPrompt(left: Left, id: string, { session }: Receiver, host: AgentHost | undefined): { sent: boolean; why?: string } {
	if (!host || !session) return { sent: false };
	try {
		host.prompt(session.id, ownPrompt(left, id));
		return { sent: true };
	} catch (error) {
		return { sent: false, why: (error as Error).message };
	}
}

/** Tells the host of a result that was left, under the Agent and the session it is kept for; returns why the Operator gets no notice. */
function noticeFailure({ asked, agent, line }: Left, host: AgentHost | undefined): string | undefined {
	if (!host) return NO_HOST;
	try {
		host.resultWaits(agent, asked?.host === host.name ? asked.id : undefined, line);
		return undefined;
	} catch (error) {
		return (error as Error).message;
	}
}

/**
 * Leaves a result, then sends it as a prompt, or tells the host that it waits;
 * returns for whom it waits. It is left first, since a free session takes the
 * prompt at once. A host that could not be asked or told is no failure: the
 * result is kept by then, and who gets it is decided when a prompt comes.
 */
export function leaveFor(left: Left, receiver: Receiver, host: AgentHost | undefined, env: NodeJS.ProcessEnv): string {
	const { asked, agent, text } = left;
	const id = leaveResult(env, { agent, session: asked, text });
	const { sent, why } = sendPrompt(left, id, receiver, host);
	if (sent) return waitsFor(asked, agent, receiver, `${host!.name} types it there as a prompt of its own once that session is free`);
	const failure = noticeFailure(left, host);
	const whom = waitsFor(asked, agent, receiver, why && `its next prompt brings it (${why})`);
	if (!failure) return whom;
	// A host that could not be asked has its reason in `whom` already.
	return `${whom}; the Operator gets no notice of it${receiver.failed ? '' : ` (${failure})`}`;
}

/** Whether `actor`, the session that ends the work, is the one that would get its result: it knows it already. */
export const isActor = ({ session }: Receiver, actor: HostSession | undefined, host: AgentHost | undefined, env: NodeJS.ProcessEnv): boolean => !!host && !!session && sameSession(sessionHere(host.name, session.id, env), actor);

/** Whether `session` gets nudges and results as prompts with nothing left for it: the Operator does not talk to it, and an agent listens there. */
export const takesPrompts = (session: HostAgentSession, env: NodeJS.ProcessEnv): boolean => !session.shell && !isOperatorHostSession(session, env);

/** Whether each result's session lives; when the host cannot say, each counts as live, so its results stay for it. Results lie in this machine's cache, and each waits for a session of this machine. */
function liveCheck(host: AgentHost | undefined, env: NodeJS.ProcessEnv): (result: WaitingResult) => boolean {
	if (!host) return () => true;
	try {
		const sessions = host.sessions();
		return ({ session }) => !!liveSession(sessions, host, session, env);
	} catch {
		return () => true;
	}
}

/**
 * The results the session this runs in gets: its own, and in an Agent's main
 * session those of the Agent whose session does not live. The main session is
 * the one the host started as such, by the names in its environment, as the
 * shim reads them. The host is asked only when a result of the Agent names
 * another session.
 */
export function resultsHere(env: NodeJS.ProcessEnv, hostOf: HostOf): WaitingResult[] {
	const session = hostSessionOf(env);
	const all = session ? waitingResults(env) : [];
	const isOwn = (result: WaitingResult) => sameSession(result.session, session);
	const mainOf = env[ROLE_ENV] === 'main' ? env[AGENT_ENV] : undefined;
	const isAgents = (result: WaitingResult) => !isOwn(result) && result.agent === mainOf;
	if (!all.some(isAgents)) return all.filter(isOwn);
	const lives = liveCheck(hostOf(env), env);
	return all.filter((result) => isOwn(result) || (isAgents(result) && !lives(result)));
}

/** What the session does with the results, before them. */
export const RESULTS_LEAD =
	"Work that ended while this session waited (kalfa): background, not part of the prompt. Act on the prompt first. Then read the record of each closed Task, check its proof once at most (the merge of a change is on the default branch; research or a design answers the goal) and tell the Operator of each in a few lines; what is left to do goes to another worker, or to the Operator as a question. Each comes once.";

const restLine = (n: number, more = ' more') => `${plural(n)}${more} ${n === 1 ? 'waits' : 'wait'}; the next prompt brings ${n === 1 ? 'it' : 'them'}.`;

/** As many of the results, the oldest first, as fit in `room` characters with the lead; the others stay. */
export function giveResults(results: readonly WaitingResult[], room: number): Background {
	const textOf = (n: number) => [RESULTS_LEAD, ...results.slice(0, n).map((r) => `- ${r.text}`), ...(n < results.length ? [restLine(results.length - n)] : [])].join('\n');
	let count = results.length;
	while (count > 0 && textOf(count).length > room) count--;
	if (!count) return { notice: `kalfa: requests: ${restLine(results.length, '')} This one has no room for ${results.length === 1 ? 'it' : 'them'}.` };
	const given = results.slice(0, count);
	return { context: textOf(count), notice: `kalfa: requests: ${plural(count)} given with this prompt${count < results.length ? `; ${restLine(results.length - count)}` : ''}`, given: () => removeResults(given) };
}

/** The other results that came with the prompt of `own`, which the prompt itself brings, so it is taken away with them. */
function giveWith(own: WaitingResult, others: readonly WaitingResult[], room: number): Background {
	const background = others.length ? giveResults(others, room) : {};
	return {
		...background,
		given() {
			background.given?.();
			removeResults([own]);
		},
	};
}

/**
 * A prompt in a session that results wait for brings them, after all other
 * context. One that the host typed for a result brings that one by itself,
 * whomever it was left for; when the result is gone, a prompt before it brought
 * it, and the late one is stopped.
 */
export const promptHandler = (hostOf: HostOf) => (event: CoreEvent, { env }: HandlerContext): HandlerResult | undefined => {
	if (event.name !== 'prompt.submit' || event.subagent || isNotification(event.prompt)) return undefined;
	const named = resultOfPrompt(event.prompt);
	const own = named && waitingResults(env).find(({ id }) => id === named.id);
	if (named && !own) return { stop: `kalfa: ${named.what}: a prompt before this one brought the result already, so this one starts no second turn.` };
	const results = resultsHere(env, hostOf).filter(({ path }) => path !== own?.path);
	if (own) return { background: (room) => giveWith(own, results, room) };
	return results.length ? { background: (room) => giveResults(results, room) } : undefined;
};

/** What a session start tells the Operator about the results that wait for it. */
export function waitingNotice(env: NodeJS.ProcessEnv, hostOf: HostOf): string | undefined {
	const n = resultsHere(env, hostOf).length;
	return n ? `kalfa: requests: ${plural(n)} of work that ended ${n === 1 ? 'waits' : 'wait'}; the next prompt brings ${n === 1 ? 'it' : 'them'}` : undefined;
}
