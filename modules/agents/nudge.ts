// The nudge of a request thread (ADR 0005, amended 2026-12-11): a one-line
// prompt typed into a session of the other side, which names the thread; the
// thread itself is the record. Each thread has sessions of its own: a nudge
// goes to the session on the thread for its side (the asking session or the
// session that took it, then the request session kalfa started for that
// side), and when none of them lives it starts a new request session in the
// Agent's store and writes it in the thread. A session the Operator talks to is
// passed over, also when it asked or took the thread: the request session
// goes on with its side, and only the end of the thread comes to it, as a prompt
// of its own once it is free (since 2026-12-13, results.ts). So a request never
// lands in a session that works on other work, the Agent's main session
// included. A side that a session on another machine holds stays with it (ADR
// 0004): nothing starts for it here, and the thread, which travels, tells it
// what happened. A request session for a thread that nobody took starts on the
// machine in use alone (elsewhere.ts): where the Operator is not, the thread waits,
// and `kalfa agents request nudge`, which booster runs on every machine, starts it on
// the one where the Operator types next. A nudge that reaches no one loses nothing: the session start of the
// Agent lists its threads, and `kalfa agents request nudge` sends again to a receiver
// that has not taken its thread. When the thread is done or dropped, its request
// sessions close once their turn has ended.
import { type Agent, agentNamed } from '../../src/core/agents.ts';
import type { AgentHost } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { type HostSession, isElsewhere, sessionHere, sessionWords } from '../../src/core/host-session.ts';
import { withHomeLock } from '../../src/core/memory/home-lock.ts';
import { oneLine } from '../../src/core/one-line.ts';
import { waitsElsewhere } from './elsewhere.ts';
import { isActor, leaveFor, liveSession, receiverOf, takesPrompts } from './results.ts';
import { readThread, type SessionRef, type Thread, type Verb, writeThread } from './threads.ts';

/** How long a receiver may leave its thread untaken before `kalfa agents request nudge` sends again. */
export const RENUDGE_MS = 5 * 60_000;
/** The same for a thread that no nudge reached yet, where another machine is known: it can wait for the Operator to come to this one. Long enough that the nudge of the command that wrote it is over. */
const FIRST_NUDGE_MS = 60_000;

/** The side of a thread that a nudge goes to. */
export type NudgeSide = 'asker' | 'receiver';

export interface Nudge {
	agent: string;
	/** The home of the thread, whose registry names the Agent. */
	home: string;
	side: NudgeSide;
	/** The sessions on the thread for its side, tried in order. */
	sessions: (SessionRef | undefined)[];
	/** Whether a new request session starts when none of them lives. */
	start: boolean;
	/** It asks the receiver to take the thread, so a new session for it starts on the machine in use alone. */
	take?: boolean;
	text: string;
}

/** The nudge of `text` to one side of `thread`. */
export const nudgeTo = (thread: Thread, side: NudgeSide, text: string, start = true): Nudge => ({
	agent: side === 'asker' ? thread.from.agent : thread.to,
	home: thread.home,
	side,
	sessions: side === 'asker' ? [thread.from.session, thread.sessions?.asker] : [thread.taker, thread.sessions?.receiver],
	start,
	text,
});

const show = (id: string) => `kalfa agents request show ${id}`;

/** The prompt that tells the receiver of a new (or released) thread to take it. */
export const takeText = (t: Thread): string => `kalfa request ${t.id}: Agent ${t.from.agent} asks Agent ${t.to}: "${t.summary}". Read it (${show(t.id)}), then take it at once: kalfa agents request take ${t.id}.`;

/** The nudge that asks the receiver of `thread` to take it; also where the Operator is not, when they ask for it there (`here`). */
export const takeNudge = (thread: Thread, here = false): Nudge => ({ ...nudgeTo(thread, 'receiver', takeText(thread)), take: !here });

/** The nudge that starts a request session here for the side of `thread` that a session on another machine held, after the Operator's yes: no session of this machine is on it. */
export function goOnNudge(thread: Thread, side: NudgeSide): Nudge {
	const work = side === 'asker' ? `as the asking Agent ${thread.from.agent}: answer the question, or check the answer's proof` : thread.taker ? `as the receiving Agent ${thread.to}: go on with its work` : `as the receiving Agent ${thread.to}: take it at once (kalfa agents request take ${thread.id})`;
	const text = `kalfa request ${thread.id}: this session goes on here with the thread "${thread.summary}", which a session on another machine had. Read it (${show(thread.id)}), then work it ${work}.`;
	return { ...nudgeTo(thread, side, text), sessions: [] };
}

const TEXTS: Partial<Record<Verb, (t: Thread, by: string) => string>> = {
	request: takeText,
	release: takeText,
	ask: (t) => `kalfa request ${t.id}: Agent ${t.to} asks a question about "${t.summary}". Read it (${show(t.id)}), then answer it: kalfa agents request reply ${t.id}.`,
	reply: (t) => `kalfa request ${t.id}: Agent ${t.from.agent} replied about "${t.summary}". Read it: ${show(t.id)}.`,
	answer: (t) => `kalfa request ${t.id}: Agent ${t.to} answered "${t.summary}". Check its proof (${show(t.id)}), then kalfa agents request done ${t.id}, or reply.`,
	drop: (t, by) => `kalfa request ${t.id}: ${by === 'operator' ? 'the Operator' : `Agent ${by}`} dropped "${t.summary}"; stop its work. Why: ${show(t.id)}.`,
};

/** Who hears of `verb` on `thread` (the thread after it), and what they read. */
export function nudgesOf(thread: Thread, verb: Verb, side: 'asker' | 'receiver' | 'operator', before?: Thread): Nudge[] {
	const text = TEXTS[verb]?.(thread, thread.messages.at(-1)?.by ?? side);
	if (!text || thread.waits) return [];
	const receiver = nudgeTo(thread, 'receiver', text);
	const asker = nudgeTo(thread, 'asker', text);
	switch (verb) {
		case 'request':
		case 'release':
			return [takeNudge(thread)];
		case 'reply':
			return [receiver];
		case 'ask':
		case 'answer':
			return [asker];
		case 'drop': {
			// No session is started only to stop: the drop reaches a live one. A
			// receiver that never saw a waiting thread has nothing to stop.
			const stop = (to: NudgeSide) => nudgeTo(thread, to, text, false);
			const receiver = before?.waits ? [] : [stop('receiver')];
			if (side === 'asker') return receiver;
			if (side === 'receiver') return [stop('asker')];
			return [...receiver, stop('asker')];
		}
		default:
			return [];
	}
}

/** What a delivery needs from the machine. */
export interface DeliveryDeps {
	host: AgentHost | undefined;
	agents: readonly Agent[];
	env: NodeJS.ProcessEnv;
}

type Reached = { agent: string; side: NudgeSide; how: 'session'; id: string } | { agent: string; side: NudgeSide; how: 'started'; session: HostSession };
export type Delivery = Reached | { agent: string; side: NudgeSide; how: 'none'; why: string };

const LISTED = 'its session start lists the thread';

/** Why nothing is started or typed here for a side that the session `ref`, of another machine, holds. */
const heldThere = (ref: SessionRef): string => `${sessionWords(ref)} holds its side of the thread, which goes on there`;

/** Types the nudge into a live session on the thread that the Operator does not talk to, or starts a request session for it in the Agent's store. */
export function deliver(nudge: Nudge, { host, agents, env }: DeliveryDeps): Delivery {
	const { agent: name, side, text } = nudge;
	const none = (why: string): Delivery => ({ agent: name, side, how: 'none', why });
	if (!host) return none(`no session host with Agents (booster) on this machine; ${LISTED}`);
	const live = host.sessions();
	const own = nudge.sessions.map((ref) => liveSession(live, host, ref, env)).find((session) => session && takesPrompts(session, env));
	if (own) {
		host.prompt(own.id, text);
		return { agent: name, side, how: 'session', id: own.id };
	}
	const away = nudge.sessions.find((ref) => isElsewhere(ref, env));
	if (away) return none(heldThere(away));
	if (!nudge.start) return none('no session that takes a nudge is on the thread, so none has work to stop');
	const waits = nudge.take && waitsElsewhere(env);
	if (waits) return none(waits);
	const agent = agentNamed(agents, name, nudge.home);
	if (!agent) return none(`no Agent ${name} in the registry`);
	if (!agent.store) return none(`Agent ${name} has no store to start a request session in; ${LISTED}`);
	const dir = host.folderOf(agent.store);
	if (!dir) return none(`its store ${agent.store} is not in ${host.name}'s Project list; ${LISTED}`);
	return { agent: name, side, how: 'started', session: sessionHere(host.name, host.start(dir, name, 'request', text), env) };
}

/** Delivers each nudge; a host that fails is a Delivery with its reason, never a failed command, since the thread is already written. */
export function deliverAll(nudges: readonly Nudge[], deps: DeliveryDeps): Delivery[] {
	return nudges.map((nudge) => {
		try {
			return deliver(nudge, deps);
		} catch (error) {
			return { agent: nudge.agent, side: nudge.side, how: 'none', why: (error as Error).message };
		}
	});
}

export function deliveryLine(d: Delivery): string {
	switch (d.how) {
		case 'session':
			return `nudged Agent ${d.agent} in session ${d.id}, the one on the thread`;
		case 'started':
			return `started request session ${d.session.id} of Agent ${d.agent} for the thread, with the nudge`;
		case 'none':
			return `no nudge to Agent ${d.agent}: ${d.why}`;
	}
}

/**
 * Writes what the deliveries changed in `thread`: the request session started
 * for a side, and, for a nudge to take it (`take`), the time it reached the
 * receiver. A delivery takes seconds, and the session it reached can act at
 * once, so the change goes into the thread as it is now. Returns the thread as
 * written, the same one when nothing changed, and a line for each delivery. A
 * refused write is one line more and no error, since the nudges are sent.
 *
 * It is the one write that a session outside every repository makes in the
 * Shared home: the session host runs `kalfa agents request nudge` there for the
 * threads of every home, and the two marks hold no text.
 */
export function recordDeliveries(thread: Thread, deliveries: readonly Delivery[], take: boolean, at: string): { thread: Thread; lines: string[] } {
	const lines = deliveries.map(deliveryLine);
	const started = deliveries.filter((d) => d.how === 'started');
	const reached = take && deliveries.some((d) => d.side === 'receiver' && d.how !== 'none');
	if (!started.length && !reached) return { thread, lines };
	const agents = [...new Set(deliveries.filter((d) => d.how !== 'none').map((d) => d.agent))];
	try {
		const written = withHomeLock(thread.home, () => {
			const current = readThread([thread.home], thread.id);
			const sessions = { ...current.sessions };
			for (const d of started) sessions[d.side] = d.session;
			const next: Thread = { ...current, ...(started.length ? { sessions } : {}), ...(reached ? { nudged: at } : {}) };
			writeThread(next, `request nudged ${thread.id} (${agents.join(', ')})`);
			return next;
		});
		return { thread: written, lines };
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { thread, lines: [...lines, `the thread does not note this: ${error.message}`] };
	}
}

/** The most characters of a thread's summary in a result. */
const SUMMARY_MAX = 200;

/** What the turn that the end of a thread starts does first: the asking side has checked the answer before it marks the thread done, and only the session that took a dropped thread has work to stop. */
function turnOf(thread: Thread, side: NudgeSide): string {
	if (thread.status === 'done') return `Its answer was checked already: read it (${show(thread.id)}) and tell the Operator the outcome in a few lines.`;
	return `${side === 'receiver' ? 'Stop its work, read why' : 'Read why'} (${show(thread.id)}) and tell the Operator the reason in a few lines.`;
}

/** How a thread that ended reads to a session on it (`text`, and `turn` in a prompt of its own), and to the Operator in the notice of it (`line`). */
function endOf(thread: Thread, side: NudgeSide): { text: string; line: string; turn: string } {
	const [what, other] = side === 'asker' ? [`of this Agent to Agent ${thread.to}`, `to Agent ${thread.to}`] : [`from Agent ${thread.from.agent}, which this session took,`, `from Agent ${thread.from.agent}`];
	const by = thread.messages.at(-1)?.by;
	const how = thread.status === 'done' ? 'is done, its answer checked' : `was dropped by ${by === 'operator' ? 'the Operator' : `Agent ${by}`}${side === 'receiver' ? ', so its work stops' : ''}`;
	const summary = oneLine(thread.summary, SUMMARY_MAX);
	return {
		text: [`Request ${thread.id} ${what} ${how}: ${summary}`, `  The thread: ${show(thread.id)}`].join('\n'),
		line: `Request ${thread.id} ${other} ${how}: ${summary}`,
		turn: turnOf(thread, side),
	};
}

/** Where the end of a thread is for one side, in words; none where a nudge reaches that side, or where its session ended the thread itself. */
function leaveEnd(thread: Thread, side: NudgeSide, actor: SessionRef | undefined, { host, env }: DeliveryDeps): string | undefined {
	const [asked, agent] = side === 'asker' ? [thread.from.session, thread.from.agent] : [thread.taker, thread.to];
	// Asked and ended outside the session host: whoever ends it there knows it.
	if (!asked && !actor) return undefined;
	if (asked && isElsewhere(asked, env)) return `the thread tells ${sessionWords(asked)} that it ended; nothing is sent there from this machine`;
	const receiver = receiverOf(asked, agent, host, env);
	const { session } = receiver;
	// Only the session that took the thread has work to stop; its Agent's main session has none.
	if (side === 'receiver' && (!session || session.id !== asked?.id)) return undefined;
	if (isActor(receiver, actor, host, env) || (session && takesPrompts(session, env))) return undefined;
	return `the end of '${thread.id}' waits for ${leaveFor({ kind: 'request', asked, agent, ...endOf(thread, side) }, receiver, host, env)}`;
}

/**
 * Leaves the end of `thread` (done or dropped) for the sessions on it that no
 * nudge reaches: the one that asked, or its Agent's main session when that one
 * has ended; and on a drop the one that took it. Returns a line for each. With
 * no session host there is no such session, and `actor`, the session that ends
 * the thread, knows it already.
 */
export function leaveEnds(thread: Thread, actor: SessionRef | undefined, deps: DeliveryDeps): string[] {
	if (!deps.host) return [];
	const sides: NudgeSide[] = thread.status === 'dropped' ? ['asker', 'receiver'] : ['asker'];
	try {
		return sides.flatMap((side) => leaveEnd(thread, side, actor, deps) ?? []);
	} catch (error) {
		return [`the end of '${thread.id}' reached no session (${(error as Error).message}); the thread holds it`];
	}
}

/**
 * Closes the request sessions kalfa started for a thread that ended (done or
 * dropped), each once its turn has ended, so the session that ends the thread
 * may be one of them. One on another machine stays open. A session the host lists with another role is never
 * closed: the asking session and the main session go on.
 */
export function closeSessions(thread: Thread, host: AgentHost | undefined, env: NodeJS.ProcessEnv): string[] {
	const refs = [thread.sessions?.asker, thread.sessions?.receiver].filter((ref): ref is SessionRef => ref?.host === host?.name && !isElsewhere(ref, env));
	if (!host || !refs.length) return [];
	try {
		const live = host.sessions();
		const ids = [...new Set(refs.map((ref) => ref.id))].filter((id) => live.some((s) => s.id === id && s.role === 'request'));
		return ids.map((id) => {
			host.closeWhenIdle(id);
			return `request session ${id} closes once its turn has ended`;
		});
	} catch (error) {
		return [`the request sessions of '${thread.id}' stay open: ${(error as Error).message}`];
	}
}

/** Whether a receiver that has not taken `thread` is due another nudge at `now`. `hasOthers`: whether another machine is known here; it is asked only where that decides. */
export function renudgeDue(thread: Thread, now: number, hasOthers: () => boolean): boolean {
	if (thread.status !== 'open' || thread.waits) return false;
	const waited = now - Date.parse(thread.nudged ?? thread.created);
	return waited >= RENUDGE_MS || (!thread.nudged && waited >= FIRST_NUDGE_MS && hasOthers());
}
