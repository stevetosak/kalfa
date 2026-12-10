// The requests Module's code (ADR 0005): at session start, the live threads of
// the session's Agent, so a nudge lost while the session host was down loses
// no request; and the refusal of `kalfa request release` in an agent's shell,
// since the release of a request that waits past its chain's hops is the
// Operator's. A worker session gets no list: its Task is its work.
import type { CoreEvent, HandlerResult } from '../../src/core/events.ts';
import { memoryHome } from '../../src/core/memory/home.ts';
import { sessionContext } from '../../src/core/memory/session-layers.ts';
import type { HandlerContext, ModuleDefinition } from '../../src/core/modules.ts';
import { scanThreads, type Thread } from './threads.ts';
import { threadLine } from './view.ts';

/** How many threads the session start names; the rest are in kalfa request list. */
const SHOWN = 8;

/** The threads that wait for `agent`, in the order it acts on them. */
export function waitingFor(threads: readonly Thread[], agent: string): { take: Thread[]; work: Thread[]; check: Thread[]; operator: Thread[] } {
	const mine = (t: Thread) => t.to === agent || t.from.agent === agent;
	return {
		take: threads.filter((t) => t.to === agent && t.status === 'open' && !t.waits),
		work: threads.filter((t) => t.to === agent && t.status === 'taken' && !t.waits),
		check: threads.filter((t) => t.from.agent === agent && (t.status === 'question' || t.status === 'answered') && !t.waits),
		operator: threads.filter((t) => mine(t) && t.waits),
	};
}

function sessionStart(event: CoreEvent, context: HandlerContext): HandlerResult | undefined {
	if (event.name !== 'session.start' || event.subagent) return undefined;
	const { agent } = sessionContext(context.env, context.project);
	if (!agent || agent.role === 'worker') return undefined;
	const name = agent.agent.name;
	const scan = scanThreads(memoryHome(context.env));
	const groups = waitingFor(scan.threads, name);
	const parts: [string, Thread[]][] = [
		[`to take at once (kalfa request take <id>)`, groups.take],
		[`taken, in work or waiting for a reply`, groups.work],
		[`asked by Agent ${name}, waiting for its reply or its check of the answer`, groups.check],
		[`waiting for the Operator`, groups.operator],
	];
	const total = parts.reduce((n, [, list]) => n + list.length, 0);
	const left = scan.problems.length ? `kalfa: request threads left out: ${scan.problems.join('; ')}` : undefined;
	if (!total) return left ? { notice: left } : undefined;
	let shown = 0;
	const lines = [`Request threads of Agent ${name} (the request skill says how to work them; kalfa request show <id> reads one):`];
	for (const [title, list] of parts) {
		if (!list.length) continue;
		lines.push(`${title}:`);
		for (const thread of list) if (shown++ < SHOWN) lines.push(threadLine(thread));
	}
	if (shown > SHOWN) lines.push(`and ${shown - SHOWN} more: kalfa request list`);
	const notice = [`kalfa: requests: ${groups.take.length} for Agent ${name} to take, ${total} live`, left].filter(Boolean).join('\n');
	return { context: lines.join('\n'), notice };
}

const RELEASE = /\brequest\s+release\b/;

export const requestsModule = {
	name: 'requests',
	filters: { 'command.before': 'request[[:space:]]+release' },
	failClosed: ['command.before'],
	handlers: {
		'session.start': sessionStart,
		'command.before'(event) {
			if (event.name !== 'command.before' || !RELEASE.test(event.command)) return undefined;
			return {
				block:
					'kalfa requests refused: kalfa request release is the Operator\'s. A request that waits past its chain\'s hops waits for the Operator; tell the Operator its id. A text that only names the command goes in a file (Write tool), not on the command line.',
			};
		},
	},
} satisfies ModuleDefinition;
