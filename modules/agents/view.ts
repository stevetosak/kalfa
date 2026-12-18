// How a request thread reads: one line in a list and at the session start,
// the whole thread for `kalfa agents request show`, and its JSON for other programs.
import type { RequestDetailJson, RequestJson } from '../../src/cli/json.ts';
import { elsewhereWords } from './elsewhere.ts';
import type { Thread } from './threads.ts';

export const waitLine = (t: Thread): string => `it waits for the Operator (hop ${t.hops} of a chain): the Operator runs kalfa agents request release ${t.id}, or a side drops it`;

/** One line: id, status, the two Agents, the hop when past the first, the machine it is in work on when that is another one, and the summary. */
export function threadLine(t: Thread, env: NodeJS.ProcessEnv): string {
	const hop = t.hops > 1 ? `, hop ${t.hops}` : '';
	const waits = t.waits ? ' [waits for the Operator]' : '';
	const elsewhere = elsewhereWords(t, env);
	return `- ${t.id} (${t.status}, ${t.from.agent} → ${t.to}${hop})${waits}${elsewhere ? ` [${elsewhere}]` : ''}: ${t.summary}`;
}

/** The whole thread, its messages in order. */
export function threadText(t: Thread): string {
	const head = [
		`${t.id}: ${t.summary}`,
		`Agent ${t.from.agent} asks Agent ${t.to}; ${t.status}; hop ${t.hops}${t.parent ? ` (it serves ${t.parent})` : ''}; created ${t.created}`,
		...(t.waits ? [waitLine(t)] : []),
	];
	const messages = t.messages.map((m) => `\n--- ${m.verb} by ${m.by}, ${m.at}${m.text ? `\n${m.text}` : ''}`);
	return [...head, ...messages].join('\n');
}

export function requestJson(t: Thread): RequestJson {
	const { verb, by, at } = t.messages.at(-1)!;
	return {
		id: t.id,
		summary: t.summary,
		from: t.from,
		to: t.to,
		status: t.status,
		hops: t.hops,
		parent: t.parent,
		waits: t.waits,
		taker: t.taker,
		sessions: t.sessions,
		created: t.created,
		nudged: t.nudged,
		last: { verb, by, at },
	};
}

export const requestDetailJson = (t: Thread): RequestDetailJson => ({ ...requestJson(t), messages: t.messages });
