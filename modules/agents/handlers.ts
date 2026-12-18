// The agents Module's code (ADR 0005): at session start, the live threads of
// the session's Agent, so a nudge lost while the session host was down loses
// no request; a request session gets its own threads and its way of working,
// and a main session (or one with no role) learns that each thread has its own
// session, so it works none unless the Operator asks, and that it is the
// Operator's first interface, which gives its work to workers
// (src/core/delegation.ts). An orchestrator session
// gets its way of working and no list: its Task names its parts. The report of
// the Task close of a worker, in its thread with a nudge to the thread's own
// session, or to the session that started it, and of an orchestrator, and the
// close of such a session when its work is done; the results
// that wait for this session, with its prompt (results.ts); and the
// refusal of `kalfa agents request release` in an agent's shell, since the release of
// a request that waits past its chain's hops is the Operator's. A worker
// session gets no list, since its Task is its work; one with no branch is told
// again after each start how it works in a checkout that is not its own.
import { type AgentHost, agentHostOf, type HostOf } from '../../src/core/agent-host.ts';
import { readRegistries, type Role } from '../../src/core/agents.ts';
import { delegatesWork } from '../../src/core/delegation.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { type ContextPart, cutList } from '../../src/core/context-fit.ts';
import type { CoreEvent, HandlerResult } from '../../src/core/events.ts';
import { type HostSession, hostSessionOf, sameSession } from '../../src/core/host-session.ts';
import { sessionContext } from '../../src/core/memory/session-layers.ts';
import type { HandlerContext, ModuleDefinition } from '../../src/core/modules.ts';
import { namedTask } from '../../src/core/own-task.ts';
import type { TaskRecord } from '../../src/core/task-record.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { RESULT_PROMPT_FILTER } from '../../src/core/waiting-results.ts';
import { heldSide } from './elsewhere.ts';
import { deliverAll, recordDeliveries } from './nudge.ts';
import { promptHandler, waitingNotice } from './results.ts';
import { isLive, isOn, noteStep, readThread, scanThreads, type Thread } from './threads.ts';
import { threadLine } from './view.ts';
import { closeNote, closeNudge, closeOwnSession, isDone, NAMED_WORKER_LINE, reportResult } from './worker.ts';

/** How many threads the session start names; the rest are in kalfa agents request list. */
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

/** What a main session is, now that each thread has its own session. */
export const mainSessionLine = (agent: string): string =>
	`This is Agent ${agent}'s main session, the Operator's way in to the Agent. Each request thread gets its own request session, which takes and works it; take or work a thread here only when the Operator asks (the request skill says how).`;

/** How a session that gives its work away works: an Agent's main session, or one with no role, where the session host starts workers. */
export const DELEGATE_LINE =
	'This session is the Operator\'s first interface, so keep it free and do little work: answer what you know, research a little on the matter at hand, report on the work that goes on, keep memory, Tasks and requests. All else goes to a worker, whatever its kind (code, research, a plan, a design, an install): kalfa agents worker, in the Operator\'s words; the worker skill says how. Say which session has it and end your turn. Each result comes as a prompt of its own ("kalfa … result <id>: …") once this session is free: read the record, check its proof once at most, tell the Operator in a few lines, start the next step only where they already approved it, else ask, and end the turn.';

/** How a request session works its thread; the request skill has the steps. */
export const requestSessionLine = (agent: string): string =>
	`This is a request session of Agent ${agent}: it works its side of one request thread, the one its first prompt names, and nothing else. As the receiver, take it at once; answer a small request yourself (a lookup, a decision, a change of a few steps), give a larger one to a worker session (kalfa agents worker --for), and note each step in the thread (kalfa agents request note). As the asker, answer the question or check the answer's proof. kalfa closes this session once the thread is done or dropped and its turn has ended. The request skill says how.`;

/** How an orchestrator session works; the orchestrator skill has the steps. */
export const orchestratorSessionLine = (agent: string): string =>
	`This is an orchestrator session of Agent ${agent}: it holds one piece of the Operator's work with several parts together, its Task, and does nothing else. It starts the parts and acts on each result, and it changes no file itself: work of this Agent, a change or research, goes to a worker session (kalfa agents worker), and that of another one is a request to it (kalfa agents request new). Do not wait in a turn: each result and each answer comes as a prompt of its own. Its Task lists the parts with their state (kalfa planner task show --handoff). Ask the Operator in this session for what needs them. When the parts have ended, test the whole against the Done when line, then close the Task (kalfa planner task close): the close reports to the session that started this one, and this session closes once your turn has ended. The orchestrator skill says how.`;

/** The lead of the list in a session host with Agents: the list is for the Operator's view, since each thread has its own session. */
const HOSTED_LEAD = 'Each has its own request session, which booster nudges; work one here only when the Operator asks.';

/** A list of threads as the part that gives way to the harness's cap. */
const threadsPart = (text: string): ContextPart => ({ kind: 'threads', text, what: 'the request threads', show: 'kalfa agents request list', shorten: (room) => cutList(text, room, 'kalfa agents request list') });

/** A request session: its line and the live threads it is on, so a session cleared or compacted still knows its thread. */
function requestSessionStart(name: string, threads: readonly Thread[], context: HandlerContext): HandlerResult {
	const own = threads.filter((t) => isLive(t) && isOn(t, hostSessionOf(context.env)));
	const line = (t: Thread) => threadLine(t, context.env);
	if (!own.length) {
		// The thread of this session can be one that the Operator went on with on another machine.
		const gone = threads.filter((t) => isLive(t) && heldSide(t, context.env));
		if (!gone.length) return { context: requestSessionLine(name) };
		const list = ['No live thread names this session. These are in work on another machine, so do not go on with one of them here, also when it was this session\'s:', ...gone.map(line)].join('\n');
		return { context: [requestSessionLine(name), list].join('\n'), gives: [threadsPart(list)] };
	}
	const list = ['The threads of this session (kalfa agents request show <id> reads one):', ...own.map(line)].join('\n');
	return { context: [requestSessionLine(name), list].join('\n'), gives: [threadsPart(list)] };
}

export const sessionStartHandler = (hostOf: HostOf) => (event: CoreEvent, context: HandlerContext): HandlerResult | undefined => {
	if (event.name !== 'session.start' || event.subagent) return undefined;
	const result = agentStart(context, hostOf);
	const waiting = waitingNotice(context.env, hostOf);
	return waiting ? { ...result, notice: [result?.notice, waiting].filter(Boolean).join('\n') } : result;
};

/** What the session start says by the session's role: its way of working, and the threads it works or lists. */
function agentStart(context: HandlerContext, hostOf: HostOf): HandlerResult | undefined {
	const { agent, place } = sessionContext(context.env, context.project);
	if (!agent) return undefined;
	if (agent.role === 'worker') return namedTask(context.env) ? { context: NAMED_WORKER_LINE } : undefined;
	const name = agent.agent.name;
	if (agent.role === 'orchestrator') return { context: orchestratorSessionLine(name) };
	const scan = scanThreads(place.reads);
	// The other home can have an Agent of the same name; its threads are not this one's.
	const own = scan.threads.filter((thread) => thread.home === agent.agent.home);
	if (agent.role === 'request') return requestSessionStart(name, own, context);
	const lead = [...(agent.role === 'main' ? [mainSessionLine(name)] : []), ...(delegatesWork(context, hostOf) ? [DELEGATE_LINE] : [])];
	// Without a host that starts request sessions (Herdr), this list is the delivery.
	const hosted = !!hostOf(context.env);
	const groups = waitingFor(own, name);
	const parts: [string, Thread[]][] = [
		[hosted ? 'not taken yet (kalfa agents request nudge sends again to its request session)' : 'to take at once (kalfa agents request take <id>)', groups.take],
		[`taken, in work or waiting for a reply`, groups.work],
		[`asked by Agent ${name}, waiting for its reply or its check of the answer`, groups.check],
		[`waiting for the Operator`, groups.operator],
	];
	const total = parts.reduce((n, [, list]) => n + list.length, 0);
	const left = scan.problems.length ? `kalfa: request threads left out: ${scan.problems.join('; ')}` : undefined;
	if (!total) return lead.length || left ? { ...(lead.length && { context: lead.join('\n') }), ...(left && { notice: left }) } : undefined;
	let shown = 0;
	const lines = [`Request threads of Agent ${name} (the request skill says how to work them; kalfa agents request show <id> reads one):`, ...(hosted ? [HOSTED_LEAD] : [])];
	for (const [title, list] of parts) {
		if (!list.length) continue;
		lines.push(`${title}:`);
		for (const thread of list) if (shown++ < SHOWN) lines.push(threadLine(thread, context.env));
	}
	if (shown > SHOWN) lines.push(`and ${shown - SHOWN} more: kalfa agents request list`);
	const notice = [`kalfa: requests: ${groups.take.length} for Agent ${name} to take, ${total} live`, left].filter(Boolean).join('\n');
	const list = lines.join('\n');
	return { context: [...lead, list].join('\n'), gives: [threadsPart(list)], notice };
}

/** What a Task close needs to report: the Task, its root, and the session that closes it. */
interface Closing {
	record: TaskRecord;
	root: string;
	agent: string | undefined;
	/** The homes it reads. */
	homes: readonly string[];
	context: HandlerContext;
	host: AgentHost | undefined;
}

/** The report of a Task close: what the session reads, and whether the result is kept where its source looks for it. */
interface Report extends HandlerResult {
	reported: boolean;
}

/** Notes the result in the thread the Task does the work of, and nudges the thread's own session. */
function reportInThread(id: string, { record, root, agent, homes, context, host }: Closing): Report {
	try {
		const thread = readThread(homes, id);
		if (agent !== thread.to) {
			return { reported: false, notice: `kalfa agents: Task ${record.id} does the work of '${id}', which Agent ${thread.to} received; this session is ${agent ? `Agent ${agent}'s` : 'no Agent\'s'}, so its close is not reported there` };
		}
		const next = noteStep(thread.home, id, { by: agent, at: new Date().toISOString(), text: closeNote(record, root) }, `Task ${record.id} closed`);
		const deliveries = deliverAll([closeNudge(next, record, root)], { host, agents: readRegistries(homes), env: context.env });
		const { lines } = recordDeliveries(next, deliveries, false, new Date().toISOString());
		return { reported: true, context: [`Task ${record.id}'s close is noted in request thread ${id}.`, ...lines].join('\n') };
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { reported: false, notice: `kalfa agents: the close of Task ${record.id} is not noted in request thread ${id}: ${error.message}` };
	}
}

/** Brings the result to the session that started the Task's worker or orchestrator; a session that closes the Task itself needs no report. */
function reportToStarter(starter: HostSession, { record, root, agent, context, host }: Closing): Report | undefined {
	if (!agent || sameSession(hostSessionOf(context.env), starter)) return undefined;
	const result = reportResult(record, starter, agent, root, host, context.env);
	if (!result) return undefined;
	const { reached, line } = result;
	return reached ? { reported: true, context: line } : { reported: false, notice: `kalfa agents: ${line}` };
}

/** Whether the session with the role `role` was started for the Task alone, so it ends with it: a worker, and an orchestrator with its own Task, not when it closes the one of a worker that stopped. */
const endsWithTask = (role: Role | undefined, record: TaskRecord): role is 'worker' | 'orchestrator' => role === 'worker' || (role === 'orchestrator' && !!record.header.parts);

/**
 * The close of the Task of a worker or an orchestrator: its result goes to the
 * thread or the session the work is for, and a session whose Done when holds
 * then closes itself once its turn has ended, as one that finished the Task, so
 * the host keeps showing it until the Operator has seen the result. One whose
 * result reached no one, or whose Done when does not hold, stays open.
 */
export const taskCloseHandler = (hostOf: HostOf) => (event: CoreEvent, context: HandlerContext): HandlerResult | undefined => {
	if (event.name !== 'task.close' || !context.project) return undefined;
	const root = context.project.root;
	const record = readRecord(root, event.task, context.env);
	if (!record) return undefined;
	const { thread, starter } = record.header;
	if (!thread && !starter) return undefined;
	const { agent, place } = sessionContext(context.env, context.project);
	const closing: Closing = { record, root, agent: agent?.agent.name, homes: place.reads, context, host: hostOf(context.env) };
	const report = thread ? reportInThread(thread, closing) : reportToStarter(starter!, closing);
	if (!report) return undefined;
	const { reported, ...result } = report;
	const role = agent?.role;
	const ends = reported && isDone(record) && endsWithTask(role, record) ? closeOwnSession(role, record, hostSessionOf(context.env), closing.host) : undefined;
	return ends ? { ...result, context: [result.context, ends].filter(Boolean).join('\n') } : result;
};

const RELEASE = /\brequest\s+release\b/;

export const agentsModule = {
	name: 'agents',
	// A prompt that brings a result starts Node also when the result is gone, to be stopped then. Any other prompt
	// does while a result waits for the session, which the shim sees by itself (src/core/waiting-results.ts).
	filters: { 'command.before': 'request[[:space:]]+release', 'prompt.submit': RESULT_PROMPT_FILTER },
	failClosed: ['command.before'],
	handlers: {
		'session.start': sessionStartHandler(agentHostOf),
		'prompt.submit': promptHandler(agentHostOf),
		'task.close': taskCloseHandler(agentHostOf),
		'command.before'(event) {
			if (event.name !== 'command.before' || !RELEASE.test(event.command)) return undefined;
			return {
				block:
					'kalfa agents refused: kalfa agents request release is the Operator\'s. A request that waits past its chain\'s hops waits for the Operator; tell the Operator its id. A text that only names the command goes in a file (Write tool), not on the command line.',
			};
		},
	},
} satisfies ModuleDefinition;
