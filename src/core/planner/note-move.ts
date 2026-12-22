// The move of booster's cards and topics and of the deferred items to Notes
// (ADR 0006), home by home, under the locks. The Operator's own words are in
// these files, so the order makes a stop at any point harmless: every file is
// converted and proved by converting it back before anything is written; then
// the backup; then one commit for the home; then the home is read again and
// compared. A run that was killed is finished by the next one, or taken back by
// note-move-back.ts. Part 8 of the Plan takes these files away.
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { KalfaError } from '../errors.ts';
import { commitHome, homeLog } from '../memory/home.ts';
import { homeFormat, NOTES_FORMAT } from '../memory/home-format.ts';
import { withHomeLock } from '../memory/home-lock.ts';
import { machinesBehind, neededBy } from '../memory/home-raise.ts';
import { backUp, isAsBefore, type NoteBackup, openBackup, writeBackup } from './note-backup.ts';
import { notePath, topicPath } from './note-files.ts';
import { blockedBy, checkSame, readUnchanged, viewOf, WorkChanged, type WorkFile, workOf } from './note-home.ts';
import { MachineNames, withMachines } from './note-machines.ts';
import { type Note, parseObject, readNote, renderNote, renderTopic, TOPIC_PREFIX, versionOf } from './note.ts';
import { differences, oldNoteFile, oldTopicFile } from './old-forms-back.ts';

/** One old file and what it becomes. */
interface Converted {
	from: WorkFile;
	path: string;
	text: string;
	note?: Note;
}

export interface HomeMove {
	home: string;
	/** The backup of a move that is there, or of a run that was killed. */
	open?: NoteBackup;
	converted: Converted[];
	/** Old files that a killed run had moved already and did not remove yet. */
	done: string[];
	/** The work that the home holds, each piece once. */
	work: WorkFile[];
}

/** A name in the cards that nothing here translates. */
export interface UnknownMachine {
	name: string;
	/** The ready cards that only this machine would start. */
	ready: string[];
	/** The cards that were written there or got their yes there, which stay as they are. */
	others: number;
}

export interface MovePlan {
	homes: HomeMove[];
	names: MachineNames;
	/** By booster's name, kalfa's, for each machine that the cards name. */
	machines: ReadonlyMap<string, string>;
	unknown: UnknownMachine[];
	/** The taken items of which no commit says what they became. */
	unexplained: string[];
	/** The machines whose kalfa does not read Notes yet, as far as it is known here. They keep nothing from running. */
	behind: string[];
	/** Why it cannot run now. */
	problems: string[];
}

/** Whether a run has something to do in this home. */
export const isToMove = ({ converted, done, open }: HomeMove): boolean => converted.length + done.length > 0 || open?.state === 'moving' || open?.state === 'returning';

/** The machines that the Operator named, now or for a run before this one. */
export const toldIn = (open: readonly (NoteBackup | undefined)[], told: ReadonlyMap<string, string> = new Map()): Map<string, string> => new Map([...open.flatMap((backup) => Object.entries(backup?.machines ?? {})), ...told]);

/** What the commits that took or dropped an item say of it: from before a project was shared they are in the Local home, so all homes are read. */
function reasonsIn(homes: readonly string[]): (file: WorkFile) => string | undefined {
	const said = new Map<string, string>();
	for (const { message } of homes.flatMap(homeLog)) {
		const [, verb, id, label, reason] = /^defer (take|drop) (\S+) \((.+?)\)(?:: (.+))?$/.exec(message) ?? [];
		const name = `${verb} ${id} ${label}`;
		if (reason && !said.has(name)) said.set(name, reason);
	}
	return ({ note, place }) => {
		const verb = note!.state === 'done' ? 'take' : 'drop';
		const labels = place.layer === 'personal' && !place.shared ? ['local personal', place.label] : [place.label];
		return labels.map((label) => said.get(`${verb} ${note!.id} ${label}`)).find((reason) => reason !== undefined);
	};
}

/** Plans the move of these homes and changes nothing. */
export function planMove(env: NodeJS.ProcessEnv, homes: readonly string[], told?: ReadonlyMap<string, string>): MovePlan {
	const open = homes.map((home) => openBackup(env, home));
	const names = new MachineNames(env, homes, toldIn(open, told));
	names.check(told?.values() ?? []);
	const run = new Planning(names, reasonsIn(homes));
	const moves = homes.map((home, n) => run.home(env, home, open[n]));
	const blocked = moves.filter(isToMove).flatMap(({ home }) => blockedBy(home));
	return { homes: moves, names, machines: run.machines, unknown: [...run.unknown.values()], unexplained: run.unexplained, behind: names.others(moves.filter(isToMove).flatMap(({ home }) => machinesBehind(home))), problems: [...blocked, ...run.problems, ...twice(moves)] };
}

/** The ids that would be there twice: booster and the commands know a Note by its id alone, in whichever home. A topic is of its home. */
function twice(moves: readonly HomeMove[]): string[] {
	const repeated = (files: readonly WorkFile[], idOf: (file: WorkFile) => string | undefined) => {
		const places = new Map<string, string[]>();
		for (const file of files) {
			const id = idOf(file);
			if (id !== undefined) places.set(id, [...(places.get(id) ?? []), file.path]);
		}
		return [...places].flatMap(([id, paths]) => (paths.length > 1 ? [`the id ${id} is there twice: ${paths.join(', ')}`] : []));
	};
	return [...repeated(moves.flatMap(({ work }) => work), ({ note }) => note?.id), ...moves.flatMap(({ work }) => repeated(work, ({ topic }) => topic && `${TOPIC_PREFIX}${topic.id}`))];
}

class Planning {
	readonly machines = new Map<string, string>();
	readonly unknown = new Map<string, UnknownMachine>();
	readonly unexplained: string[] = [];
	readonly problems: string[] = [];
	private readonly names: MachineNames;
	private readonly reasonOf: (file: WorkFile) => string | undefined;

	constructor(names: MachineNames, reasonOf: (file: WorkFile) => string | undefined) {
		this.names = names;
		this.reasonOf = reasonOf;
	}

	home(env: NodeJS.ProcessEnv, home: string, open: NoteBackup | undefined): HomeMove {
		const { files, faults } = workOf(env, home);
		this.problems.push(...faults);
		const move: HomeMove = { home, open, converted: [], done: [], work: files };
		for (const from of files.filter(({ isOld }) => isOld)) {
			const converted = this.orProblem(() => this.convert(from));
			if (!converted) continue;
			const there = converted.path === from.path ? undefined : files.find(({ path }) => path === converted.path);
			if (there && isDone(move, from, there, converted)) {
				move.done.push(from.path);
				move.work = move.work.filter((file) => file !== from);
				continue;
			}
			// `kalfa defer` changed the item after a way back that was killed had written it.
			if (there && open?.returning?.[there.inHome] === there.version) move.work = move.work.filter((file) => file !== there);
			move.converted.push(converted);
		}
		return move;
	}

	private orProblem<T>(work: () => T): T | undefined {
		try {
			return work();
		} catch (error) {
			if (!(error instanceof KalfaError)) throw error;
			this.problems.push(error.message);
			return undefined;
		}
	}

	private convert(from: WorkFile): Converted {
		const { note, topic, place, path, text } = from;
		const back = note ? oldNoteFile(place, note) : oldTopicFile(place, topic!);
		const lost = back.path === path ? differences(path, text, back.text) : ['its place'];
		if (lost.length) throw new KalfaError(`${path}: converted and back it is not the same (${lost.join(', ')})`);
		if (topic) return { from, path: topicPath(place, topic.id), text: renderTopic(topic) };
		const moved = withMachines(this.withReason(from), (name, part) => this.machine(name, part === 'ready' && note!.state === 'ready' ? note!.id : undefined));
		const file = { path: notePath(place, note!.id), text: renderNote(moved) };
		if (!isDeepStrictEqual(readNote(parseObject(file.text, file.path), file.path, moved.id), moved)) throw new KalfaError(`${path}: its Note does not read as it was written`);
		return { from, ...file, note: moved };
	}

	private withReason(file: WorkFile): Note {
		const note = file.note!;
		if (!file.path.endsWith('.md') || !note.closed || note.closed.result !== undefined) return note;
		const result = this.reasonOf(file);
		if (result === undefined) this.unexplained.push(note.id);
		return result === undefined ? note : { ...note, closed: { ...note.closed, result } };
	}

	/** kalfa's name of a machine; `ready` is the id of the ready card that it has to start. */
	private machine(name: string, ready: string | undefined): string {
		const known = this.names.ofBoard(name);
		if (known !== undefined) {
			this.machines.set(name, known);
			return known;
		}
		const unknown = this.unknown.get(name) ?? { name, ready: [], others: 0 };
		if (ready === undefined) unknown.others++;
		else unknown.ready.push(ready);
		this.unknown.set(name, unknown);
		return name;
	}
}

/** Whether a run that was killed had moved this item: its Note is there, and the item is as it was before. */
function isDone({ open }: HomeMove, from: WorkFile, there: WorkFile, { note }: Converted): boolean {
	if (there.isOld) return false;
	const before = open?.files.find(({ old, note }) => old === from.inHome && note === there.inHome);
	return (before !== undefined && isAsBefore(open!, before)) || isDeepStrictEqual(there.note, note);
}

/** Why a ready card keeps the move from running: no machine would ever start it. */
export const unknownReady = ({ unknown }: MovePlan): string[] =>
	unknown.flatMap(({ name, ready }) => (ready.length ? [`the machine ${name} of the ready ${ready.length === 1 ? 'card' : 'cards'} ${ready.join(', ')} is not known to kalfa, so nothing would start ${ready.length === 1 ? 'it' : 'them'}: say which one it is with --machine ${name}=<kalfa's name>`] : []));

export interface Moved {
	plan: MovePlan;
	backups: string[];
}

export const underLocks = <T>(homes: readonly string[], work: () => T): T => homes.reduceRight<() => T>((inner, home) => () => withHomeLock<unknown>(home, inner) as T, work)();

/** Moves the work of these homes, or changes nothing and says why. A change by another program in that moment can stop it between two homes; the next run goes on from there. */
export function moveToNotes(env: NodeJS.ProcessEnv, homes: readonly string[], told?: ReadonlyMap<string, string>): Moved {
	const there = homes.filter((home) => existsSync(home));
	return underLocks(there, () => {
		try {
			const plan = planMove(env, homes, told);
			const problems = [...plan.problems, ...unknownReady(plan)];
			if (problems.length) throw new KalfaError(`nothing was moved: ${problems.join('; ')}`);
			return { plan, backups: plan.homes.filter(isToMove).map((move) => moveHome(env, move, plan)) };
		} catch (error) {
			throw error instanceof WorkChanged ? new KalfaError(`${error.message}. ${wayOn(there)}`) : error;
		}
	});
}

/** How far a run came that a change stopped, and how to go on. */
function wayOn(homes: readonly string[]): string {
	const isMoved = (home: string) => (homeFormat(home) ?? 0) >= NOTES_FORMAT;
	const [moved, waiting] = [homes.filter(isMoved), homes.filter((home) => !isMoved(home))];
	const far = [...(moved.length ? [`Moved: ${moved.join(', ')}`] : []), ...(waiting.length ? [`Not moved yet: ${waiting.join(', ')}`] : [])].join('. ');
	return `${far}. Close the board and run kalfa planner note migrate --yes again: it goes on from here${moved.length ? '. The second way, only when that does not help: kalfa planner note migrate --back' : ''}`;
}

/** Moves one home; returns the folder of its backup. */
function moveHome(env: NodeJS.ProcessEnv, { home, open, converted, done, work }: HomeMove, { names, machines }: MovePlan): string {
	const files = converted.map(({ from, path, text }) => ({ old: from.inHome, note: relative(home, path), version: versionOf(text) }));
	const backup = files.length ? backUp(env, home, open, { files, boardFiles: names.board.files, machines }, new Date()) : open!;
	for (const { from } of converted) readUnchanged(from.path, from.version);
	const gone = [...converted.flatMap(({ from, path }) => (from.path === path ? [] : [from.path])), ...done];
	const topics = converted.filter(({ note }) => !note).length;
	const format = Math.max(homeFormat(home) ?? 0, neededBy(converted.map(({ path, text }) => ({ path: relative(home, path), read: () => text }))));
	commitHome(home, { write: converted.map(({ path, text }) => ({ path, text })), remove: gone, format }, `note migrate: ${converted.length - topics} Notes, ${topics} topics`);
	checkSame(env, home, viewOf(work), `something changed it in this moment; the backup is ${backup.dir}`);
	const { returning: _, ...rest } = backup;
	writeBackup({ ...rest, state: 'moved' });
	return backup.dir;
}

/** The ids that booster keeps something for on this machine and that are a Note here. */
export const boardIdsIn = ({ homes, names }: MovePlan): string[] => {
	const ids = new Set(homes.flatMap(({ work }) => work.flatMap(({ note }) => note?.id ?? [])));
	return [...new Set(names.board.ids)].filter((id) => ids.has(id));
};

