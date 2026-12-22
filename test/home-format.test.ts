// The format number of the Memory home: a change of a file format needs a new
// number, a home of every number there was is read, and one with a newer number
// is still used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { type DeferredItem, deferredFormat, itemPath, renderItem, scanDeferred } from '../modules/planner/deferred.ts';
import { type CodeBundle, codeBundleFormat, manifestText } from '../modules/sync/code-bundle.ts';
import { BUNDLES, CODE_FILE, HELD_FILE, type HeldCode, heldFormat, heldText, machineFormat, MACHINES, type MachineState, machineText, MANIFEST_FILE, STATE_FILE, type WorkSession } from '../modules/sync/machines.ts';
import { codeRef } from '../modules/sync/sent-refs.ts';
import { renderThread, scanThreads, type Thread, threadFormat, threadPath } from '../modules/agents/threads.ts';
import { daysIn, daysText, layerDaysDir } from '../src/core/active-days.ts';
import { readRegistry, registryFormat, registryPath } from '../src/core/agents.ts';
import type { HostSession } from '../src/core/host-session.ts';
import { commitHome, deferredDir, homeProblems, type Layer, projectLayerOfKey, recordPath, scanLayer } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { BEFORE_NOTES, formatPath, formatWrites, HOME_FORMAT, homeFormat, KINDS_FORMAT, newerFormat, NOTES_FORMAT, parseFormat, refFormatText } from '../src/core/memory/home-format.ts';
import { FORMAT_FILE, NOTE_SCHEMA } from '../src/core/memory/home-raise.ts';
import { type MemoryRecord, recordFormat, renderMemoryRecord } from '../src/core/memory/record.ts';
import { type Note, noteFormats, renderNote, renderTopic, type Topic } from '../src/core/planner/note.ts';
import { notePath, scanNotes, topicPath } from '../src/core/planner/note-files.ts';
import type { NotePlace } from '../src/core/planner/note-places.ts';
import { type PackRule, packPath, packRuleHeader, packText, scanPack, skillHeader } from '../src/core/rules/pack.ts';
import { CORE_PARTS, DONE_WHEN_PART, parseRecord, renderRecord, type Section, type TaskHeader, type TaskRecord, taskRecordFormat } from '../src/core/task-record.ts';
import { archiveOf, copiesIn, readRecordOf } from '../src/core/task-store.ts';
import { tempDir } from './helpers.ts';

const SNAPSHOTS = fileURLToPath(new URL('fixtures/home-format/', import.meta.url));
const snapshotPath = (format: number) => join(SNAPSHOTS, `${format}.json`);

const newHome = () => memoryHome({ HOME: tempDir() });
const layerOf = (home: string) => projectLayerOfKey(home, 'example.org/team/app');

// One file of each kind with everything it can hold. `Required` makes a new
// optional field a type error here until the sample has it.
const time = '2026-12-13T10:00:00.000Z';
const day = '2026-12-13';
const session: Required<HostSession> = { host: 'booster', id: 's1', machine: 'one' };
const commit = '0123456789abcdef0123456789abcdef01234567';
const record: Required<MemoryRecord> = {
	id: 'old-fact',
	header: { schema: 1, type: 'fact', status: 'superseded', summary: 'An old fact.', created: day, confirmed: day, 'superseded-by': 'new-fact', source: 'Task feat-x', machine: 'one' } satisfies Required<MemoryRecord['header']>,
	body: 'More on it.',
};
const section: Required<Section> = { title: 'One', closedAt: time, machine: 'one', commit, unpushed: 2, parts: new Map([...CORE_PARTS.map((part) => [part, `The ${part} part.`] as const), ['docs.pages', 'A part of a Module.']]) };
const task: Required<Omit<TaskRecord, 'path'>> = {
	id: 'feat-x',
	header: {
		schema: 1,
		goal: 'A goal.',
		branch: 'feat/x',
		plan: 'docs/plan.md',
		'done-when': 'it works',
		kind: 'structure',
		thread: 'a-request',
		starter: session,
		session,
		parts: [{ task: 'feat-y', repo: '/repo' }, { task: 'feat-z', project: 'example.org/team/lib' }, { thread: 'a-request' }],
		status: 'closed',
		started: day,
		'started-at': time,
		closed: day,
		'closed-at': time,
		reconciled: day,
		updated: time,
	} satisfies Required<TaskHeader>,
	sections: [section],
	close: new Map([[DONE_WHEN_PART, 'holds — it ran.']]),
};
const item: Required<DeferredItem> = {
	id: 'later',
	header: { schema: 1, status: 'taken', summary: 'Later.', created: day, condition: 'when it is needed', closed: day } satisfies Required<DeferredItem['header']>,
	body: 'Why it waits.',
};
const nine = '2026-12-13T10:00:00.123456789Z';
const note: Required<Note> = {
	schema: NOTE_SCHEMA,
	id: '3f9a01bc',
	key: 'example.org/team/app',
	state: 'done',
	title: 'A Note',
	words: [{ text: 'Words.', written: nine }],
	body: 'What an agent wrote.',
	goal: 'A goal.',
	doneWhen: 'it works',
	kind: 'structure',
	topic: '77aa00ff',
	condition: 'when it is needed',
	yours: ['title', 'goal', 'doneWhen', 'kind', 'place'],
	task: { id: 'feat-x', key: 'example.org/team/lib' } satisfies Required<NonNullable<Note['task']>>,
	ready: { at: nine, machine: 'one' } satisfies Required<NonNullable<Note['ready']>>,
	closed: { at: nine, result: 'It became feat-x.' } satisfies Required<NonNullable<Note['closed']>>,
	made: { at: day, machine: 'one' } satisfies Required<Note['made']>,
	booster: { schema: 1, rank: 1.5 },
};
const topic: Required<Topic> = { schema: NOTE_SCHEMA, id: '77aa00ff', key: 'example.org/team/app', name: 'A topic', about: 'What it is about.', yours: ['name', 'about'], made: nine, booster: { schema: 1 } };
const thread: Required<Thread> = {
	id: 'a-request',
	home: '/home',
	readOnly: 'not in the file',
	summary: 'A request.',
	from: { agent: 'work', session },
	to: 'infra',
	status: 'taken',
	hops: 4,
	parent: 'the-first',
	taker: session,
	sessions: { asker: session, receiver: session },
	waits: 'operator',
	created: time,
	nudged: time,
	messages: [{ verb: 'request', by: 'work', at: time, text: 'Please.' }],
};
const work: Required<WorkSession> = { role: 'request', host: 'booster', id: 's1', project: 'example.org/team/app', task: 'feat-x', threads: ['a-request'] };
const machine: Required<MachineState> = { schema: 1, machine: 'one', id: 'a1b2c3d4', synced: time, prompt: time, sessions: [work] };
const bundle: Required<CodeBundle> = {
	schema: 1,
	project: 'example.org/team/app',
	branch: 'feat/x',
	head: commit,
	'head-at': time,
	commits: 1,
	base: [commit],
	edits: commit,
	task: 'feat-x',
	from: { machine: 'two', head: commit, edits: commit } satisfies Required<CodeBundle['from']>,
	made: time,
	untracked: { names: ['new.txt'], more: 1 },
	'left-out': [{ path: 'large.bin', why: 'large' }],
};
const held: Required<HeldCode> = { schema: 1, project: 'example.org/team/app', branch: 'feat/x', task: 'feat-x' };
const checkout = '0123456789ab';
const rules: PackRule[] = [
	{ id: 'always', form: 'always', text: 'A rule.\nIts reason.' },
	{ id: 'by-path', form: 'path', text: 'A rule for some files.', paths: ['src/**'] },
	{ id: 'a-skill', form: 'skill', text: 'The procedure.', description: 'Use when it fits.' },
	{ id: 'on-one', form: 'always', text: 'A rule of one machine.', machine: 'one' },
	{ id: 'on-one-by-path', form: 'path', text: 'A rule for some files there.', paths: ['src/**'], machine: 'one' },
	{ id: 'on-one-a-skill', form: 'skill', text: 'The procedure there.', description: 'Use when it fits there.', machine: 'one' },
];
// No command writes the registry; the Operator does.
const registry = 'schema: 1\nagents:\n  work:\n    store: example.org/team/app\n    systems:\n      - cluster\n';

const notesOf = (layer: Layer): NotePlace => ({ layer: 'project', key: layer.label, home: layer.home, dir: join(layer.dir, 'notes'), deferred: deferredDir(layer), shared: false, label: layer.label });

const { kind: _taskKind, ...headerWithoutKind } = task.header;
const { kind: _noteKind, ...noteWithoutKind } = note;
/** The files as they are where nobody named a kind of work. */
const taskBefore: typeof task = { ...task, header: headerWithoutKind as typeof task.header };
const noteBefore: Note = { ...noteWithoutKind, yours: note.yours.filter((part) => part !== 'kind') };

/** A schema without the kind of work, as it was before. */
function withoutKind(schema: { properties?: Record<string, { items?: { enum?: string[] } }> }) {
	const { kind: _, ...properties } = schema.properties ?? {};
	const parts = properties.yours?.items;
	return { ...schema, properties: { ...properties, ...(parts?.enum && { yours: { ...properties.yours, items: { ...parts, enum: parts.enum.filter((part) => part !== 'kind') } } }) } };
}

/** The files this kalfa writes to a home with the number `format`: their fields and values, and the text of one file of each kind. */
function formatsNow(format = HOME_FORMAT) {
	const hasKinds = format >= KINDS_FORMAT;
	const [taskNow, noteNow] = hasKinds ? [task, note] : [taskBefore, noteBefore];
	// The pattern behind a date or a time is zod's own way to check it, and can change with zod.
	const fieldsNow = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input', override: ({ jsonSchema }) => void (jsonSchema.format && delete jsonSchema.pattern) });
	const fields = (schema: z.ZodType) => {
		const now = fieldsNow(schema);
		return hasKinds || (schema !== taskRecordFormat.schema && schema !== noteFormats.Note) ? now : withoutKind(now as Parameters<typeof withoutKind>[0]);
	};
	const home = '/home';
	const layer = layerOf(home);
	const files = [
		{ path: registryPath(home), text: registry },
		{ path: recordPath(layer, record.id), text: renderMemoryRecord(record) },
		{ path: join(layer.dir, 'tasks', `${task.id}.md`), text: renderRecord(taskNow) },
		{ path: join(archiveOf(layer).tasks, `${task.id}.md`), text: renderRecord(taskNow) },
		{ path: join(layerDaysDir(layer), 'one'), text: daysText([day, '2026-12-12']) },
		{ path: itemPath(layer, item.id), text: renderItem(item) },
		...(format > BEFORE_NOTES ? [{ path: notePath(notesOf(layer), note.id), text: renderNote(noteNow) }, { path: topicPath(notesOf(layer), topic.id), text: renderTopic(topic) }] : []),
		{ path: threadPath(home, thread.id), text: renderThread(thread) },
		...rules.map((rule) => ({ path: packPath(layer, rule.id, rule.form), text: packText(rule) })),
		...formatWrites(home, format),
	];
	const now = {
		fields: {
			...Object.fromEntries([recordFormat, taskRecordFormat, registryFormat, threadFormat, deferredFormat, machineFormat, codeBundleFormat, heldFormat].map(({ name, schema }) => [name, fields(schema)])),
			'Task Record parts': [...CORE_PARTS, DONE_WHEN_PART],
			...(format > BEFORE_NOTES && Object.fromEntries(Object.entries(noteFormats).map(([name, schema]) => [name, fields(schema)]))),
			rule: fields(packRuleHeader),
			'skill rule': fields(skillHeader),
		},
		files: Object.fromEntries(files.map(({ path, text }) => [path.slice(home.length + 1), text])),
		// In the refs that the sync has for each machine, beside a format file in the first one; they are no files of a home.
		'ref of a machine': { ...(format > BEFORE_NOTES && { [FORMAT_FILE]: refFormatText }), [STATE_FILE]: machineText(machine), [`${BUNDLES}/${checkout}/${MANIFEST_FILE}`]: manifestText(bundle), [`${BUNDLES}/${checkout}/${HELD_FILE}`]: heldText(held) },
		refs: { [`${MACHINES}one`]: STATE_FILE, [codeRef('one', checkout)]: CODE_FILE },
	};
	return JSON.parse(JSON.stringify(now)) as typeof now;
}

test('a file format of the Memory home changes only with a new number', () => {
	const path = snapshotPath(HOME_FORMAT);
	const now = formatsNow();
	if (!existsSync(path)) {
		writeFileSync(path, `${JSON.stringify(now, undefined, '\t')}\n`);
		assert.fail(`format ${HOME_FORMAT} had no snapshot; it is written now: check it and commit ${path}`);
	}
	assert.deepEqual(
		now,
		JSON.parse(readFileSync(path, 'utf8')),
		`a file format of the Memory home is not the one of number ${HOME_FORMAT}: raise HOME_FORMAT (src/core/memory/home-format.ts) and run this test again, which writes the snapshot of the new number; never change the snapshot of a number that is on main, since a kalfa that writes it is in use`,
	);
});

test('a home that was not raised gets the files of its own number from this kalfa too', () => {
	for (const format of [BEFORE_NOTES, NOTES_FORMAT]) {
		// The format file in the ref of a machine says what its kalfa knows, whatever its home is.
		const filesOf = ({ 'ref of a machine': { [FORMAT_FILE]: _, ...ref }, ...rest }: ReturnType<typeof formatsNow>) => ({ ...rest, ref });
		assert.deepEqual(filesOf(formatsNow(format)), filesOf(JSON.parse(readFileSync(snapshotPath(format), 'utf8'))), `format ${format}`);
	}
});

const kindTask = (home: string, id: string, kind = true) => ({ path: join(layerOf(home).dir, 'tasks', `${id}.md`), text: renderRecord(kind ? task : taskBefore) });
const kindNote = (home: string, value: Note) => ({ path: notePath(notesOf(layerOf(home)), value.id), text: renderNote(value) });

test('a home stays at the number of the Notes until a file in it names a kind of work', () => {
	const home = newHome();
	commitHome(home, { write: [kindTask(home, 'feat-a', false), kindNote(home, noteBefore)] }, 'no kind');
	assert.equal(homeFormat(home), NOTES_FORMAT);
	commitHome(home, { write: [kindTask(home, 'feat-b')] }, 'a kind');
	assert.equal(homeFormat(home), KINDS_FORMAT);
	assert.deepEqual(git(home, 'show', '--format=', '--name-only', 'HEAD').split('\n').map((path) => path.split('/').at(-1)), ['format.yaml', 'feat-b.md']);
	commitHome(home, { write: [kindTask(home, 'feat-b', false)] }, 'no kind any more');
	assert.equal(homeFormat(home), KINDS_FORMAT, 'the number is never lowered');
});

test('each file that an older kalfa could not read raises the home: a Task Record, a Note, what is only in yours, and a copy', () => {
	const from = join(tempDir(), 'feat-c.md');
	writeFileSync(from, renderRecord(task));
	const changes: Record<string, (home: string) => Parameters<typeof commitHome>[1]> = {
		'a Task Record': (home) => ({ write: [kindTask(home, 'feat-b')] }),
		'a closed one in the archive': (home) => ({ write: [{ path: join(archiveOf(layerOf(home)).tasks, 'feat-b.md'), text: renderRecord(task) }] }),
		'a Note': (home) => ({ write: [kindNote(home, { ...noteBefore, kind: 'screen' })] }),
		'a Note whose yours has it': (home) => ({ write: [kindNote(home, { ...noteBefore, yours: ['kind'] })] }),
		'a copy': (home) => ({ copy: [{ path: join(layerOf(home).dir, 'tasks', 'feat-c.md'), from }] }),
	};
	for (const [what, change] of Object.entries(changes)) {
		const home = newHome();
		commitHome(home, change(home), what);
		assert.equal(homeFormat(home), KINDS_FORMAT, what);
	}
	const home = newHome();
	const says = { ...taskBefore, header: { ...taskBefore.header, goal: 'Two lines:\nkind: screen' } };
	commitHome(home, { write: [{ ...kindTask(home, 'feat-d'), text: renderRecord(says) }] }, 'a goal that says it');
	assert.equal(homeFormat(home), NOTES_FORMAT, 'the word in a text is no field');
});

test('a home that its old cards hold takes no kind of work, and stays as it is', () => {
	const home = newHome();
	commitHome(home, { write: [{ path: itemPath(layerOf(home), item.id), text: renderItem(item) }] }, 'a deferred item');
	assert.equal(homeFormat(home), BEFORE_NOTES);
	const head = git(home, 'rev-parse', 'HEAD');
	assert.throws(() => commitHome(home, { write: [kindTask(home, 'feat-b')] }, 'a kind'), /takes no kind of work yet: .*kalfa planner note migrate\); leave the kind out until then/);
	assert.deepEqual([git(home, 'rev-parse', 'HEAD'), git(home, 'status', '--porcelain'), homeFormat(home)], [head, '', BEFORE_NOTES]);
	commitHome(home, { write: [kindTask(home, 'feat-b', false)] }, 'no kind');
	assert.equal(homeFormat(home), BEFORE_NOTES);
});

test('a home of every format there was is read whole', () => {
	const formats = readdirSync(SNAPSHOTS).map((name) => Number(name.slice(0, -'.json'.length))).sort((a, b) => a - b);
	assert.deepEqual(formats, Array.from({ length: HOME_FORMAT }, (_, n) => n + 1));
	for (const format of formats) {
		const home = newHome();
		const { files } = JSON.parse(readFileSync(snapshotPath(format), 'utf8')) as { files: Record<string, string> };
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(home, path)), { recursive: true });
			writeFileSync(join(home, path), text);
		}
		const layer = layerOf(home);
		const [records, pack, items, threads] = [scanLayer(layer), scanPack(layer), scanDeferred(layer), scanThreads([home])];
		assert.deepEqual([records, pack, items, threads].flatMap((scan) => scan.problems), [], `format ${format}`);
		assert.deepEqual([records.records.length, pack.rules.length, items.items.length, threads.threads.length], [1, format >= 4 ? rules.length : 3, 1, 1], `format ${format}`);
		if (format >= 4) assert.deepEqual([records.records[0]?.header.machine, ...pack.rules.flatMap((rule) => rule.machine ?? [])], ['one', 'one', 'one', 'one']);
		assert.equal(readRegistry(home).length, 1);
		const notes = scanNotes([notesOf(layer)]);
		assert.deepEqual([notes.faults, notes.notes.length, notes.topics.length], [[], format > BEFORE_NOTES ? 2 : 1, format > BEFORE_NOTES ? 1 : 0], 'a deferred item is read as a Note');
		const path = join(layer.dir, 'tasks', 'feat-x.md');
		assert.equal(parseRecord(readFileSync(path, 'utf8'), path, 'feat-x').sections.length, 1);
		const inHome = format >= 3;
		assert.deepEqual([readRecordOf(layer, 'feat-x')?.id, copiesIn(layer)], inHome ? ['feat-x', []] : [undefined, ['feat-x']], 'before format 3 a Task Record of the home was the copy of a closed one');
		assert.deepEqual(daysIn(join(layerDaysDir(layer), 'one')), inHome ? ['2026-12-12', day] : []);
		assert.equal(homeFormat(home), format);
		assert.deepEqual(homeProblems(home), []);
	}
});

const git = (home: string, ...args: string[]) => execFileSync('git', ['-C', home, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
const write = (home: string, name: string) => commitHome(home, { write: [{ path: join(home, name), text: `${name}\n` }] }, `write ${name}`);

test('the first write gives a home its number, in its own commit, and no write after it does', () => {
	const home = newHome();
	mkdirSync(home, { recursive: true });
	git(home, 'init', '-q');
	writeFileSync(join(home, 'old.md'), 'old\n');
	git(home, 'add', '-A');
	git(home, 'commit', '-q', '-m', 'a home from before the number');
	assert.equal(homeFormat(home), undefined);
	assert.deepEqual(homeProblems(home), []);

	write(home, 'first.md');
	write(home, 'second.md');
	assert.equal(homeFormat(home), NOTES_FORMAT);
	assert.equal(git(home, 'log', '-2', '--format=%s', '--name-only'), 'write second.md\n\nsecond.md\nwrite first.md\n\nfirst.md\nformat.yaml');
	assert.equal(git(home, 'status', '--porcelain'), '');
});

/** Sets a home's number by hand, as a kalfa of that format would have. */
function setFormat(home: string, format: number): void {
	writeFileSync(formatPath(home), `format: ${format}\nadded-later: true\n`);
	git(home, 'add', '-A');
	git(home, 'commit', '-q', '-m', `format ${format}`);
}

test('a home with a newer number is read and written, keeps its number, and says to upgrade kalfa', () => {
	const home = newHome();
	const layer = layerOf(home);
	const header = { ...record.header, status: 'active' as const, 'superseded-by': undefined };
	commitHome(home, { write: [{ path: recordPath(layer, 'known'), text: renderMemoryRecord({ header, body: '' }) }] }, 'a record');
	const newer = HOME_FORMAT + 1;
	writeFileSync(recordPath(layer, 'newer'), renderMemoryRecord({ header, body: '' }).replace('type: fact', 'type: fact\nadded-later: one'));
	setFormat(home, newer);

	const scan = scanLayer(layer);
	assert.deepEqual(scan.records.map((r) => r.id), ['known'], 'a file it cannot read is left out, the others are read');
	assert.match(scan.problems.join(), /newer\.md: Memory record is not valid/);
	write(home, 'still.md');
	assert.equal(homeFormat(home), newer);
	assert.match(homeProblems(home).join(), new RegExp(`^its format ${newer} is newer than this kalfa knows \\(${HOME_FORMAT}\\): upgrade kalfa`));
});

test('the number of a fetched commit says that the live files must not move to it, before they do', () => {
	const remote = newHome();
	write(remote, 'first.md');
	const home = newHome();
	mkdirSync(dirname(home), { recursive: true });
	execFileSync('git', ['clone', '-q', remote, home]);
	const fetched = () => {
		git(home, 'fetch', '-q', 'origin');
		return newerFormat(parseFormat(git(home, 'show', 'FETCH_HEAD:format.yaml'), 'the fetched home'));
	};
	assert.equal(fetched(), undefined);
	setFormat(remote, HOME_FORMAT + 1);
	assert.match(fetched() ?? '', /upgrade kalfa/);
	assert.equal(homeFormat(home), NOTES_FORMAT, 'the fetch alone moved nothing');
	write(home, 'second.md');
	assert.deepEqual(homeProblems(home), []);
});

test('a format file that cannot be read refuses a write, is named, and stops no read', () => {
	const home = newHome();
	write(home, 'first.md');
	writeFileSync(formatPath(home), 'format: two\n');
	assert.throws(() => write(home, 'second.md'), /format\.yaml: the format file of a Memory home holds `format: <number>`/);
	assert.equal(existsSync(join(home, 'second.md')), false);
	assert.match(homeProblems(home).join(), /format\.yaml/);
	assert.deepEqual(scanLayer(layerOf(home)).problems, []);
});
