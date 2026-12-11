// The requests Module's code (ADR 0005): at session start, the live threads of
// the session's Agent, so a nudge lost while the session host was down loses
// no request, and a main session's way of working; the report of a worker's
// Task close in its thread, with a nudge to the session that took it; and the
// refusal of `kalfa request release` in an agent's shell, since the release of
// a request that waits past its chain's hops is the Operator's. A worker
// session gets no list: its Task is its work.
import { agentHostOf, type HostOf } from '../../src/core/agent-host.ts';
import { readRegistry } from '../../src/core/agents.ts';
import { KalfaError } from '../../src/core/errors.ts';
import type { CoreEvent, HandlerResult } from '../../src/core/events.ts';
import { memoryHome } from '../../src/core/memory/home.ts';
import { sessionContext } from '../../src/core/memory/session-layers.ts';
import type { HandlerContext, ModuleDefinition } from '../../src/core/modules.ts';
import { readRecord } from '../../src/core/task-record.ts';
import { deliverAll, deliveryLine } from './nudge.ts';
import { applyVerb, readThread, scanThreads, type Thread, writeThread } from './threads.ts';
import { threadLine } from './view.ts';
import { closeNote, closeNudge } from './worker.ts';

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

/** How a main session works its requests; the request skill has the steps. */
export const mainSessionLine = (agent: string): string =>
	`This is Agent ${agent}'s main session: take each request at once; answer a small one yourself (a lookup, a decision, a change of a few steps), give a larger one to a worker session (kalfa request worker), and note each step in the thread (kalfa request note). The request skill says how.`;

function sessionStart(event: CoreEvent, context: HandlerContext): HandlerResult | undefined {
	if (event.name !== 'session.start' || event.subagent) return undefined;
	const { agent } = sessionContext(context.env, context.project);
	if (!agent || agent.role === 'worker') return undefined;
	const name = agent.agent.name;
	const lead = agent.role === 'main' ? mainSessionLine(name) : undefined;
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
	if (!total) return lead || left ? { ...(lead && { context: lead }), ...(left && { notice: left }) } : undefined;
	let shown = 0;
	const lines = [...(lead ? [lead] : []), `Request threads of Agent ${name} (the request skill says how to work them; kalfa request show <id> reads one):`];
	for (const [title, list] of parts) {
		if (!list.length) continue;
		lines.push(`${title}:`);
		for (const thread of list) if (shown++ < SHOWN) lines.push(threadLine(thread));
	}
	if (shown > SHOWN) lines.push(`and ${shown - SHOWN} more: kalfa request list`);
	const notice = [`kalfa: requests: ${groups.take.length} for Agent ${name} to take, ${total} live`, left].filter(Boolean).join('\n');
	return { context: lines.join('\n'), notice };
}

/** A worker's Task close: its result goes in the thread its record names, and the session that took the thread hears of it. */
export const taskCloseHandler = (hostOf: HostOf) => (event: CoreEvent, context: HandlerContext): HandlerResult | undefined => {
	if (event.name !== 'task.close' || !context.project) return undefined;
	const root = context.project.root;
	const record = readRecord(root, event.task);
	const id = record?.header.thread;
	if (!record || !id) return undefined;
	const home = memoryHome(context.env);
	const agent = sessionContext(context.env, context.project).agent?.agent.name;
	try {
		const thread = readThread(home, id);
		if (agent !== thread.to) return { notice: `kalfa requests: Task ${record.id} does the work of '${id}', which Agent ${thread.to} received; this session is ${agent ? `Agent ${agent}'s` : 'no Agent\'s'}, so its close is not reported there` };
		const next = applyVerb(thread, 'note', { side: 'receiver', by: agent, at: new Date().toISOString(), text: closeNote(record, root) });
		writeThread(home, next, `request note ${id} (${agent}): Task ${record.id} closed`);
		const deliveries = deliverAll([closeNudge(next, record, root)], hostOf(context.env), readRegistry(home));
		return { context: [`Task ${record.id}'s close is noted in request thread ${id}.`, ...deliveries.map(deliveryLine)].join('\n') };
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { notice: `kalfa requests: the close of Task ${record.id} is not noted in request thread ${id}: ${error.message}` };
	}
};

const RELEASE = /\brequest\s+release\b/;

export const requestsModule = {
	name: 'requests',
	filters: { 'command.before': 'request[[:space:]]+release' },
	failClosed: ['command.before'],
	handlers: {
		'session.start': sessionStart,
		'task.close': taskCloseHandler(agentHostOf),
		'command.before'(event) {
			if (event.name !== 'command.before' || !RELEASE.test(event.command)) return undefined;
			return {
				block:
					'kalfa requests refused: kalfa request release is the Operator\'s. A request that waits past its chain\'s hops waits for the Operator; tell the Operator its id. A text that only names the command goes in a file (Write tool), not on the command line.',
			};
		},
	},
} satisfies ModuleDefinition;
