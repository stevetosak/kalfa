// The Task Record: one Task's Sections with what was done, found with proof,
// decided, what to remember and the next step. It lives in
// `<repo>/.kalfa/tasks/<task>.md`: a YAML header, then one `## Section:`
// block per closed Section, each made of a `*Closed <time>*` line and
// `**Part:** text` parts. A record from before 2026-12-12 has days only: no
// `started-at`, `closed-at` or Closed line, and nothing fills them in later.
// Since 2026-12-13 the Closed line also says where the Section was made (ADR
// 0004): `*Closed <time> on <machine> at <commit>, <n> commits not pushed*`,
// with no commit for a checkout that had none yet.
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { z } from 'zod';
import { KalfaError } from './errors.ts';
import { hostSessionSchema, sessionWords } from './host-session.ts';
import { isProjectKey } from './memory/home.ts';
import { recordId } from './memory/record.ts';
import { cutText } from './cut-text.ts';
import { oneLine } from './one-line.ts';
import { stateDir, statePath } from './private-dir.ts';
import { MACHINE_NAME } from './settings.ts';
import { parseVersioned, type VersionedFormat } from './versioned-file.ts';

/** The part that marks the findings for Long-term memory, one bullet each (ADR 0003). */
export const REMEMBER_PART = 'Remember';
/** The Core's parts, in the order a Section prints them. Module parts are `<module>.<part>`. */
export const CORE_PARTS = ['Done', 'Found', 'Decisions', REMEMBER_PART, 'Next'] as const;
/** Old part names, read and written as their new name, so older records and habits still work. */
const RENAMED_PARTS: Readonly<Record<string, (typeof CORE_PARTS)[number]>> = { 'Memory candidates': REMEMBER_PART, 'Lesson candidates': REMEMBER_PART };
/** The close part that answers the Task's finish line: `holds — <proof>` or `not met — <why>`. */
export const DONE_WHEN_PART = 'Done when';
const CLOSE_PARTS: readonly string[] = [...CORE_PARTS, DONE_WHEN_PART];
const DONE_WHEN_ANSWER = /^(holds|not met)\s*[—–:-]\s*\S/i;
const REQUIRED_PART = 'Done';
const PART_LINE = /^\*\*([^*:]+):\*\*[ \t]*(.*)$/;
const MODULE_PART = /^([a-z][a-z0-9-]*)\.([a-z][a-z0-9-]*)$/;
const SECTION_HEADING = '## Section: ';
const CLOSE_HEADING = '## Close';
/** The line under a Section heading that tells when and where the Section closed, and its text. */
const CLOSED_LINE = /^\s*\*Closed ([^*\n]*)\*[ \t]*(?:\n|$)/;
const CLOSED_TEXT = /^(\S+)(?: on (\S+))?(?: at ([0-9a-f]{40,64}), (\d+) commits? not pushed)?$/;
/** An exact time: ISO 8601 in UTC, as `Date.toISOString()` writes it. */
const exactTime = z.iso.datetime();

/**
 * A part of an orchestrator's work (ADR 0005): the Task of one of its workers, or a request thread it sent. Only its
 * name is kept, never its state, which the part's own record holds (src/modules/parts.ts reads it).
 */
const workPartSchema = z.union([
	z.strictObject({
		task: z.string().min(1),
		/** The project key of the repository that holds the Task's record, when that is not in the checkout of the orchestrator's own. */
		project: z.string().refine(isProjectKey, 'a repository is named by its project key, such as github.com/owner/repo').optional(),
		/** The same as the folder of its main checkout, in a part from before 2026-12-13; only its own machine can follow it. */
		repo: z.string().min(1).optional(),
	}),
	z.strictObject({ thread: recordId }),
]);

export type WorkPart = z.infer<typeof workPartSchema>;

const headerSchema = z.strictObject({
	schema: z.literal(1),
	goal: z.string().min(1),
	branch: z.string().optional(),
	plan: z.string().optional(),
	/** The finish line, set at start; a record from before Plan 8 has none. */
	'done-when': z
		.string()
		.trim()
		.min(1)
		.refine((s) => !s.includes('\n'), 'the Done when line is one line')
		.optional(),
	/** The request thread a worker session's Task does the work of (ADR 0005); its close reports there. */
	thread: recordId.optional(),
	/** The session that started the worker or the orchestrator of this Task for the Operator's own work (`kalfa worker`, `kalfa orchestrator`); its close reports there. */
	starter: hostSessionSchema.optional(),
	/** The orchestrator session that has this Task as its own, the last one where it started more than once; it stays after the close. For readers of the record: the session itself finds its Task by its line of work (own-task.ts). */
	session: hostSessionSchema.optional(),
	/** An orchestrator's Task has this field, also with no part yet, and no other Task has it: the parts of its work, in the order they started. */
	parts: z.array(workPartSchema).optional(),
	status: z.enum(['open', 'closed']),
	/** The local day, and the exact time beside it. */
	started: z.iso.date(),
	'started-at': exactTime.optional(),
	closed: z.iso.date().optional(),
	'closed-at': exactTime.optional(),
	/** The day the Cleanup took the closed record's findings into Long-term memory (ADR 0003). */
	reconciled: z.iso.date().optional(),
});

export type TaskHeader = z.infer<typeof headerSchema>;

export const taskRecordFormat: VersionedFormat<TaskHeader> = { name: 'Task Record', current: 1, schema: headerSchema };

/** Parts by name, in the order they were written. */
export type Parts = Map<string, string>;

/** Where a Section was made, so another machine sees whether it has the code. */
export interface SectionOrigin {
	/** The machine it closed on. */
	machine?: string;
	/** The commit that was checked out; none in a checkout without a commit. */
	commit?: string;
	/** How many commits up to that one no remote branch had, so only that machine has them. */
	unpushed?: number;
}

export interface Section extends SectionOrigin {
	title: string;
	/** When it closed, ISO 8601 in UTC; absent, with the origin, in a Section from before the times were kept. */
	closedAt?: string;
	parts: Parts;
}

export interface TaskRecord {
	id: string;
	path: string;
	header: TaskHeader;
	sections: Section[];
	/** The parts given when the Task closed. */
	close?: Parts;
}

/** A Task id from a branch name: `feat/monitoring` → `feat-monitoring`. */
export function taskIdOf(branch: string): string {
	return branch.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '');
}

/**
 * Splits Markdown into parts and checks their names: `known` parts (the Core
 * parts by default), or parts of the enabled Modules. Text before the first
 * part is refused.
 */
export function parseParts(text: string, isEnabled: (module: string) => boolean, where: string, known: readonly string[] = CORE_PARTS): Parts {
	const parts: Parts = new Map();
	let current: string | undefined;
	const lines: Record<string, string[]> = {};
	for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
		const match = PART_LINE.exec(line);
		if (match) {
			const given = match[1]!.trim();
			const name = Object.hasOwn(RENAMED_PARTS, given) ? RENAMED_PARTS[given]! : given;
			checkPartName(name, isEnabled, where, known);
			if (parts.has(name)) throw new KalfaError(`${where}: the part **${name}:** is given twice`);
			parts.set(name, '');
			lines[name] = [match[2]!];
			current = name;
		} else if (current) {
			lines[current]!.push(line);
		} else if (line.trim()) {
			throw new KalfaError(`${where}: text before the first part; start each part with **<Part>:** (${known.join(', ')})`);
		}
	}
	for (const name of parts.keys()) {
		const body = lines[name]!.join('\n').trim();
		if (!body) throw new KalfaError(`${where}: the part **${name}:** is empty`);
		parts.set(name, body);
	}
	return parts;
}

function checkPartName(name: string, isEnabled: (module: string) => boolean, where: string, known: readonly string[]): void {
	if (known.includes(name)) return;
	const module = MODULE_PART.exec(name)?.[1];
	if (module && isEnabled(module)) return;
	const hint = module ? `the Module ${module} is not enabled in kalfa.yaml` : `use ${known.join(', ')}, or <module>.<part> for an enabled Module`;
	throw new KalfaError(`${where}: unknown part **${name}:**; ${hint}`);
}

export function sectionParts(text: string, modules: readonly string[]): Parts {
	const parts = parseParts(text, (module) => modules.includes(module), 'the Section');
	if (!parts.has(REQUIRED_PART)) throw new KalfaError(`the Section needs a **${REQUIRED_PART}:** part`);
	return parts;
}

/** The closing parts of a Task, which may answer its finish line. */
export function closeParts(text: string, modules: readonly string[]): Parts {
	return parseParts(text, (module) => modules.includes(module), 'the Task close', CLOSE_PARTS);
}

/**
 * A Task with a finish line closes only when the close answers it, so the
 * agent checks the line and asks the Operator first. A Task from before the
 * line existed closes as it did.
 */
export function checkDoneWhen(header: TaskHeader, close: Parts | undefined): void {
	const line = header['done-when'];
	if (!line) return;
	const answer = close?.get(DONE_WHEN_PART);
	const how = [
		'Check it, ask the Operator whether it holds, then close again with a part:',
		`  **${DONE_WHEN_PART}:** holds — <proof>`,
		`  **${DONE_WHEN_PART}:** not met — <why, and the open record or Plan that takes the rest>`,
	].join('\n');
	if (!answer) throw new KalfaError(`the Task has a finish line:\n  Done when: ${line}\n${how}`);
	if (!DONE_WHEN_ANSWER.test(answer)) {
		const given = answer.split('\n')[0];
		throw new KalfaError(`the **${DONE_WHEN_PART}:** part starts with "holds — " or "not met — " and the reason, not "${given}".\n${how}`);
	}
}

/** How a closed Task's close answered its finish line. */
export type Verdict = 'holds' | 'not met' | 'not answered';

export function verdictOf(record: TaskRecord): Verdict {
	const answer = /^(holds|not met)/i.exec(record.close?.get(DONE_WHEN_PART) ?? '')?.[1]?.toLowerCase();
	return (answer as Verdict | undefined) ?? 'not answered';
}

function renderParts(parts: Parts): string {
	return [...parts].map(([name, body]) => `**${name}:** ${body}`).join('\n\n');
}

/** Commits that only one machine has, in words. */
export const notPushed = (n: number): string => `${n} ${n === 1 ? 'commit' : 'commits'} not pushed`;

function closedLine({ closedAt, machine, commit, unpushed = 0 }: Section): string[] {
	if (!closedAt) return [];
	return [`*Closed ${closedAt}${machine ? ` on ${machine}` : ''}${commit ? ` at ${commit}, ${notPushed(unpushed)}` : ''}*`];
}

function renderSection(section: Section): string {
	return [`${SECTION_HEADING}${section.title}`, ...closedLine(section), renderParts(section.parts)].join('\n\n');
}

/** What the Closed line of a Section says. */
function parseClosed(text: string, where: string): Omit<Section, 'title' | 'parts'> {
	const [, closedAt, machine, commit, unpushed] = CLOSED_TEXT.exec(text) ?? [];
	if (!exactTime.safeParse(closedAt).success || (machine && !MACHINE_NAME.test(machine))) {
		throw new KalfaError(`${where}: '${text}' is not a time in UTC such as 2026-12-12T08:14:03.000Z, with the machine, the commit and the commits not pushed or without them`);
	}
	return { closedAt, ...(machine && { machine }), ...(commit && { commit, unpushed: Number(unpushed) }) };
}

/** A Section's closing time and origin, when its block starts with them, and the parts below. */
function parseSection(title: string, body: string, isEnabled: (module: string) => boolean, path: string): Section {
	const closed = CLOSED_LINE.exec(body)?.[1];
	if (closed === undefined) return { title, parts: parseParts(body, isEnabled, path) };
	return { title, ...parseClosed(closed, `${path}: Section "${title}"`), parts: parseParts(body.replace(CLOSED_LINE, ''), isEnabled, path) };
}

export function renderRecord(record: Omit<TaskRecord, 'id' | 'path'>): string {
	const blocks = [`---\n${stringify(record.header).trimEnd()}\n---`];
	blocks.push(...record.sections.map(renderSection));
	if (record.close) blocks.push(`${CLOSE_HEADING}\n\n${renderParts(record.close)}`);
	return `${blocks.join('\n\n')}\n`;
}

export function parseRecord(text: string, path: string, id: string): TaskRecord {
	const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
	if (!match) throw new KalfaError(`${path}: a Task Record starts with a --- YAML header ---`);
	const header = parseVersioned(match[1]!, path, taskRecordFormat);
	const record: TaskRecord = { id, path, header, sections: [] };
	// Parts were checked when written; reading accepts any Module part, so a
	// Module turned off later does not make old records unreadable.
	const anyModule = () => true;
	const blocks = match[2]!.split(/^(?=## )/m).filter((block) => block.trim());
	for (const block of blocks) {
		const [heading = '', ...rest] = block.split('\n');
		const body = rest.join('\n');
		if (heading.startsWith(SECTION_HEADING)) {
			record.sections.push(parseSection(heading.slice(SECTION_HEADING.length).trim(), body, anyModule, path));
		} else if (heading.trim() === CLOSE_HEADING) {
			record.close = parseParts(body, anyModule, path, CLOSE_PARTS);
		} else {
			throw new KalfaError(`${path}: unexpected heading '${heading.trim()}'`);
		}
	}
	return record;
}

export function tasksDir(root: string): string {
	return statePath(root, 'tasks');
}

export function recordPath(root: string, id: string): string {
	return join(tasksDir(root), `${id}.md`);
}

export function readRecord(root: string, id: string): TaskRecord | undefined {
	const path = recordPath(root, id);
	if (!existsSync(path)) return undefined;
	return parseRecord(readFileSync(path, 'utf8'), path, id);
}

/** Writes the record; refused unless git ignores `.kalfa/`. */
export function writeRecord(root: string, record: Omit<TaskRecord, 'path'>): string {
	stateDir(root);
	mkdirSync(tasksDir(root), { recursive: true });
	const path = recordPath(root, record.id);
	writeFileSync(path, renderRecord(record));
	return path;
}

export function listRecords(root: string): TaskRecord[] {
	const dir = tasksDir(root);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => name.endsWith('.md'))
		.sort()
		.map((name) => parseRecord(readFileSync(join(dir, name), 'utf8'), join(dir, name), name.slice(0, -3)));
}

const firstLine = (text: string | undefined) => text?.split('\n').find((line) => line.trim())?.trim();

/** The first line of the last Section's Next part; `undefined` before the first Section. */
export const nextStep = (record: TaskRecord): string | undefined => record.sections.at(-1)?.parts.get('Next')?.split('\n')[0];

/** The Next part that tells where the Task stands: the close's, else the last Section's. */
export const nextPart = (record: TaskRecord): string | undefined => record.close?.get('Next') ?? record.sections.at(-1)?.parts.get('Next');

/** The first line of the Next part that tells where the Task stands; `undefined` before one is written. */
export const nextLine = (record: TaskRecord): string | undefined => firstLine(nextPart(record));

/** The most characters of each text of a Task in a view that tells where that one Task stands, and in a list of several. */
export const SHORT_MAX = 600;
export const LISTED_MAX = 240;

/** A Task in a few lines: each text is one line, cut where it is too long. */
export interface TaskInShort {
	goal: string;
	doneWhen?: string;
	next?: string;
}

/**
 * The goal, the finish line and the Next step for a view that only points at
 * the Task, each at most `max` characters: a goal can be a page long, and a
 * harness cuts a report that is too long. The Handoff has them whole.
 */
export function taskInShort(record: TaskRecord, max = SHORT_MAX): TaskInShort {
	const short = (text: string | undefined) => (text ? oneLine(text, max) : undefined);
	return { goal: oneLine(record.header.goal, max), doneWhen: short(record.header['done-when']), next: short(nextLine(record)) };
}

/** The few lines the Operator reads after /clear: what was done, where the work stands, what is next. */
export function briefView(record: TaskRecord): string {
	const { sections } = record;
	const { goal, doneWhen, next } = taskInShort(record);
	const last = sections.at(-1);
	const state = last ? `${last.title}: ${firstLine(last.parts.get('Found')) ?? firstLine(last.parts.get('Done')) ?? 'nothing recorded'}` : undefined;
	return [
		`Task ${record.id}: ${goal}`,
		...(doneWhen ? [`  Done when: ${doneWhen}`] : []),
		`  Done: ${sections.length ? sections.map((s) => s.title).join('; ') : 'no Section closed yet'}`,
		...(state ? [`  State: ${state}`] : []),
		`  Next: ${next ?? 'not recorded'}`,
	].join('\n');
}

const cutPart = (text: string, max: number): string => (text.length > max ? `${cutText(text, max - 2)} …` : text);

/**
 * The short view a fresh session reads to go on with the Task. `more` is what the record alone does not say, the state of an orchestrator's parts and a last Section of another machine: `handoffOf` (src/modules/parts.ts) reads them and is what a command or a handler calls.
 * With `max`, each text of the record has at most that many characters.
 */
export function handoffView(record: TaskRecord, more: readonly string[] = [], max = Number.POSITIVE_INFINITY): string {
	const { header, sections } = record;
	const cut = (text: string) => cutPart(text, max);
	const last = sections.at(-1);
	const lines = [`Task ${record.id}: ${cut(header.goal)} (${header.status}${header.plan ? `; Plan ${header.plan}` : ''})`];
	if (header['done-when']) lines.push(`Done when: ${cut(header['done-when'])}`);
	if (header.thread) lines.push(`Request thread: ${header.thread} (kalfa request show ${header.thread}); the Task's close reports there`);
	if (header.starter) lines.push(`Started by ${sessionWords(header.starter)}; the Task's close reports there`);
	lines.push(`Record: ${record.path}`, ...more);
	if (sections.length) lines.push(`Sections closed: ${cut(sections.map((s) => s.title).join('; '))}`);
	if (last?.parts.get('Found')) lines.push('', `Found in "${last.title}":`, cut(last.parts.get('Found')!));
	const remember = sections.flatMap((s) => (s.parts.get(REMEMBER_PART) ? [s.parts.get(REMEMBER_PART)!] : []));
	if (remember.length) lines.push('', `${REMEMBER_PART}:`, cut(remember.join('\n')));
	lines.push('', `Next: ${cut(nextPart(record) ?? 'not recorded')}`);
	return lines.join('\n');
}

/** The longest compact focus; the harness's own limit is larger, and its summary needs room for the rest. */
export const COMPACT_FOCUS_MAX = 6000;
/** The most characters of the Next part and of the Section titles in it. */
const FOCUS_NEXT_MAX = 2000;
const FOCUS_TITLES_MAX = 1000;

/**
 * What a context summary must keep so the session goes on with the Task: the
 * goal, the finish line, the Decisions of the Sections (the newest first when
 * they do not all fit) and the next step. A long text is cut: the session gets
 * the Handoff again after the compaction.
 */
export function compactFocus(record: TaskRecord): string {
	const { sections } = record;
	const { goal, doneWhen } = taskInShort(record);
	const head = [
		`This session works on kalfa Task ${record.id} (record: ${record.path}). Keep these in the summary, word for word where you can:`,
		`- Goal: ${goal}`,
		...(doneWhen ? [`- Done when: ${doneWhen}`] : []),
		...(sections.length ? [`- Sections closed: ${cutPart(sections.map((s) => s.title).join('; '), FOCUS_TITLES_MAX)}`] : []),
	];
	const next = `- Next: ${cutPart(nextPart(record) ?? 'not recorded; keep the step the session was on', FOCUS_NEXT_MAX)}`;
	const tail = [next, 'Keep also what the Next step needs that the record does not hold: the files changed since the last Section, the commands run and their results, and open questions to the Operator.'];

	const decisions = recentDecisions(sections, COMPACT_FOCUS_MAX - [...head, ...tail].join('\n').length - 30);
	return [...head, ...(decisions.length ? ['- Decisions:', ...decisions] : []), ...tail].join('\n');
}

/**
 * The Decisions of the newest Sections that fit in `room` characters (and at
 * most `sections` of them), printed oldest first: `  <title>:` and the text
 * indented below it.
 */
export function recentDecisions(sections: readonly Section[], room: number, max = Infinity): string[] {
	const entries: string[] = [];
	for (const section of [...sections].reverse()) {
		const text = section.parts.get('Decisions');
		if (!text) continue;
		const entry = `  ${section.title}:\n${text.replace(/^/gm, '    ')}`;
		if (entry.length + 1 > room || entries.length >= max) break;
		entries.unshift(entry);
		room -= entry.length + 1;
	}
	return entries;
}
