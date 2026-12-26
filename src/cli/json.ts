// The JSON that `--json` prints, for other programs: one document on one line,
// with the number of its shape. Every shape is here, because another program's
// code depends on it: a new field keeps the number; a field that goes away or
// changes its meaning raises it. An absent value has no key. Text output is
// for people and may change at any time.
//
// The number is one for all documents:
// - 2 (2026-12-13): `repositories` left the Agents of `kalfa agents list`; the
//   Store is the one repository of an Agent. No other document changed. A
//   reader of 1 that checks the number, as booster does, refuses every document
//   until it knows 2. With 1 kept, it would read each Agent as the owner of no
//   repository and say nothing.
// - 1: the first shape.
import type { Agent } from '../core/agents.ts';
import type { NotesPlace } from '../core/memory/notes.ts';
import type { Kept } from '../core/planner/note-files.ts';
import { type BoosterBlock, type Note, type NotePart, type NoteState, type Topic, type TopicPart } from '../core/planner/note.ts';
import type { NoteLayer, NotePlace } from '../core/planner/note-places.ts';
import type { Conflict } from '../core/planner/note-store.ts';
import type { ModuleEntry } from '../core/module-catalog.ts';
import type { ModuleSwitch } from '../core/modules.ts';
import { openAnywhere, type Plan, type PlanPart, type PlanStatus, type PlanStep, type Progress, progressOf, type StepState } from '../core/plans.ts';
import { nextLine, type Parts, type TaskRecord } from '../core/task-record.ts';
import { lastWrite } from '../core/task-store.ts';
import type { WorkKind } from '../core/work-kind.ts';
import type { PartState } from '../modules/parts.ts';
import type { Io } from './io.ts';

export const JSON_SCHEMA = 2;

export const jsonOption = { json: { type: 'boolean' } } as const;

/** Prints one JSON document. */
export function printJson(io: Io, document: Record<string, unknown>): void {
	io.out(JSON.stringify({ schema: JSON_SCHEMA, ...document }));
}

/** Parts in the order they were written; an object would lose it in some readers. */
export interface PartJson {
	name: string;
	text: string;
}

/** `kalfa planner task list --json`: `{ schema, tasks: TaskJson[] }`. */
export interface TaskJson {
	id: string;
	goal: string;
	status: 'open' | 'closed';
	branch?: string;
	/** The Plan's path from the repository root. */
	plan?: string;
	doneWhen?: string;
	/** The kind of work; absent where nobody named it. */
	kind?: WorkKind;
	/** The request thread a worker session's Task does the work of. */
	thread?: string;
	/** The session that started the Task's worker or orchestrator for the Operator's own work. */
	starter?: HostSessionJson;
	/** The session that has the Task as its own where the Task has no `branch`: an orchestrator (the Task has `parts`) or a worker that was started with a name (it has none). The last one where it started more than once, also after the Task closed. Absent for any other Task, whose session is the one on its branch, and for an orchestrator's Task from before 2026-12-13 that its session has not written since. */
	session?: HostSessionJson;
	/** The local day; `startedAt` is the exact time. */
	started: string;
	/** ISO 8601 in UTC, as every `…At` and `…Times` here; absent for a Task started before 2026-12-12. */
	startedAt?: string;
	/** The local day; `closedAt` is the exact time. */
	closed?: string;
	/** Absent while the Task is open, and for one closed before 2026-12-12. */
	closedAt?: string;
	reconciled?: string;
	/** The absolute path of the Task Record: in the project's layer of the Memory home, or in the main checkout of a repository whose records have not moved there. */
	record: string;
	/** When the Task Record was last written, ISO 8601 in UTC. */
	updated: string;
	sectionTitles: string[];
	/** When each Section of `sectionTitles` closed, in the same order; null for one closed before 2026-12-12. */
	sectionTimes: (string | null)[];
	/** The first line of the Next part: the close's, else the last Section's. */
	next?: string;
}

/** A part of an orchestrator's work: the Task of one of its workers, or a request thread it sent. Its state is read from the part's own record when the command runs. */
export interface WorkPartJson {
	kind: 'task' | 'thread';
	/** The Task's id (`kalfa planner task show`), or the thread's (`kalfa agents request show`). */
	id: string;
	/** `open` or `closed` for a Task, a thread's status for a thread; absent when the record cannot be read. */
	status?: string;
	/** The Task's goal, or the request's summary. */
	title?: string;
	/** A closed Task: `holds`, `not met` or `not answered`. */
	verdict?: string;
	/** A Task: the first line of its Next. */
	next?: string;
	/** A thread: the Agent that received the request. */
	to?: string;
	/** A thread: `operator` while it waits for the Operator's release. */
	waits?: 'operator';
	/** Why the record cannot be read; `kind` and `id` are all that is known then. */
	problem?: string;
}

/** A closed Section: its parts, and where it was made; absent in one from before 2026-12-13. */
export interface SectionJson {
	title: string;
	parts: PartJson[];
	/** The machine it closed on. */
	machine?: string;
	/** The commit that was checked out there; absent in a checkout without one. */
	commit?: string;
	/** How many commits up to `commit` no remote branch had. */
	unpushed?: number;
}

/** `kalfa planner task show --json`: `{ schema, task: TaskDetailJson }`. */
export interface TaskDetailJson extends TaskJson {
	/** The parts of an orchestrator's Task, in the order they started; absent for any other Task. */
	parts?: WorkPartJson[];
	sections: SectionJson[];
	/** The closing parts. */
	close?: PartJson[];
}

export interface StepJson {
	state: StepState;
	text: string;
	label: string;
	/** Line in the file (1-based). */
	line: number;
	subItems: StepJson[];
}

/** The first open step of a Plan or a part, and its first open sub-item. */
export interface NextStepJson {
	label: string;
	line: number;
	subItem?: { label: string; line: number };
}

export interface PlanPartJson {
	/** The `##` heading; none for the steps above the first one. */
	group?: string;
	line: number;
	doneWhen?: string;
	progress: Progress;
	next?: NextStepJson;
}

/** `kalfa planner plan list --json`: `{ schema, plans: PlanJson[], problems: string[] }`. */
export interface PlanJson {
	path: string;
	title: string;
	status: PlanStatus;
	progress: Progress;
	next?: NextStepJson;
	parts: PlanPartJson[];
}

/** `kalfa planner plan show --json`: `{ schema, plan: PlanDetailJson }`, with every step, not only the open ones. */
export interface PlanDetailJson extends PlanJson {
	parts: (PlanPartJson & { steps: StepJson[] })[];
}

/** `kalfa defer list --json`: `{ schema, items: DeferredJson[], problems: string[] }`. */
export interface DeferredJson {
	id: string;
	layer: 'personal' | 'project';
	/** The project key; the Personal layer has none. */
	key?: string;
	status: 'open' | 'taken' | 'dropped';
	summary: string;
	created: string;
	/** What brings it back: only reported, it never starts the work. */
	condition?: string;
	closed?: string;
}

/** `kalfa defer show --json`: `{ schema, item: DeferredDetailJson }`. */
export interface DeferredDetailJson extends DeferredJson {
	/** Markdown. */
	body: string;
}

/** `kalfa agents list --json`: `{ schema, registry, agents: AgentJson[], problems: string[] }`; `registry` is the file's absolute path. */
export interface AgentJson {
	name: string;
	/** The project key of its Store, the one repository it owns; absent until the Agent has one. */
	store?: string;
	/** The live systems it owns. */
	systems: string[];
}

export const agentJson = ({ name, store, systems }: Agent): AgentJson => ({ name, store, systems });

/**
 * `kalfa notes --json`: `{ schema, places: NotesPlaceJson[], problems: string[] }`,
 * a place per folder in the order they were given, or with `--all` every place
 * that holds notes.
 */
export interface NotesPlaceJson {
	/** The absolute path of the folder that was asked for; absent with `--all`. */
	folder?: string;
	/** The project key; absent for the place of what belongs to no repository, a folder that is gone included. */
	key?: string;
	/** The absolute path of the folder for the notes, one JSON file each; it may not be there yet. */
	dir: string;
	/** Whether what is written there goes to the Operator's other machines. */
	shared: boolean;
}

export const notesPlaceJson = ({ folder, key, dir, shared }: NotesPlace & { folder?: string }): NotesPlaceJson => ({ folder, key, dir, shared });

/**
 * A Note (ADR 0006). `kalfa planner note list --json`: `{ schema, machine, notes:
 * NoteJson[], topics: TopicJson[], places: NoteFolderJson[], problems: string[] }`;
 * `show`, `add` and `change`: `{ schema, note: NoteJson }`; `apply`: `{ schema,
 * notes, topics }` with what it added or changed. `machine` is the name that this
 * machine has in `ready` and `made` of what is written here.
 */
export interface NoteJson {
	id: string;
	/** Names the text of its file: what a change gives as `base`. */
	version: string;
	/** `machine` is for what is of no one project and stays on this machine. */
	layer: NoteLayer;
	/** The project key; on a Note of no project's layer only where the file says it. */
	key?: string;
	/** Whether it goes to the Operator's other machines. */
	shared: boolean;
	state: NoteState;
	/** The Operator's own words, the newest first. Each time is as it was written, also one with nine digits behind the second. */
	words: { text: string; written: string }[];
	title?: string;
	/** Markdown. */
	body?: string;
	goal?: string;
	doneWhen?: string;
	/** The kind of work; absent where nobody named it. */
	kind?: WorkKind;
	/** The id of its topic. */
	topic?: string;
	/** What brings it back: only reported, it never starts the work. */
	condition?: string;
	/** What the Operator gave it themselves. */
	yours: NotePart[];
	task?: { id: string; key?: string };
	/** The Operator's yes, and the machine that starts the work. */
	ready?: { at: string; machine?: string };
	/** A day where no time is known, as in `made`. */
	closed?: { at: string; result?: string };
	made: { at: string; machine?: string };
	/** booster's own fields, as it wrote them. */
	booster?: BoosterBlock;
}

/** A group of Notes. */
export interface TopicJson {
	id: string;
	version: string;
	layer: NoteLayer;
	key?: string;
	shared: boolean;
	name: string;
	about?: string;
	yours: TopicPart[];
	made: string;
	booster?: BoosterBlock;
}

/** A folder for Notes; it may not be there yet. */
export interface NoteFolderJson {
	layer: NoteLayer;
	key?: string;
	shared: boolean;
	/** The absolute path. */
	dir: string;
	/** What is written there: 1 the cards and deferred items from before the Note, 2 Notes. */
	form: 1 | 2;
	/** The folders given with `--folder` whose Notes lie there, as absolute paths; absent when there is none. */
	folders?: string[];
}

/** With the exit code 3: `{ schema, conflicts: NoteConflictJson[] }`. Nothing was written. */
export interface NoteConflictJson {
	/** `topic-<id>` for a topic. */
	id: string;
	/** `home`: its text would land in another home than `expectedHome` names. */
	why: 'changed' | 'gone' | 'home';
	/** The Note, or the topic, as it is now; absent when there is none. */
	note?: NoteJson;
	topic?: TopicJson;
}

const keptJson = ({ value, version, place }: Kept<Note | Topic>) => ({ id: value.id, version, layer: place.layer, key: place.key ?? value.key, shared: place.shared });

export function noteJson(kept: Kept<Note>): NoteJson {
	const { state, words = [], title, body, goal, doneWhen, kind, topic, condition, yours = [], task, ready, closed, made, booster } = kept.value;
	return { ...keptJson(kept), state, words, title, body, goal, doneWhen, kind, topic, condition, yours, task, ready, closed, made, booster };
}

export function topicJson(kept: Kept<Topic>): TopicJson {
	const { name, about, yours = [], made, booster } = kept.value;
	return { ...keptJson(kept), name, about, yours, made, booster };
}

export const noteFolderJson = ({ layer, key, shared, dir }: NotePlace, form: 1 | 2, folders?: string[]): NoteFolderJson => ({ layer, key, shared, dir, form, folders });

export const noteConflictJson = ({ id, why, note, topic }: Conflict): NoteConflictJson => ({ id, why, note: note && noteJson(note), topic: topic && topicJson(topic) });

/** A session in its host, as a request thread or a Task Record names it. */
export interface HostSessionJson {
	host: 'booster' | 'herdr';
	id: string;
	/** The machine it runs on, whose host alone knows its id; absent in a name from before 2026-12-13, which is this machine's. */
	machine?: string;
}

/** A session in work on one of the Operator's machines. */
export interface WorkSessionJson {
	role: 'worker' | 'request' | 'orchestrator';
	host: 'booster' | 'herdr';
	/** The host's id of the session, on its own machine. */
	id: string;
	/** The project key of the repository it works in. */
	project: string;
	/** The Task of a worker or an orchestrator. */
	task?: string;
	/** The request threads of a request session. */
	threads?: string[];
}

/**
 * `kalfa sync machines --json`: `{ schema, syncs, machines: MachineJson[], problems: string[] }`,
 * this machine first. One of them is in use: the machine where the Operator typed
 * last (ADR 0004). On a machine that does not sync it is this one alone.
 */
export interface MachineJson {
	name: string;
	/** Whether it is this machine. */
	here: boolean;
	'in-use': boolean;
	/** When its Shared home was last in step with the remote. */
	synced?: string;
	/** When the Operator last typed a prompt there. */
	prompt?: string;
	/** When another machine last said this of itself, by its own clock. */
	said?: string;
	/** The sessions in work there, those of a Local project left out; absent when they are not known. */
	sessions?: WorkSessionJson[];
	/** Why what the machine says cannot be read here. */
	problem?: string;
	/** Another machine whose kalfa cannot read a Shared home of this format: it takes nothing in before it is updated. */
	'old-kalfa'?: true;
}

/**
 * `kalfa sync run --json` and `kalfa sync state --json`: `{ schema, ...SyncStateJson }`,
 * how the sync of this machine stands (ADR 0004). `state` reads this machine's own
 * files and asks no remote. The exit code is 0 whenever the document is printed,
 * also when a person has to act; a wrong command line has none and exits 2.
 */
export interface SyncStateJson {
	/** False on a machine that does not sync, and then there is nothing else. */
	syncs: boolean;
	/**
	 * `in-step`: the last sync came to its end and nothing waits here. `waiting`:
	 * something does, and the next one goes on with it. `offline`: the remote did
	 * not answer or did not take it, and the next one tries again. `blocked`: a
	 * person has to act (`block`).
	 */
	state?: 'in-step' | 'waiting' | 'offline' | 'blocked';
	block?: SyncBlockJson;
	/** With `waiting` and `offline`: why the last sync did not come to its end, as a line. */
	reason?: string;
	/** Whether another process is at a sync now; what `run` was asked for then waits for the next one. */
	busy?: boolean;
	/** When a sync last did all it was to do, last asked the remote, and last had all of the remote here. */
	synced?: string;
	tried?: string;
	taken?: string;
	/** The commits that the remote has not yet. */
	waiting?: number;
	/**
	 * The checkouts here whose unfinished code does not go to the other machines,
	 * whatever `state` says. It is as new as the last look at each one: a run that
	 * reaches the remote looks again at those in the list, and one with `--code` at
	 * every checkout.
	 */
	'code-held'?: CodeHeldJson[];
	/** The names of the other machines whose kalfa is too old for this Shared home. */
	'old-kalfa-on'?: string[];
	/** Only after `run`: the paths in the Shared home that it changed, and the commits it sent. */
	changed?: string[];
	sent?: number;
}

export interface CodeHeldJson {
	/** The project by its key, and the root of the checkout. */
	project: string;
	path: string;
	branch?: string;
	/** The open Task on that branch. */
	task?: string;
	/** Why it stays, as a line; of a secret the file and the rule, never the text. */
	reason: string;
}

/** What waits for a person. A new kind can come, so a reader takes one that it does not know as `other`. */
export interface SyncBlockJson {
	/**
	 * `old-kalfa`: the Shared home has a newer format than the kalfa here knows.
	 * `merge`: two texts have to be joined. `secret`: the scan found something in
	 * what waits. `file`: a file here cannot be read. `remote`: the remote is not
	 * private, is not there, or refuses the key or the push. `name`: two machines
	 * have one name. `settings`: the settings or the Shared home are not right.
	 */
	kind: 'old-kalfa' | 'merge' | 'secret' | 'file' | 'remote' | 'name' | 'settings' | 'other';
	reason: string;
	/** What a person does about it, where the reason does not say so. */
	'way-out'?: string;
	/** When it began. The same kind with the same files is one block, over syncs that did not reach the remote too. */
	since: string;
	/** For `merge`, `secret` and `file`: the paths in the Shared home; none where it is no file. */
	files?: string[];
}

/** One message of a request thread. */
export interface RequestMessageJson {
	/** request, take, ask, reply, answer, done, drop or release. */
	verb: string;
	/** An Agent's name, or `operator`. */
	by: string;
	at: string;
	text?: string;
}

/** `kalfa agents request list --json`: `{ schema, requests: RequestJson[], problems: string[] }` (ADR 0005). */
export interface RequestJson {
	id: string;
	summary: string;
	from: { agent: string; session?: HostSessionJson };
	to: string;
	/** open, taken, question, answered, done or dropped. */
	status: string;
	/** Its place in its chain of requests, 1 for the first. */
	hops: number;
	parent?: string;
	/** `operator` while it waits for the Operator's release. */
	waits?: 'operator';
	/** The session that took it. */
	taker?: HostSessionJson;
	/** The request sessions kalfa started for it, the last one of each side. */
	sessions?: { asker?: HostSessionJson; receiver?: HostSessionJson };
	created: string;
	nudged?: string;
	/** The last message without its text: what happened last, by whom and when. */
	last: Omit<RequestMessageJson, 'text'>;
}

/** `kalfa agents request show --json`: `{ schema, request: RequestDetailJson }`. */
export interface RequestDetailJson extends RequestJson {
	messages: RequestMessageJson[];
}

/**
 * `kalfa setup modules --json`: `{ schema, modules: ModuleJson[], unknown:
 * UnknownModuleJson[], problems: string[] }`; `problems` says `unknown` in words.
 */
export interface ModuleJson {
	name: string;
	/** The absolute path of the Module folder that holds it. */
	folder: string;
	/** Absent when the Module has a problem. */
	description?: string;
	/** What turns it on here: `core` for a core Module, which is always on, `machine` for the machine settings, `default` where these say nothing of a default Module, and `project` for the project file; empty when it is off. */
	on: ModuleSwitch[];
	/** Whether it is a default Module: with an empty `on`, a person turned it off. */
	default: boolean;
	/** Whether kalfa recommends to turn it on for the machine, whether it is on or not; absent for a core and a default Module, and for one that does not say. */
	advice?: { recommended: boolean; why: string };
	/** Only for a Module that does nothing before a setup of its own, such as sync: whether it was made, and the command that makes it. How well the sync then works is in `kalfa sync machines --json`. */
	setup?: { done: boolean; command: string };
	problem?: string;
}

/** A name in a list of Modules that no Module folder holds. */
export interface UnknownModuleJson {
	name: string;
	/** The machine settings or the project file. */
	by: 'machine' | 'project';
}

export const moduleJson = ({ name, folder, description, on, isDefault, advice, problem }: ModuleEntry, setup?: ModuleJson['setup']): ModuleJson => ({ name, folder, description, on, default: isDefault, advice, setup, problem });

/** `kalfa setup enable --json` and `kalfa setup disable --json`, the same with `--dry-run`. A refusal is a RefusalJson. */
export interface ModuleChangeJson {
	action: 'enable' | 'disable';
	/** Its name of today, also when it was called by an old one. */
	module: string;
	/** Whether the settings differ from what was asked for; false when there was nothing to do. */
	changes: boolean;
	/** Whether the change was written: never with `--dry-run`. */
	written: boolean;
	/** The absolute path of the machine settings. */
	settings: string;
	/** What turns the Module on here after the change, as in ModuleJson; `project` stays, since only the machine settings change. */
	on: ModuleSwitch[];
	/** What a person should know, each in one line. */
	notes: string[];
	/** The command that has to follow the change; absent when nothing changes. */
	next?: string;
}

/** `kalfa agents add --json` and `kalfa agents remove --json`, the same with `--dry-run`. A refusal is a RefusalJson. */
export interface AgentChangeJson {
	action: 'add' | 'remove';
	/** Whether the change was written: never with `--dry-run`. */
	written: boolean;
	/** The Agent as it is after `add`, or was before `remove`. */
	agent: AgentJson;
	/** The absolute path of the registry that has or had it. */
	registry: string;
	/** Whether that registry goes to the Operator's other machines. */
	shared: boolean;
	notes: string[];
}

/** Why one of the four commands above did not do it. A new reason can come, so a reader shows `message` for one it does not know. */
export type RefusalReason = 'owned' | 'name-taken' | 'no-name' | 'no-repository' | 'no-key' | 'unknown-agent' | 'two-agents' | 'live-threads' | 'unknown-module' | 'core-module' | 'broken-module' | 'other';

/** With the exit code 1: `{ schema, action, written: false, refused: RefusalJson }`. Nothing was written; stderr has the message too. A command line that is wrong has no document: it exits 2 with the usage on stderr. */
export interface RefusalJson {
	reason: RefusalReason;
	/** For a person: the cause, and in further lines what to do. */
	message: string;
	/** `live-threads`: the ids of the request threads. */
	threads?: string[];
}

/** `kalfa setup doctor --json`: `{ schema, version, harnesses: HarnessJson[] }`. The rest of the check is text only; the Modules are in `kalfa setup modules --json`. */
export interface HarnessJson {
	name: string;
	/** The absolute path of its user settings, which kalfa setup install writes. */
	settings: string;
	/** Whether kalfa setup install ran for it and no uninstall since. */
	installed: boolean;
	/** What kalfa setup install would change there now, each in one line; empty when it is up to date. */
	changes: string[];
	/** Why `changes` is not known. */
	problem?: string;
}

const partsJson = (parts: Parts): PartJson[] => [...parts].map(([name, text]) => ({ name, text }));

export function taskJson(record: TaskRecord): TaskJson {
	const { id, path, header, sections } = record;
	return {
		id,
		goal: header.goal,
		status: header.status,
		branch: header.branch,
		plan: header.plan,
		doneWhen: header['done-when'],
		kind: header.kind,
		thread: header.thread,
		starter: header.starter,
		session: header.session,
		started: header.started,
		startedAt: header['started-at'],
		closed: header.closed,
		closedAt: header['closed-at'],
		reconciled: header.reconciled,
		record: path,
		updated: lastWrite(record).toISOString(),
		sectionTitles: sections.map((s) => s.title),
		sectionTimes: sections.map((s) => s.closedAt ?? null),
		next: nextLine(record),
	};
}

const workPartJson = ({ kind, id, status, title, verdict, next, to, waits, problem }: PartState): WorkPartJson => ({ kind, id, status, title, verdict, next, to, waits, problem });

export function taskDetailJson(record: TaskRecord, parts?: readonly PartState[]): TaskDetailJson {
	return {
		...taskJson(record),
		parts: parts?.map(workPartJson),
		sections: record.sections.map(({ title, parts, machine, commit, unpushed }) => ({ title, parts: partsJson(parts), machine, commit, unpushed })),
		close: record.close && partsJson(record.close),
	};
}

const stepJson = ({ state, text, label, line, subItems }: PlanStep): StepJson => ({ state, text, label, line, subItems: subItems.map(stepJson) });

function nextStepJson(steps: PlanStep[]): NextStepJson | undefined {
	const [next] = openAnywhere(steps);
	if (!next) return undefined;
	const [sub] = openAnywhere(next.subItems);
	return { label: next.label, line: next.line, subItem: sub && { label: sub.label, line: sub.line } };
}

const planPartJson = ({ group, line, doneWhen, steps }: PlanPart): PlanPartJson => ({ group, line, doneWhen, progress: progressOf(steps), next: nextStepJson(steps) });

export function planJson(plan: Plan): PlanJson {
	return {
		path: plan.path,
		title: plan.title,
		status: plan.status,
		progress: progressOf(plan.steps),
		next: nextStepJson(plan.steps),
		parts: plan.parts.map(planPartJson),
	};
}

export function planDetailJson(plan: Plan): PlanDetailJson {
	return { ...planJson(plan), parts: plan.parts.map((part) => ({ ...planPartJson(part), steps: part.steps.map(stepJson) })) };
}
