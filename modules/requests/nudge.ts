// The nudge of a request thread (ADR 0005, amended 2026-12-11): a one-line
// prompt typed into a session of the other side, which names the thread; the
// thread itself is the record. Each thread has sessions of its own: a nudge
// goes to the session on the thread for its side (the asking session or the
// session that took it, then the request session kalfa started for that
// side), and when none of them lives it starts a new request session in the
// Agent's store and writes it in the thread. So a request never lands in a
// session that works on other work, the Agent's main session included. A
// nudge that reaches no one loses nothing: the session start of the Agent
// lists its threads, and `kalfa request nudge` sends again to a receiver that
// has not taken its thread. When the thread is done or dropped, its request
// sessions close once their turn has ended.
import { type Agent, agentNamed } from '../../src/core/agents.ts';
import type { AgentHost } from '../../src/core/agent-host.ts';
import type { HostName } from '../../src/core/host-session.ts';
import { type SessionRef, type Thread, type Verb, writeThread } from './threads.ts';

/** How long a receiver may leave its thread untaken before `kalfa request nudge` sends again. */
export const RENUDGE_MS = 5 * 60_000;

/** The side of a thread that a nudge goes to. */
export type NudgeSide = 'asker' | 'receiver';

export interface Nudge {
	agent: string;
	side: NudgeSide;
	/** The sessions on the thread for its side, tried in order. */
	sessions: (SessionRef | undefined)[];
	/** Whether a new request session starts when none of them lives. */
	start: boolean;
	text: string;
}

/** The nudge of `text` to one side of `thread`. */
export const nudgeTo = (thread: Thread, side: NudgeSide, text: string, start = true): Nudge => ({
	agent: side === 'asker' ? thread.from.agent : thread.to,
	side,
	sessions: side === 'asker' ? [thread.from.session, thread.sessions?.asker] : [thread.taker, thread.sessions?.receiver],
	start,
	text,
});

const show = (id: string) => `kalfa request show ${id}`;

/** The prompt that tells the receiver of a new (or released) thread to take it. */
export const takeText = (t: Thread): string => `kalfa request ${t.id}: Agent ${t.from.agent} asks Agent ${t.to}: "${t.summary}". Read it (${show(t.id)}), then take it at once: kalfa request take ${t.id}.`;

const TEXTS: Partial<Record<Verb, (t: Thread, by: string) => string>> = {
	request: takeText,
	release: takeText,
	ask: (t) => `kalfa request ${t.id}: Agent ${t.to} asks a question about "${t.summary}". Read it (${show(t.id)}), then answer it: kalfa request reply ${t.id}.`,
	reply: (t) => `kalfa request ${t.id}: Agent ${t.from.agent} replied about "${t.summary}". Read it: ${show(t.id)}.`,
	answer: (t) => `kalfa request ${t.id}: Agent ${t.to} answered "${t.summary}". Check its proof (${show(t.id)}), then kalfa request done ${t.id}, or reply.`,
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
		case 'reply':
			return [receiver];
		case 'ask':
		case 'answer':
			return [asker];
		case 'drop': {
			// A receiver that never saw a waiting thread has nothing to stop, and
			// no session is started only to stop: the drop reaches a live one.
			const receiverKnows = !before?.waits;
			const stop = nudgeTo(thread, 'receiver', text, false);
			if (side === 'asker') return receiverKnows ? [stop] : [];
			if (side === 'receiver') return [asker];
			return receiverKnows ? [stop, asker] : [asker];
		}
		default:
			return [];
	}
}

type Reached = { agent: string; side: NudgeSide; how: 'session'; id: string } | { agent: string; side: NudgeSide; how: 'started'; host: HostName; id: string };
export type Delivery = Reached | { agent: string; side: NudgeSide; how: 'none'; why: string };

const LISTED = 'its session start lists the thread';

/** Types the nudge into a live session on the thread, or starts a request session for it in the Agent's store. */
export function deliver(nudge: Nudge, host: AgentHost | undefined, agents: readonly Agent[]): Delivery {
	const { agent: name, side, text } = nudge;
	const none = (why: string): Delivery => ({ agent: name, side, how: 'none', why });
	if (!host) return none(`no session host with Agents (booster) on this machine; ${LISTED}`);
	const live = new Set(host.sessions().map((s) => s.id));
	const own = nudge.sessions.find((ref) => ref?.host === host.name && live.has(ref.id));
	if (own) {
		host.prompt(own.id, text);
		return { agent: name, side, how: 'session', id: own.id };
	}
	if (!nudge.start) return none('no session on the thread lives, so none has work to stop');
	const agent = agentNamed(agents, name);
	if (!agent) return none(`no Agent ${name} in the registry`);
	if (!agent.store) return none(`Agent ${name} has no store to start a request session in; ${LISTED}`);
	const dir = host.folderOf(agent.store);
	if (!dir) return none(`its store ${agent.store} is not in ${host.name}'s Project list; ${LISTED}`);
	return { agent: name, side, how: 'started', host: host.name, id: host.start(dir, name, 'request', text) };
}

/** Delivers each nudge; a host that fails is a Delivery with its reason, never a failed command, since the thread is already written. */
export function deliverAll(nudges: readonly Nudge[], host: AgentHost | undefined, agents: readonly Agent[]): Delivery[] {
	return nudges.map((nudge) => {
		try {
			return deliver(nudge, host, agents);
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
			return `started request session ${d.id} of Agent ${d.agent} for the thread, with the nudge`;
		case 'none':
			return `no nudge to Agent ${d.agent}: ${d.why}`;
	}
}

/**
 * Writes what the deliveries changed in `thread`: the request session started
 * for a side, and, for a nudge to take it (`take`), the time it reached the
 * receiver. Returns the thread as written; the same thread when nothing changed.
 */
export function recordDeliveries(home: string, thread: Thread, deliveries: readonly Delivery[], take: boolean, at: string): Thread {
	const started = deliveries.filter((d) => d.how === 'started');
	const reached = take && deliveries.some((d) => d.side === 'receiver' && d.how !== 'none');
	if (!started.length && !reached) return thread;
	const sessions = { ...thread.sessions };
	for (const d of started) sessions[d.side] = { host: d.host, id: d.id };
	const next: Thread = { ...thread, ...(started.length ? { sessions } : {}), ...(reached ? { nudged: at } : {}) };
	const agents = [...new Set(deliveries.filter((d) => d.how !== 'none').map((d) => d.agent))];
	writeThread(home, next, `request nudged ${thread.id} (${agents.join(', ')})`);
	return next;
}

/**
 * Closes the request sessions kalfa started for a thread that ended (done or
 * dropped), each once its turn has ended, so the session that ends the thread
 * may be one of them. A session the host lists with another role is never
 * closed: the asking session and the main session go on.
 */
export function closeSessions(thread: Thread, host: AgentHost | undefined): string[] {
	const refs = [thread.sessions?.asker, thread.sessions?.receiver].filter((ref): ref is SessionRef => ref?.host === host?.name);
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

/** Whether a receiver that has not taken `thread` is due another nudge at `now`. */
export const renudgeDue = (thread: Thread, now: number): boolean =>
	thread.status === 'open' && !thread.waits && now - Date.parse(thread.nudged ?? thread.created) >= RENUDGE_MS;
