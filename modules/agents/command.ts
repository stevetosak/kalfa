// `kalfa agents request`: the request threads between Agents (ADR 0005; threads.ts).
// A session acts as its Agent: the receiving Agent takes a thread, asks and
// answers; the asking Agent replies and marks it done; either side drops it.
// Each write is one commit in the Memory home, then a nudge to the other side
// (nudge.ts), which may start a request session for the thread; a done or a
// drop closes the thread's request sessions and brings the end of the thread
// to the session the Operator talks to (results.ts). `release` is the
// Operator's: the Module refuses it in an agent's shell (handlers.ts). `kalfa
// agents worker --for` gives a taken thread's work to a worker session, and `kalfa
// agents worker` gives one the work the Operator asked of this session (worker.ts).
// `kalfa agents orchestrator` gives work with several parts to an orchestrator session
// (orchestrator.ts); in such a session a new request and a new worker become
// parts of its Task.
import type { Adapter } from '../../src/adapters/adapter.ts';
import { type Agent, agentNamed, aRole, readRegistries, type Role, type TaskRole } from '../../src/core/agents.ts';
import { type AgentHost, agentHostOf, type HostOf } from '../../src/core/agent-host.ts';
import { isOperatorSession } from '../../src/core/delegation.ts';
import { KalfaError } from '../../src/core/errors.ts';
import type { HomeSyncOf } from '../../src/core/home-sync.ts';
import { hostSessionOf } from '../../src/core/host-session.ts';
import type { Place } from '../../src/core/memory/homes.ts';
import { withHomeLock } from '../../src/core/memory/home-lock.ts';
import { sessionContext } from '../../src/core/memory/session-layers.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import { loadProject } from '../../src/core/project.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { WORK_KINDS } from '../../src/core/work-kind.ts';
import { choiceOf, type Command, type CommandGroup, commandGroup, type ModuleCommands, parseCommandArgs, UsageError } from '../../src/cli/command.ts';
import { listAgents } from '../../src/cli/commands/agent.ts';
import type { Io } from '../../src/cli/io.ts';
import { jsonOption, printJson } from '../../src/cli/json.ts';
import { firstOf, plural, printDetail, printList, say } from '../../src/cli/output.ts';
import { goOnHere, heldSide, heldThread, knowsOthers, moveSide } from './elsewhere.ts';
import { addAgent, removeAgent } from './registry.ts';
import { closeSessions, type DeliveryDeps, deliverAll, deliveryLine, goOnNudge, leaveEnds, nudgesOf, recordDeliveries, renudgeDue, takeNudge } from './nudge.ts';
import { listPart, partsList, startOrchestrator, taskPart } from './orchestrator.ts';
import { applyVerb, checkWritable, heldBy, isLive, newThreadId, noteStep, openThread, readThread, type SessionRef, type Side, scanThreads, type Thread, type Verb, writeThread } from './threads.ts';
import { requestDetailJson, requestJson, threadDetail, threadItem, waitLine } from './view.ts';
import { bringTask, type StartDeps, type Started, type Work } from './start.ts';
import { startThreadWorker, startWorker, type WorkerDeps, type WorkerOrder } from './worker.ts';

interface Context {
	place: Place;
	/** Whether it runs in a repository. */
	inProject: boolean;
	agents: Agent[];
	/** The Agent this session acts as. */
	agent?: string;
	/** The home of that Agent, so the one of its threads. */
	agentHome?: string;
	/** The session's role, as its session host named it. */
	role?: Role;
	session?: SessionRef;
	/** The Operator talks to this session, so no nudge is typed into it, only the result of what it started, once it is free. */
	withOperator: () => boolean;
	host: () => AgentHost | undefined;
	/** What a nudge, or the end of a thread, needs to reach the other sessions. */
	delivery: () => DeliveryDeps;
}

function contextOf(io: Io, hostOf: HostOf): Context {
	const project = loadProject(io.cwd);
	let host: AgentHost | undefined | null = null;
	const { agent, place } = sessionContext(io.env, project);
	const agents = readRegistries(place.reads);
	const theHost = () => (host === null ? (host = hostOf(io.env)) : host);
	return {
		place,
		inProject: !!project,
		agents,
		agent: agent?.agent.name,
		agentHome: agent?.agent.home,
		role: agent?.role,
		session: hostSessionOf(io.env),
		withOperator: () => isOperatorSession({ project, env: io.env }, theHost),
		host: theHost,
		delivery: () => ({ host: theHost(), agents, env: io.env }),
	};
}

const now = () => new Date().toISOString();

const noAgent = 'this session has no Agent: run it in a repository an Agent owns, or with KALFA_AGENT from its session host';

/** The side this session acts on in `thread`; the Operator where it is neither Agent and `operatorMay`. */
function sideOf(thread: Thread, ctx: Context, operatorMay: boolean): Side {
	const own = ctx.agentHome === thread.home ? ctx.agent : undefined;
	if (own === thread.to) return 'receiver';
	if (own === thread.from.agent) return 'asker';
	if (operatorMay && !ctx.agent) return 'operator';
	throw new KalfaError(ctx.agent ? `this session is Agent ${ctx.agent}'s; '${thread.id}' is between ${thread.from.agent} and ${thread.to}` : noAgent);
}

async function textOf(io: Io): Promise<string | undefined> {
	return (await io.stdin()).trim() || undefined;
}

/** The parent of a new request: the thread named, else the one taken thread this session works on. */
function parentOf(ctx: Context, agent: string, named: string | undefined, threads: readonly Thread[]): Thread | undefined {
	if (named) {
		const parent = readThread(ctx.place.reads, named);
		if (parent.to !== agent || !isLive(parent)) throw new KalfaError(`--for names a live thread to Agent ${agent}; '${named}' is ${parent.status}, to ${parent.to}`);
		return parent;
	}
	const held = heldBy(threads.filter((t) => t.home === ctx.agentHome), agent, ctx.session);
	if (held.length > 1) throw new UsageError(`this session works on ${held.length} threads (${held.map((t) => t.id).join(', ')}); name the one this request serves with --for <id>`);
	return held[0];
}

/** Refuses a request to an Agent that does not exist, and one whose text would cross the boundary between the two homes (ADR 0004). */
function refuseCrossing({ agents, agent, agentHome, place }: Context, to: string): void {
	if (!agentNamed(agents, to)) throw new KalfaError(`no Agent ${to} in the registry\nAll of them: kalfa agents list`);
	if (!agentNamed(agents, to, agentHome)) {
		throw new KalfaError(`a request thread lies in the home of both its Agents, and one of ${agent} and ${to} has a Shared project, the other a Local one: no request goes between them (ADR 0004); tell the Operator, who carries it by hand`);
	}
	if (agentHome !== place.home) {
		throw new KalfaError(`Agent ${agent} has a Shared project, and this folder counts as a Local one, so no request of that Agent is written from here (ADR 0004): run it in the Agent's repository`);
	}
}

async function create(args: string[], io: Io, hostOf: HostOf): Promise<number> {
	const { values } = parseCommandArgs(args, { to: { type: 'string' }, summary: { type: 'string' }, for: { type: 'string' } });
	if (!values.to || !values.summary) throw new UsageError('give --to <agent> and --summary "<one line>", and the request on stdin');
	const ctx = contextOf(io, hostOf);
	if (!ctx.agent) throw new KalfaError(noAgent);
	refuseCrossing(ctx, values.to);
	const text = await textOf(io);
	if (!text) throw new UsageError('give the request on stdin: what, why, which commit, and the proof you need');
	const own = partsList(io.env);
	const { agent, session } = ctx;
	const { to, summary } = values;
	const { home, reads } = ctx.place;
	const thread = withHomeLock(home, () => {
		const parent = parentOf(ctx, agent, values.for, scanThreads(reads).threads);
		const thread = openThread({ id: newThreadId(reads, summary), home, summary, from: { agent, ...(session ? { session } : {}) }, to, text, at: now(), parent });
		writeThread(thread, `request new ${thread.id}: ${thread.from.agent} → ${thread.to}, hop ${thread.hops}`);
		return thread;
	});
	say(io, `Thread ${thread.id}: Agent ${thread.from.agent} asks Agent ${thread.to} (hop ${thread.hops}${thread.parent ? `, it serves ${thread.parent}` : ''}).`);
	if (own) io.out(listPart(own, { thread: thread.id }, io.env));
	if (thread.waits) {
		say(io, `It is past ${thread.hops - 1} requests in a chain, so ${waitLine(thread)}.`);
		return 0;
	}
	const deliveries = deliverAll(nudgesOf(thread, 'request', 'asker'), ctx.delivery());
	for (const line of recordDeliveries(thread, deliveries, true, now()).lines) say(io, line);
	say(io, ctx.withOperator() ? `Do not wait in this turn: a request session of Agent ${ctx.agent} answers its questions and checks the answer, and the end of the thread comes here as a later prompt.` : 'Do not wait in this turn: the answer comes as a later prompt.');
	return 0;
}

/** take, ask, reply, note, answer, done, drop, release: one message on one thread, then its nudges; a thread that ends closes its request sessions. */
function act(verb: Exclude<Verb, 'request'>, hostOf: HostOf) {
	return async (args: string[], io: Io): Promise<number> => {
		const { positionals } = parseCommandArgs(args, {}, true);
		const [id, ...words] = positionals;
		if (!id) throw new UsageError(`give the thread's id: kalfa agents request ${verb} <id>`);
		if (words.length && verb !== 'drop') throw new UsageError(`${verb} takes the id only; a text goes on stdin`);
		const ctx = contextOf(io, hostOf);
		const text = words.join(' ').trim() || (verb === 'take' || verb === 'release' ? undefined : await textOf(io));
		const { thread, side, next } = withHomeLock(ctx.place.home, () => {
			const thread = readThread(ctx.place.reads, id);
			const side = verb === 'release' ? 'operator' : sideOf(thread, ctx, verb === 'drop');
			const next = applyVerb(thread, verb, { side, by: side === 'operator' ? 'operator' : ctx.agent!, at: now(), text, session: ctx.session });
			writeThread(next, `request ${verb} ${id} (${side === 'operator' ? 'the Operator' : ctx.agent})`);
			return { thread, side, next };
		});
		say(io, `'${id}' is ${next.status} now.`);
		const deliveries = deliverAll(nudgesOf(next, verb, side, thread), ctx.delivery());
		const { thread: written, lines } = recordDeliveries(next, deliveries, verb === 'release', now());
		for (const line of lines) say(io, line);
		if (verb === 'done' || verb === 'drop') for (const line of [...leaveEnds(written, ctx.session, ctx.delivery()), ...closeSessions(written, ctx.host(), io.env)]) say(io, line);
		if (verb === 'take') {
			say(io, '');
			printDetail(io, threadDetail(next));
		}
		return 0;
	};
}

/** The Operator said to go on here with work that a session on another machine holds (elsewhere.ts). */
const hereOption = { here: { type: 'boolean' } } as const;
const workerOptions = { ...hereOption, branch: { type: 'string' }, base: { type: 'string' }, name: { type: 'string' }, 'done-when': { type: 'string' }, kind: { type: 'string' }, repo: { type: 'string' } } as const;

const kindHelp: [string, string] = ['--kind', `the kind of the work, for its Task and the first prompt: ${WORK_KINDS.join(', ')}`];

/** The options and the goal's words of a worker's start. */
interface WorkerArgs {
	values: { branch?: string; base?: string; name?: string; 'done-when'?: string; kind?: string; repo?: string; here?: boolean };
	words: string[];
}

/** What a worker's start takes after the command and the thread. */
const ORDER = '--branch <name> (or --name <name>, for work with no file of the repository as its result) "<goal>" --done-when "<finish line>"';

const onOneLine = (text = ''): string => text.replace(/\s+/g, ' ').trim();

/** The goal in the words and the finish line of new work; `undefined` when one of them is missing. Work that goes on here (`here`) has them, and its kind, in its Task. */
function workOf(values: { 'done-when'?: string; kind?: string; here?: boolean }, words: readonly string[]): Work | undefined {
	const kind = choiceOf('kind', values.kind, WORK_KINDS);
	const work = { goal: onOneLine(words.join(' ')), doneWhen: onOneLine(values['done-when']), ...(kind && { kind }) };
	return (work.goal && work.doneWhen) || (values.here && !work.goal && !work.doneWhen && !kind) ? work : undefined;
}

/** The order in the options and the goal's words; `undefined` when a part of it is missing. */
function orderOf({ branch, base, name, ...values }: { branch?: string; base?: string; name?: string; 'done-when'?: string; kind?: string; here?: boolean }, words: readonly string[]): WorkerOrder | undefined {
	if (name !== undefined && (branch !== undefined || base !== undefined)) throw new UsageError('--name starts a worker with no branch, so it goes with neither --branch nor --base');
	const work = workOf(values, words);
	if (!work) return undefined;
	if (name) return { name, ...work };
	return branch ? { branch, base, ...work } : undefined;
}

/**
 * A worker works in the repository of its Agent, so no option names one. A
 * session that loaded the skills before 2026-12-13 still gives `--repo`: the
 * key of that repository changes nothing, and another one is refused, so its
 * work never starts in the wrong repository.
 */
function checkOldRepo(repo: string | undefined, agent: Agent, io: Io): void {
	if (repo === undefined || !agent.store) return;
	if (repo !== agent.store) {
		throw new KalfaError(`a worker of Agent ${agent.name} works in the Agent's repository, ${agent.store}, not in ${repo}; work in another Agent's repository is a request to that Agent (kalfa agents request new)`);
	}
	say(io, "--repo is not needed any more: a worker works in the repository of this session's Agent.");
}

/** What a start asks of the machine it runs on: its harnesses, its session host, and the sync that brings in a Task of another one. */
interface Machine {
	adapters: ReadonlyMap<string, Adapter>;
	hostOf: HostOf;
	homeSyncOf?: HomeSyncOf;
}

/** What the start of a session with the role `role` needs from this session's machine; refused without a host that knows Agents. */
function startDeps(ctx: Context, io: Io, role: TaskRole): StartDeps {
	const host = ctx.host();
	if (!host) throw new KalfaError(`${aRole(role)} session needs a session host with Agents (booster) on this machine`);
	return { host, env: io.env, settings: loadSettings(io.env), place: ctx.place, now: now() };
}

/** What a worker start needs; refused in a worker session. */
function workerDeps(ctx: Context, io: Io, adapters: ReadonlyMap<string, Adapter>): WorkerDeps {
	if (ctx.role === 'worker') throw new KalfaError('a worker session starts no workers: its Task is its work');
	return { ...startDeps(ctx, io, 'worker'), adapters };
}

/** Says what a start made, and where the worker's close reports. */
function printStart(io: Io, agent: Agent, started: Started, noted: string, report: string): void {
	for (const note of started.notes) say(io, note);
	say(io, `Started worker session ${started.session} of Agent ${agent.name} in ${started.dir} on Task ${started.task}${noted}.`);
	say(io, `${report}: do not wait in this turn.`);
}

/** Gives the work of a taken thread to a worker session in the Agent's repository. */
async function threadWorker(id: string, { values, words }: WorkerArgs, io: Io, machine: Machine): Promise<number> {
	const order = orderOf(values, words);
	if (!order) throw new UsageError(`give kalfa agents worker --for ${id} ${ORDER}`);
	const ctx = contextOf(io, machine.hostOf);
	const thread = readThread(ctx.place.reads, id);
	if (sideOf(thread, ctx, false) !== 'receiver') throw new KalfaError(`only the receiving Agent, ${thread.to}, gives '${id}' to a worker`);
	checkWritable(thread);
	const agent = agentNamed(ctx.agents, thread.to, thread.home)!;
	const deps = { ...workerDeps(ctx, io, machine.adapters), here: values.here };
	checkOldRepo(values.repo, agent, io);
	for (const line of await bringTask(agent, 'worker', order, deps, machine.homeSyncOf)) say(io, line);
	const { started, note, moves } = startThreadWorker(thread, agent, order, ctx.session, deps);
	let noted = '; the thread notes it';
	try {
		if (moves) moveSide(thread, 'receiver', ctx.session!);
		noteStep(thread.home, id, { by: agent.name, at: now(), text: note }, `worker ${started.session}`);
	} catch (error) {
		// The worker runs already, so its start is told in any case.
		if (!(error instanceof KalfaError)) throw error;
		noted = `, but the thread does not note it: ${error.message}`;
	}
	printStart(io, agent, started, noted, ctx.withOperator() ? 'Its Task close writes the result in the thread, and a request session checks it and answers' : 'Its Task close writes the result in the thread and nudges this session');
	return 0;
}

/** Gives work the Operator asked of this session to a worker session, with no request thread. */
async function ownWorker({ values, words }: WorkerArgs, io: Io, machine: Machine): Promise<number> {
	const order = orderOf(values, words);
	if (!order) throw new UsageError(`give ${ORDER}`);
	const ctx = contextOf(io, machine.hostOf);
	if (!ctx.agent) throw new KalfaError(noAgent);
	if (ctx.role === 'request') throw new KalfaError("a request session gives its thread's work to a worker: kalfa agents worker --for <id>");
	const deps = { ...workerDeps(ctx, io, machine.adapters), here: values.here };
	if (!ctx.session) throw new KalfaError(`run it in a session of ${deps.host.name}: the result of the worker's Task is for the session that starts it`);
	const agent = agentNamed(ctx.agents, ctx.agent, ctx.agentHome)!;
	checkOldRepo(values.repo, agent, io);
	const own = partsList(io.env);
	for (const line of await bringTask(agent, 'worker', order, deps, machine.homeSyncOf)) say(io, line);
	const started = startWorker({ starter: ctx.session }, agent, order, deps);
	printStart(io, agent, started, '', 'Its Task close tells this session the result, as a later prompt');
	if (own) io.out(listPart(own, taskPart(own, started.task, mainCheckout(started.dir)), io.env));
	return 0;
}

/** `kalfa agents worker`: with `--for`, the work of that request, else what the Operator asked of this session. */
async function giveWork(args: string[], io: Io, machine: Machine): Promise<number> {
	const { values, positionals: words } = parseCommandArgs(args, { ...workerOptions, for: { type: 'string' } }, true);
	const { for: id, ...order } = values;
	return id === undefined ? ownWorker({ values: order, words }, io, machine) : threadWorker(id, { values: order, words }, io, machine);
}

/** The form of the old name `kalfa request worker <id>`, with the id as the first word. */
async function threadWorkerOnce(args: string[], io: Io, machine: Machine): Promise<number> {
	const { values, positionals } = parseCommandArgs(args, workerOptions, true);
	const [id, ...words] = positionals;
	if (!id) throw new UsageError(`give the request's id, and ${ORDER}`);
	return threadWorker(id, { values, words }, io, machine);
}

const FOR_THE_OPERATOR = "only a session the Operator talks to starts an orchestrator: an Agent's main session, or one with no role in the Agent's repository";

/** Gives work with several parts, which the Operator asked of this session, to an orchestrator session. */
async function orchestrate(args: string[], io: Io, { hostOf, homeSyncOf }: Omit<Machine, 'adapters'>): Promise<number> {
	const { values, positionals } = parseCommandArgs(args, { ...hereOption, name: { type: 'string' }, plan: { type: 'string' }, 'done-when': { type: 'string' }, kind: { type: 'string' } }, true);
	const work = workOf(values, positionals);
	if (!values.name || !work) throw new UsageError('give --name <name> "<goal>" --done-when "<finish line>"');
	const ctx = contextOf(io, hostOf);
	if (!ctx.agent) throw new KalfaError(noAgent);
	if (ctx.role && ctx.role !== 'main') throw new KalfaError(`${FOR_THE_OPERATOR}; the role of this one is ${ctx.role}`);
	const deps = { ...startDeps(ctx, io, 'orchestrator'), here: values.here };
	if (!ctx.session || !ctx.withOperator()) throw new KalfaError(`${FOR_THE_OPERATOR}, that ${deps.host.name} runs`);
	const agent = agentNamed(ctx.agents, ctx.agent, ctx.agentHome)!;
	const order = { name: values.name, ...work, plan: values.plan };
	for (const line of await bringTask(agent, 'orchestrator', order, deps, homeSyncOf)) say(io, line);
	const started = startOrchestrator(ctx.session, agent, order, deps);
	for (const note of started.notes) say(io, note);
	say(io, `Started orchestrator session ${started.session} of Agent ${agent.name} in ${started.dir} on Task ${started.task}.`);
	say(io, 'It asks the Operator in its own session. Its Task close tells this session the result, as a later prompt: do not wait in this turn.');
	return 0;
}

/**
 * Sends again the nudge of each thread whose receiver has not taken it for a
 * while: of every home when it runs outside a repository, as the session host
 * does, else of the home this project's threads are in. With an id it is that
 * thread alone, at once.
 */
async function nudge(args: string[], io: Io, hostOf: HostOf): Promise<number> {
	const { values, positionals } = parseCommandArgs(args, hereOption, true);
	const [id] = positionals;
	if (positionals.length > 1 || (values.here && !id)) throw new UsageError(`give ${values.here ? 'the id of the thread that goes on here' : 'one id, or none for every thread that is due'}`);
	const ctx = contextOf(io, hostOf);
	if (id) return nudgeOne(readThread(ctx.place.reads, id), !!values.here, ctx, io);
	let others: boolean | undefined;
	const due = scanThreads(ctx.inProject ? [ctx.place.home] : ctx.place.reads).threads.filter((t) => renudgeDue(t, Date.now(), () => (others ??= knowsOthers(io.env))));
	if (!due.length) return 0;
	const host = ctx.host();
	if (!host) {
		say(io, `${due.length} thread(s) not taken, and no session host with Agents (booster) to nudge their receivers`);
		return 0;
	}
	for (const thread of due) {
		const deliveries = deliverAll([takeNudge(thread)], ctx.delivery());
		for (const line of recordDeliveries(thread, deliveries, true, now()).lines) say(io, `${thread.id}: ${line}`);
	}
	return 0;
}

/** One thread, by its id: the nudge to take it, or a request session here for the side that a session on another machine holds. */
function nudgeOne(thread: Thread, here: boolean, ctx: Context, io: Io): number {
	if (!isLive(thread)) throw new KalfaError(`'${thread.id}' is ${thread.status}`);
	if (thread.waits) throw new KalfaError(`'${thread.id}': ${waitLine(thread)}`);
	const held = heldSide(thread, io.env);
	if (!held && thread.status !== 'open') throw new KalfaError(`no session on another machine holds '${thread.id}', and the next step of each side nudges the other one by itself`);
	const notes = held ? goOnHere(heldThread(thread, held.by, `kalfa agents request nudge ${thread.id} --here`), here, io.env) : [];
	checkWritable(thread);
	for (const line of notes) say(io, line);
	const deliveries = deliverAll([held ? goOnNudge(thread, held.side) : takeNudge(thread, here)], ctx.delivery());
	const [delivery] = deliveries;
	if (!held) for (const line of recordDeliveries(thread, deliveries, true, now()).lines) say(io, line);
	else say(io, deliveryLine(delivery!));
	// The end of a request goes to the session that asked for it, so this one has that now, when there is one.
	if (held && delivery?.how === 'started') moveSide(thread, held.side, held.side === 'asker' && ctx.session ? ctx.session : delivery.session, delivery.session);
	return delivery?.how === 'none' ? 1 : 0;
}

async function list(args: string[], io: Io, hostOf: HostOf): Promise<number> {
	const { values } = parseCommandArgs(args, { ...jsonOption, all: { type: 'boolean' } });
	const ctx = contextOf(io, hostOf);
	const scan = scanThreads(ctx.place.reads);
	const threads = values.all ? scan.threads : scan.threads.filter(isLive);
	if (values.json) {
		printJson(io, { requests: threads.map(requestJson), problems: scan.problems });
		return 0;
	}
	const ended = scan.threads.filter((thread) => !isLive(thread)).length;
	const { shown, left } = firstOf(threads, values.all, 'live requests');
	printList(io, {
		title: ['Requests', `${scan.threads.length - ended} live, ${ended} ended`],
		groups: [{ items: shown.map((thread) => threadItem(thread, io.env)) }],
		left: [...left, ...(ended && !values.all ? [`${plural(ended, 'ended request')} left out: --all`] : [])],
	});
	for (const problem of scan.problems) io.err(`kalfa: thread left out: ${problem}`);
	return 0;
}

async function show(args: string[], io: Io, hostOf: HostOf): Promise<number> {
	const { values, positionals } = parseCommandArgs(args, jsonOption, true);
	const [id] = positionals;
	if (!id || positionals.length > 1) throw new UsageError("give one thread's id");
	const thread = readThread(contextOf(io, hostOf).place.reads, id);
	if (values.json) printJson(io, { request: requestDetailJson(thread) });
	else printDetail(io, threadDetail(thread));
	return 0;
}

/** The branch of the agents Module: the registry, the request threads, the workers and the orchestrators. */
export const agentsCommands = (adapters: ReadonlyMap<string, Adapter>, homeSyncOf?: HomeSyncOf): ModuleCommands =>
	commandGroup({
		name: 'agents',
		summary: 'Who owns which repository, and the requests between them',
		commands: [listAgents, addAgent, removeAgent, requestCommand(), workerCommand(adapters, agentHostOf, homeSyncOf), orchestratorCommand(agentHostOf, homeSyncOf)],
	});

export function requestCommand(hostOf: HostOf = agentHostOf): CommandGroup {
	return commandGroup({
		name: 'request',
		old: 'request',
		commands: [
			{ name: 'list', audience: 'person', summary: 'The requests between Agents that go on', usage: '[--all] [--json]', options: [['--all', 'those that ended too']], run: (args, io) => list(args, io, hostOf) },
			{ name: 'show', audience: 'person', summary: 'One request, with what each side wrote', usage: '<id> [--json]', run: (args, io) => show(args, io, hostOf) },
			{ name: 'release', audience: 'person', summary: 'Let a request go on that waits for you', usage: '<id>', about: 'Yours alone: an agent is refused it. A request past the third one of its chain waits for it.', run: act('release', hostOf) },
			{ name: 'new', audience: 'agent', summary: 'Ask another Agent for work that it owns', usage: '--to <agent> --summary "<one line>" [--for <thread>]', about: 'The request comes on stdin: what, why, which commit, the proof wanted.', run: (args, io) => create(args, io, hostOf) },
			{ name: 'take', audience: 'agent', summary: 'Take a request: the proof of delivery', usage: '<id>', about: 'For the receiving Agent, at once.', run: act('take', hostOf) },
			{ name: 'ask', audience: 'agent', summary: 'Ask the Agent back', usage: '<id>', about: 'For the receiving Agent; the question comes on stdin.', run: act('ask', hostOf) },
			{ name: 'note', audience: 'agent', summary: 'Note a step of the work', usage: '<id>', about: 'For the receiving Agent; the step comes on stdin.', run: act('note', hostOf) },
			{ name: 'answer', audience: 'agent', summary: 'Answer a request, with the proof', usage: '<id>', about: 'For the receiving Agent; the answer with its proof comes on stdin.', run: act('answer', hostOf) },
			{ name: 'reply', audience: 'agent', summary: 'Reply to a question', usage: '<id>', about: 'For the asking Agent; the reply comes on stdin.', run: act('reply', hostOf) },
			{ name: 'done', audience: 'agent', summary: 'Close a request once its proof is checked', usage: '<id>', about: 'For the asking Agent.', run: act('done', hostOf) },
			{ name: 'drop', audience: 'agent', summary: 'Drop a request, with the reason', usage: '<id> "<why>"', about: 'For either side.', run: act('drop', hostOf) },
			{
				name: 'nudge',
				audience: 'program',
				summary: 'Nudge each Agent that has not taken its request',
				usage: '[<id> [--here]]',
				about: 'It nudges each receiver that has not taken its thread for 5 minutes, or the one of <id> at once.',
				options: [['--here', "after the Operator's yes: a request session on this machine goes on with a thread that one on another machine holds"]],
				run: (args, io) => nudge(args, io, hostOf),
			},
		],
	});
}

/** A worker session for work the Operator asked of this session, or with `--for` for that of a taken thread. */
export function workerCommand(adapters: ReadonlyMap<string, Adapter>, hostOf: HostOf = agentHostOf, homeSyncOf?: HomeSyncOf): Command {
	const machine = { adapters, hostOf, homeSyncOf };
	return {
		name: 'worker',
		audience: 'agent',
		summary: 'Give work to a worker session, as a Task',
		usage: [
			'--branch <name> [--base <ref>] "<goal>" --done-when "<finish line>" [--kind <kind>]',
			'--name <name> "<goal>" --done-when "<finish line>" [--kind <kind>]',
			'--for <request> …',
			'--branch <name> | --name <name> --here',
		],
		about: "The worker runs in this Agent's repository. Its result comes to this session as a prompt of its own, and a worker whose Done when holds closes its session.",
		options: [
			['--branch', "a worktree of its own on that branch, from origin's default branch or --base"],
			['--name', 'work with no file of the repository as its result, such as research, a diagnosis or an install: no branch and no worktree; the session runs in the main checkout, changes no file there, and its result is the answer in the Task Record'],
			kindHelp,
			['--for', 'the receiving Agent: the work of a request it took, with --branch or --name as above; its close reports in the thread'],
			['--here', "after the Operator's yes: go on here with the open Task of a worker on another machine; with --for, also with a request that a session there holds"],
		],
		old: [{ name: 'worker' }, { name: 'request worker', run: (args, io) => threadWorkerOnce(args, io, machine) }],
		run: (args, io) => giveWork(args, io, machine),
	};
}

/** An orchestrator session for work with several parts that the Operator asked of this session. */
export function orchestratorCommand(hostOf: HostOf = agentHostOf, homeSyncOf?: HomeSyncOf): Command {
	return {
		name: 'orchestrator',
		audience: 'agent',
		summary: 'Give work with several parts to an orchestrator session',
		usage: [
			'--name <name> [--plan <path>] "<goal>" --done-when "<finish line>" [--kind <kind>]',
			'--name <name> --here',
		],
		about: 'For a session the Operator talks to. The parts are workers and requests, and the result comes to this session as a prompt of its own. After a start that the host refused, the same command runs again with the same Task.',
		options: [kindHelp, ['--here', "after the Operator's yes: go on here with the open Task of an orchestrator on another machine"]],
		old: [{ name: 'orchestrator' }],
		run: (args, io) => orchestrate(args, io, { hostOf, homeSyncOf }),
	};
}
