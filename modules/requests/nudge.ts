// The nudge of a request thread (ADR 0005): a one-line prompt typed into a
// session of the other side, which names the thread; the thread itself is the
// record. It goes to the session that is on the thread (the asking session,
// or the session that took it) while that session lives, else to the Agent's
// main session, which is started with the nudge as its first prompt when none
// lives. A nudge that reaches no one loses nothing: the session start of the
// Agent lists its threads, and `kalfa request nudge` sends again to a
// receiver that has not taken its thread.
import { type Agent, agentNamed } from '../../src/core/agents.ts';
import type { AgentHost } from '../../src/core/agent-host.ts';
import type { SessionRef, Side, Thread, Verb } from './threads.ts';

/** How long a receiver may leave its thread untaken before `kalfa request nudge` sends again. */
export const RENUDGE_MS = 5 * 60_000;

export interface Nudge {
	agent: string;
	/** The session on the thread, tried first. */
	session?: SessionRef;
	text: string;
}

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
export function nudgesOf(thread: Thread, verb: Verb, side: Side, before?: Thread): Nudge[] {
	const text = TEXTS[verb]?.(thread, thread.messages.at(-1)?.by ?? side);
	if (!text || thread.waits) return [];
	const receiver: Nudge = { agent: thread.to, session: thread.taker, text };
	const asker: Nudge = { agent: thread.from.agent, session: thread.from.session, text };
	switch (verb) {
		case 'request':
		case 'release':
		case 'reply':
			return [receiver];
		case 'ask':
		case 'answer':
			return [asker];
		case 'drop': {
			// A receiver that never saw a waiting thread has nothing to stop.
			const receiverKnows = !before?.waits;
			if (side === 'asker') return receiverKnows ? [receiver] : [];
			if (side === 'receiver') return [asker];
			return receiverKnows ? [receiver, asker] : [asker];
		}
		default:
			return [];
	}
}

export type Delivery = { agent: string; how: 'session' | 'main' | 'started'; id: string } | { agent: string; how: 'none'; why: string };

/** Types the nudge into the right session, or starts the Agent's main session with it. */
export function deliver(nudge: Nudge, host: AgentHost | undefined, agents: readonly Agent[]): Delivery {
	const { agent: name, text } = nudge;
	if (!host) return { agent: name, how: 'none', why: 'no session host with Agents (booster) on this machine' };
	const live = host.sessions();
	const own = nudge.session?.host === host.name ? live.find((s) => s.id === nudge.session?.id) : undefined;
	if (own) {
		host.prompt(own.id, text);
		return { agent: name, how: 'session', id: own.id };
	}
	const main = live.find((s) => s.agent === name && s.role === 'main');
	if (main) {
		host.prompt(main.id, text);
		return { agent: name, how: 'main', id: main.id };
	}
	const agent = agentNamed(agents, name);
	if (!agent) return { agent: name, how: 'none', why: `no Agent ${name} in the registry` };
	if (!agent.store) return { agent: name, how: 'none', why: `Agent ${name} has no store to start its main session in` };
	const dir = host.folderOf(agent.store);
	if (!dir) return { agent: name, how: 'none', why: `its store ${agent.store} is not in ${host.name}'s Project list` };
	return { agent: name, how: 'started', id: host.start(dir, name, 'main', text) };
}

/** Delivers each nudge; a host that fails is a Delivery with its reason, never a failed command, since the thread is already written. */
export function deliverAll(nudges: readonly Nudge[], host: AgentHost | undefined, agents: readonly Agent[]): Delivery[] {
	return nudges.map((nudge) => {
		try {
			return deliver(nudge, host, agents);
		} catch (error) {
			return { agent: nudge.agent, how: 'none', why: (error as Error).message };
		}
	});
}

export function deliveryLine(d: Delivery): string {
	switch (d.how) {
		case 'session':
			return `nudged Agent ${d.agent} in session ${d.id}, the one on the thread`;
		case 'main':
			return `nudged Agent ${d.agent} in its main session ${d.id}`;
		case 'started':
			return `started the main session ${d.id} of Agent ${d.agent} with the nudge`;
		case 'none':
			return `no nudge to Agent ${d.agent}: ${d.why}; its session start lists the thread`;
	}
}

/** Whether a receiver that has not taken `thread` is due another nudge at `now`. */
export const renudgeDue = (thread: Thread, now: number): boolean =>
	thread.status === 'open' && !thread.waits && now - Date.parse(thread.nudged ?? thread.created) >= RENUDGE_MS;
