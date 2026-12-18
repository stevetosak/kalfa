// The one way to write Notes and topics (ADR 0006). A run of changes is one
// change: all of it is written in one commit, or nothing. It holds the lock of
// each home it may write to from the read to the commit, so what it was decided
// on is compared with what is there: a Note that changed since its `base` is a
// conflict, and the caller gets it as it is now.
import { existsSync } from 'node:fs';
import { KalfaError } from '../errors.ts';
import { commitHome, type HomeChange } from '../memory/home.ts';
import { withHomeLock } from '../memory/home-lock.ts';
import { isShared, type Place } from '../memory/homes.ts';
import { thisMachine } from '../machine-name.ts';
import { changedNote, changedTopic, type HomeName, isRepeated, newNote, type NoteChange, type NoteSet, type TopicSet, type Writer } from './note-changes.ts';
import { type Kept, type NoteScan, notePath, notesRefused, scanNotes, topicPath } from './note-files.ts';
import { type Note, renderNote, renderTopic, type Topic, TOPIC_PREFIX, versionOf } from './note.ts';
import { everyPlace, machinePlace, type NotePlace, personalPlace, projectPlace } from './note-places.ts';

export interface ChangeRun {
	env: NodeJS.ProcessEnv;
	/** Where the session stands. */
	here: Place;
	/** Whether it has the rights of the Operator. */
	operator: boolean;
	/** Writes to each home it reads, as booster does outside every repository; else to the session's home alone. */
	everyHome?: boolean;
	/** The places where an id is looked for first; one that is in none of them is looked for everywhere. */
	first?: readonly NotePlace[];
	now?: Date;
}

export interface Conflict {
	/** The id of a Note, or `topic-<id>`. */
	id: string;
	/** `gone`: nothing has the id any more. `home`: its text would not land in the home that the change expects. */
	why: 'changed' | 'gone' | 'home';
	note?: Kept<Note>;
	topic?: Kept<Topic>;
}

export type Outcome = { conflicts: Conflict[] } | { notes: Kept<Note>[]; topics: Kept<Topic>[] };

type Work = Note | Topic;

/** One thing that a change makes, replaces or takes away. */
interface Step {
	/** Its id, with the prefix for a topic. */
	name: string;
	verb: 'add' | 'change' | 'remove';
	was?: Kept<Work>;
	/** What is there afterwards; without a text it is what was there already, which an add repeats. */
	next?: { value: Work; text?: string; place: NotePlace; path: string };
	/** Whether the caller said which version it has seen. */
	isBased: boolean;
}

const isTopicName = (name: string): boolean => name.startsWith(TOPIC_PREFIX);
const nameOf = (change: NoteChange): string => ('add' in change ? change.add.id : 'change' in change ? change.change : 'remove' in change ? change.remove : `${TOPIC_PREFIX}${change.topic}`);
const baseOf = (change: NoteChange): string | undefined => ('base' in change ? change.base : undefined);
const expectedHomeOf = (change: NoteChange): HomeName | undefined => ('expectedHome' in change ? change.expectedHome : undefined);
const homeNameOf = ({ shared }: NotePlace): HomeName => (shared ? 'shared' : 'local');

/** Runs `work` under the lock of each home, always in this order. */
const underLocks = <T>(homes: readonly string[], work: () => T): T => homes.reduceRight<() => T>((inner, home) => () => withHomeLock<unknown>(home, inner) as T, work)();

/** Makes the changes, or says what they conflict with. Refused as a whole, before anything is written, when one of them may not be made. */
export function applyChanges(run: ChangeRun, changes: readonly NoteChange[]): Outcome {
	const homes = run.everyHome ? run.here.reads : [run.here.home];
	return underLocks(homes, () => new Changes(run, homes).apply(changes));
}

/** One run of changes, on what the homes hold while their locks are held. */
class Changes {
	private readonly run: ChangeRun;
	/** The homes it may write to. */
	private readonly homes: readonly string[];
	private readonly writer: Writer;
	private readonly scan: NoteScan;

	constructor(run: ChangeRun, homes: readonly string[]) {
		this.run = run;
		this.homes = homes;
		this.writer = { operator: run.operator, now: run.now ?? new Date(), machine: thisMachine(run.env) };
		this.scan = scanNotes(everyPlace(run.env, run.here));
	}

	apply(changes: readonly NoteChange[]): Outcome {
		const names = changes.map(nameOf);
		const twice = names.find((name, n) => names.indexOf(name) !== n);
		if (twice) throw new KalfaError(`${twice} is changed twice: one run changes each Note and topic one time`);
		const stale = changes.flatMap((change) => this.baseConflictOf(change) ?? []);
		if (stale.length) return { conflicts: stale };
		const steps = changes.map((change) => this.stepOf(change));
		// Before the check: a project that went to the other home is why a topic or a second change no longer fits.
		const elsewhere = changes.flatMap((change, n) => homeConflictOf(change, steps[n]!) ?? []);
		if (elsewhere.length) return { conflicts: elsewhere };
		this.check(steps);
		this.write(steps.filter(isDifferent));
		const kept = steps.flatMap(({ name, was, next }) => (next ? [{ name, kept: { value: next.value, version: next.text === undefined ? was!.version : versionOf(next.text), place: next.place, path: next.path } }] : []));
		return {
			notes: kept.flatMap(({ name, kept }) => (isTopicName(name) ? [] : [kept as Kept<Note>])),
			topics: kept.flatMap(({ name, kept }) => (isTopicName(name) ? [kept as Kept<Topic>] : [])),
		};
	}

	/** What has the name now. Refused for a file that cannot be read, since nothing says that it is gone, and for a name in several places that nothing tells apart. */
	private find(name: string, base?: string): Kept<Work> | undefined {
		const fault = this.scan.faults.find(({ id }) => id === name);
		if (fault) throw new KalfaError(`${name} cannot be read: ${fault.why}`);
		const all: Kept<Work>[] = isTopicName(name) ? this.scan.topics.filter(({ value }) => `${TOPIC_PREFIX}${value.id}` === name) : this.scan.notes.filter(({ value }) => value.id === name);
		const near = all.filter(({ place }) => this.run.first?.some(({ dir }) => dir === place.dir));
		const found = near.length ? near : all;
		const meant = found.length > 1 && base !== undefined ? found.filter(({ version }) => version === base) : found;
		if (found.length > 1 && meant.length !== 1) throw new KalfaError(`${name} is in several places (${found.map(({ place }) => place.label).join(', ')}): name the layer, or the version of the one that is meant`);
		return meant[0];
	}

	private baseConflictOf(change: NoteChange): Conflict | undefined {
		const base = baseOf(change);
		if (base === undefined) return undefined;
		const name = nameOf(change);
		const now = this.find(name, base);
		if (!now) return { id: name, why: 'gone' };
		if (now.version === base) return undefined;
		return { id: name, why: 'changed', ...asItIs(name, now) };
	}

	private stepOf(change: NoteChange): Step {
		const name = nameOf(change);
		const was = this.find(name, baseOf(change));
		const isBased = baseOf(change) !== undefined;
		if ('remove' in change) {
			if (!this.run.operator) throw new KalfaError(`${name}: to remove it is the Operator's alone: it needs --operator, which only they give`);
			return { name, verb: 'remove', was, isBased };
		}
		if ('add' in change) return this.addStep(name, change.add, was as Kept<Note> | undefined);
		if ('change' in change) {
			if (!was || isTopicName(name)) throw new KalfaError(`no Note ${name} here`);
			const { value, place } = was as Kept<Note>;
			const to = this.destination(change.set, place, value.key);
			const note = changedNote(value, change.set, this.writer);
			return { name, verb: 'change', was, isBased, next: this.noteAt(note, to) };
		}
		return this.topicStep(name, change, was as Kept<Topic> | undefined);
	}

	private addStep(name: string, add: NoteSet & { id: string }, was: Kept<Note> | undefined): Step {
		if (was) {
			if (!isRepeated(was.value, add)) throw new KalfaError(`${name}: another Note has this id`);
			return { name, verb: 'add', was, isBased: false, next: { value: was.value, place: was.place, path: was.path } };
		}
		return { name, verb: 'add', isBased: false, next: this.noteAt(newNote(add, this.writer), this.destination(add)) };
	}

	private topicStep(name: string, { topic: id, base, set }: { topic: string; base?: string; set: TopicSet }, was: Kept<Topic> | undefined): Step {
		if (was && base === undefined) {
			if (was.value.name !== set.name) throw new KalfaError(`${name}: another topic has this id`);
			return { name, verb: 'add', was, isBased: false, next: { value: was.value, place: was.place, path: was.path } };
		}
		const { place, key } = this.destination(set, was?.place, was?.value.key);
		const value = withKey(changedTopic(was?.value, id, set, this.writer), key);
		return { name, verb: was ? 'change' : 'add', was, isBased: base !== undefined, next: { value, text: renderTopic(value), place, path: topicPath(place, id) } };
	}

	private noteAt(note: Note, { place, key }: Destination): NonNullable<Step['next']> {
		const value = withKey(note, key);
		return { value, text: renderNote(value), place, path: notePath(place, value.id) };
	}

	/** Where it goes: a key names a project, unless `layer` names a place of none, whose file then has the key; what names nothing stays, and something new that names nothing is this machine's. */
	private destination({ key, layer }: Pick<NoteSet, 'key' | 'layer'>, from?: NotePlace, has?: string): Destination {
		const { env, here } = this.run;
		if (layer === undefined && key === undefined && from) return { place: from, key: has };
		if (layer === 'machine' || layer === 'personal') return { place: layer === 'machine' ? machinePlace(env) : personalPlace(env, here), key: key === undefined ? has : (key ?? undefined) };
		if (key) return { place: projectPlace(env, here, key) };
		if (layer === 'project') {
			if (from?.layer === 'project') return { place: from };
			throw new KalfaError('the project layer needs the key of the project');
		}
		return { place: machinePlace(env) };
	}

	/** What may not be, whoever asks: a home that takes no Notes, a word of a Local project in the Shared home, and a change that no one commit can hold. */
	private check(steps: readonly Step[]): void {
		const touched = new Set(steps.flatMap(({ was, next }) => [was, next].flatMap((side) => side?.place.home ?? [])));
		for (const home of touched) {
			if (!this.homes.includes(home)) throw new KalfaError('the Shared home is not written from a Local project or from outside every repository (ADR 0004): run this in a Shared project, the one of the Note');
			const refused = notesRefused(home);
			if (refused) throw new KalfaError(refused);
		}
		for (const step of steps) this.checkStep(step, steps);
		if (touched.size > 1 && steps.length > 1) throw new KalfaError('these changes are in two homes, and no commit spans both: a move between them goes alone, and other changes one home at a time');
	}

	private checkStep({ name, was, next, isBased }: Step, steps: readonly Step[]): void {
		if (!next) return;
		const movesHome = was !== undefined && was.place.home !== next.place.home;
		if (movesHome && !this.run.operator) throw new KalfaError(`${name}: a move between the Shared home and this machine is the Operator's alone: it needs --operator, which only they give`);
		if (movesHome && !isBased) throw new KalfaError(`${name}: a move between the two homes names the version whose text was shown (base)`);
		if (next.place.shared) this.refuseLocalKeys(name, next.value);
		if (next.path !== was?.path && existsSync(next.path)) throw new KalfaError(`${name}: another file is at its place in ${next.place.label}`);
		if (!('state' in next.value)) return;
		const { topic } = next.value;
		const isNew = topic !== undefined && (movesHome || topic !== (was?.value as Note | undefined)?.topic);
		if (isNew && !this.hasTopic(topic, next.place.home, steps)) throw new KalfaError(`${name}: no topic ${topic} in the home where the Note lies`);
	}

	private refuseLocalKeys(name: string, value: Work): void {
		const keys = [value.key, 'task' in value ? value.task?.key : undefined];
		if (keys.some((key) => key !== undefined && !isShared(this.run.env, key))) throw new KalfaError(`${name}: it names a project that is not shared, and a Note in the Shared home names none (ADR 0004)`);
	}

	private hasTopic(id: string, home: string, steps: readonly Step[]): boolean {
		const name = `${TOPIC_PREFIX}${id}`;
		const step = steps.find((one) => one.name === name);
		return step ? step.next?.place.home === home : this.scan.topics.some(({ value, place }) => value.id === id && place.home === home);
	}

	private write(steps: readonly Step[]): void {
		const [step] = steps;
		if (!step) return;
		const { was, next } = step;
		if (was && next && was.place.home !== next.place.home) {
			// Into its new home first, so it is in neither at no time. The message there does not say where it comes from.
			commitHome(next.place.home, { write: writesOf([step]) }, `note add ${step.name} (${next.place.label})`);
			commitHome(was.place.home, { remove: [was.path] }, `note ${step.name} moved to ${next.place.shared ? 'the Shared home' : 'the Local home'}`);
			return;
		}
		const change: HomeChange = {
			write: writesOf(steps),
			remove: steps.flatMap(({ was, next }) => (was && was.path !== next?.path ? [was.path] : [])),
		};
		commitHome((next ?? was)!.place.home, change, messageOf(steps));
	}
}

/** What a conflict shows of the thing as it is now. */
const asItIs = (name: string, now: Kept<Work>): Pick<Conflict, 'note' | 'topic'> => (isTopicName(name) ? { topic: now as Kept<Topic> } : { note: now as Kept<Note> });

/** Whether the file would be written into another home than the caller expects. What writes nothing, such as an add that repeats, brings no text anywhere. */
function homeConflictOf(change: NoteChange, step: Step): Conflict | undefined {
	const expected = expectedHomeOf(change);
	if (expected === undefined || !step.next || !isDifferent(step) || homeNameOf(step.next.place) === expected) return undefined;
	return { id: step.name, why: 'home', ...(step.was && asItIs(step.name, step.was)) };
}

interface Destination {
	place: NotePlace;
	/** For a file whose folder says no project. */
	key?: string;
}

function withKey<T extends Work>(value: T, key: string | undefined): T {
	const { key: _, ...rest } = value;
	return (key === undefined ? rest : { ...rest, key }) as T;
}

const writesOf = (steps: readonly Step[]) => steps.flatMap(({ next }) => (next?.text === undefined ? [] : [{ path: next.path, text: next.text }]));

/** Whether the step writes something: a change can say what is there already. */
const isDifferent = ({ was, next }: Step): boolean => !next || (next.text !== undefined && (next.path !== was?.path || versionOf(next.text) !== was.version));

/** Names ids and places, never a text. */
function messageOf(steps: readonly Step[]): string {
	const [one, ...others] = steps;
	if (!others.length) return `note ${one!.verb} ${one!.name} (${(one!.next ?? one!.was)!.place.label})`;
	return `note apply: ${steps.map(({ verb, name }) => `${verb} ${name}`).join(', ')}`;
}
