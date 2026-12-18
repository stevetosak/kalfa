// The files that are read as Notes (ADR 0006): cards and topics of booster and
// deferred items, with nothing lost and no time touched; and which number a
// write gives a home that has some.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderItem } from '../modules/planner/deferred.ts';
import { commitHome, deferredDir, projectLayerOfKey } from '../src/core/memory/home.ts';
import { BEFORE_NOTES, HOME_FORMAT, homeFormat } from '../src/core/memory/home-format.ts';
import { KNOWN_MACHINES } from '../src/core/memory/home-raise.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { readNote, renderNote, timeText } from '../src/core/planner/note.ts';
import { tempDir } from './helpers.ts';
import { git, stateOf } from './homes-fixtures.ts';
import { card, document, homeWith, inProject, item, NINE, NINE_LATER, noteMachine, oldTopic, putFiles, rawCard } from './note-fixtures.ts';

const KEY = 'github.com/o/shop';

/** A machine whose home has the number 6, with a card and an item of each kind. */
function unmoved() {
	const world = noteMachine();
	const home = memoryHome(world.env);
	homeWith(home, {
		[inProject(KEY, 'notes/3f9a01bc.json')]: card,
		[inProject(KEY, 'notes/aa01.json')]: rawCard('aa01', { later: true }),
		[inProject(KEY, 'notes/bb02.json')]: rawCard('bb02', { column: 'done', closed: { how: 'duplicate', at: NINE } }),
		[inProject(KEY, 'notes/topic-77aa00ff.json')]: oldTopic,
		[inProject(KEY, 'deferred/wait.md')]: item('open', 'condition: it is live\n'),
		[inProject(KEY, 'deferred/taken-one.md')]: item('taken', 'closed: 2026-02-03\n'),
		'personal/deferred/everywhere.md': item('dropped', 'closed: 2026-02-03\n'),
		'notes/cc03.json': rawCard('cc03', { key: KEY, project: 'Shop' }),
	});
	return { ...world, home };
}

test('a card is read as a Note with every field of it, and its times as they were written', async () => {
	const { json, shop } = unmoved();
	const { note } = await json(shop, ['show', '3f9a01bc']);
	const { version, ...rest } = note;
	assert.match(version, /^[0-9a-f]{16}$/);
	assert.deepEqual(rest, {
		id: '3f9a01bc',
		layer: 'project',
		key: KEY,
		shared: false,
		state: 'done',
		words: [{ text: 'Second idea', written: NINE_LATER }, { text: 'Dark mode?', written: NINE }],
		title: 'Dark mode',
		goal: 'A goal',
		doneWhen: 'It is dark',
		topic: '77aa00ff',
		yours: ['title', 'place'],
		task: { id: 'feat-dark', key: 'github.com/o/other' },
		ready: { at: NINE, machine: 'laptop' },
		closed: { at: NINE_LATER, result: 'It holds' },
		made: { at: NINE, machine: 'laptop' },
		booster: {
			schema: 1,
			project: 'Shop',
			taskProject: 'Other',
			contexts: { [NINE_LATER]: 'the window' },
			rank: 1.5,
			local: true,
			pullRequest: 'https://github.com/o/shop/pull/1',
			mark: card.mark,
			markRefused: true,
			sentBack: card.sentBack,
			closed: { how: 'accepted', session: { id: 's1', title: 'T' }, verdict: 'holds', done: 'The work' },
			joined: card.joined,
			unknown: { added: { later: [2, 1] } },
		},
	});
});

test('in a home with the number 6 the cards, topics and deferred items are listed as Notes, each in its state', async () => {
	const { json, run, outside, shop, home } = unmoved();
	const all = await json(outside, ['list', '--all', '--everywhere']);
	assert.deepEqual(all.problems, []);
	assert.equal(all.machine, 'laptop');
	assert.deepEqual(
		all.notes.map(({ id, layer, key, state }) => [id, layer, key, state]),
		[
			['everywhere', 'personal', undefined, 'dropped'],
			['3f9a01bc', 'project', KEY, 'done'],
			['aa01', 'project', KEY, 'deferred'],
			['bb02', 'project', KEY, 'dropped'],
			['taken-one', 'project', KEY, 'done'],
			['wait', 'project', KEY, 'deferred'],
			['cc03', 'machine', KEY, 'inbox'],
		],
	);
	const { version: _, ...wait } = all.notes.find(({ id }) => id === 'wait')!;
	assert.deepEqual(wait, { id: 'wait', layer: 'project', key: KEY, shared: false, state: 'deferred', words: [], title: 'Later on', body: 'Why it waits.', condition: 'it is live', yours: [], made: { at: '2026-01-02' } });
	assert.deepEqual(all.notes.find(({ id }) => id === 'taken-one')!.closed, { at: '2026-02-03' }, 'a day stays a day');
	const { version: __, ...topic } = all.topics[0]!;
	assert.deepEqual(topic, { id: '77aa00ff', layer: 'project', key: KEY, shared: false, name: 'Looks', about: 'How it looks', yours: ['name'], made: NINE, booster: { schema: 1, project: 'Shop', local: true, unknown: { added: 1 } } });
	assert.deepEqual(all.places.map(({ layer, form }) => [layer, form]), [['personal', 1], ['project', 1], ['machine', 1]]);
	assert.equal(all.places[1]!.dir, join(home, inProject(KEY, 'notes')));
	assert.deepEqual((await json(shop, ['list'])).notes.map(({ id }) => id), ['aa01', 'wait', 'cc03'], 'without --all: the open ones');
	assert.equal((await run(shop, ['list', '--state', 'deferred'])).out, `${KEY}:\n- aa01 (deferred, 2026-01-05): Idea aa01\n- wait (deferred, 2026-01-02): Later on\n  when: it is live`);
});

test('a home with the number 6 takes no write of a Note, says why, and stays as it is; other writes go on and leave the number', async () => {
	const { refusal, json, run, outside, shop, home } = unmoved();
	const { note } = await json(shop, ['show', 'aa01']);
	const before = stateOf(home);
	const writes: [string[], string?][] = [
		[['add', '--title', 'New']],
		[['add', '--layer', 'personal', '--title', 'New']],
		[['change', 'aa01', '--title', 'New']],
		[['change', 'wait', '--state', 'dropped', '--result', 'no']],
		[['apply', '--operator'], document([{ add: { id: 'dd04', key: KEY, words: [{ text: 'New' }] } }])],
		[['apply', '--operator'], document([{ change: 'aa01', base: note.version, set: { state: 'ready' } }])],
		[['apply', '--operator'], document([{ remove: 'aa01', base: note.version }])],
		[['apply', '--operator'], document([{ topic: '88', set: { name: 'New', key: KEY } }])],
	];
	for (const [args, stdin] of writes) assert.match(await refusal(args[0] === 'apply' ? outside : shop, args, stdin), /takes no Notes yet: its cards and deferred items are in the form from before the Notes/);
	assert.equal(stateOf(home), before);
	commitHome(home, { write: [{ path: join(home, 'other.md'), text: 'other\n' }] }, 'another write');
	assert.equal(homeFormat(home), BEFORE_NOTES);
	assert.equal(git(home, 'show', '--format=', '--name-only', 'HEAD'), 'other.md');
	assert.equal((await run(shop, ['show', 'aa01'])).code, 0);
});

test('a file that cannot be read is named with its field and without its text, and the others are listed', async () => {
	const { json, refusal, outside, home } = unmoved();
	putFiles(home, {
		[inProject(KEY, 'notes/broken.json')]: '{"title": "secret words"',
		[inProject(KEY, 'notes/dd01.json')]: { ...rawCard('dd01'), column: 'secret words' },
		[inProject(KEY, 'notes/dd02.json')]: rawCard('other'),
		[inProject(KEY, 'notes/dd03.json')]: { schema: 3, id: 'dd03', secret: 'words' },
		[inProject(KEY, 'notes/.dd04.json')]: 'half',
		[inProject(KEY, 'deferred/bad.md')]: '---\nsummary: "secret words\n---\n',
	});
	const { notes, problems } = await json(outside, ['list', '--all', '--everywhere']);
	assert.equal(notes.length, 7);
	const inNotes = (name: string) => join(home, inProject(KEY, `notes/${name}.json`));
	assert.deepEqual(problems.map((problem) => problem.split(': ')[0]), [...['broken', 'dd01', 'dd02', 'dd03'].map(inNotes), join(home, inProject(KEY, 'deferred/bad.md'))]);
	assert.match(problems.join('\n'), /not valid JSON\n.*column: .*\n.*its id is not its name\n.*schema 3 is newer than this kalfa reads \(2\); upgrade kalfa\n.*not a deferred item/);
	assert.ok(!problems.join().includes('secret'));
	assert.match(await refusal(outside, ['show', 'dd01']), /dd01 cannot be read/);
});

test('a deferred item as kalfa defer writes it is one that is read here', () => {
	const layer = projectLayerOfKey('/home', KEY);
	assert.ok(deferredDir(layer).endsWith('/deferred'));
	const header = { schema: 1, status: 'taken', summary: 'Later: "it"', created: '2026-01-02', condition: 'when #1 is in', closed: '2026-01-03' } as const;
	const { env, json, shop } = noteMachine();
	homeWith(memoryHome(env), { [inProject(KEY, 'deferred/x.md')]: renderItem({ header, body: 'One\n\nTwo' }) });
	return json(shop, ['show', 'x']).then(({ note }) => assert.deepEqual([note.title, note.condition, note.body, note.closed], [header.summary, header.condition, 'One\n\nTwo', { at: header.closed }]));
});

test('the file of a Note gives back the same text: the times, and the block of booster in its own order', () => {
	const booster = { zebra: [1, { b: 1, a: 2 }], schema: 4, rank: 0.1, contexts: { [NINE]: 'x' } };
	const text = renderNote({ schema: 2, id: 'a1', state: 'ready', words: [{ text: 'Ünïcode "x"\n2', written: NINE }], ready: { at: NINE_LATER }, made: { at: NINE }, booster });
	const read = readNote(JSON.parse(text), 'a1.json', 'a1');
	assert.equal(renderNote(read), text);
	assert.equal(JSON.stringify(read.booster), JSON.stringify(booster));
	assert.ok(text.includes(NINE) && text.includes(NINE_LATER));
	assert.equal(timeText(new Date('2026-01-05T09:10:40.120Z')), '2026-01-05T09:10:40.12Z');
	assert.equal(timeText(new Date('2026-01-05T09:10:00.000Z')), '2026-01-05T09:10:00Z');
});

// The number of a home.

const write = (home: string, name = 'a.md') => commitHome(home, { write: [{ path: join(home, name), text: 'a\n' }] }, `write ${name}`);

test('the first write raises a home with no card, topic or deferred item, and no other', () => {
	const kinds: Record<string, Record<string, string | object>> = {
		none: {},
		'a card': { [inProject(KEY, 'notes/a1.json')]: rawCard('a1') },
		'a topic': { 'personal/notes/topic-a1.json': oldTopic },
		'a card of no project': { 'notes/a1.json': rawCard('a1') },
		'a deferred item': { 'personal/deferred/x.md': item('dropped') },
		'a file that nobody can read': { 'notes/a1.json': '{' },
	};
	for (const [kind, files] of Object.entries(kinds)) {
		const home = memoryHome({ HOME: tempDir() });
		homeWith(home, files);
		write(home);
		assert.equal(homeFormat(home), kind === 'none' ? HOME_FORMAT : BEFORE_NOTES, kind);
	}
});

test('a home from before the numbers with a card gets the number 6, and a new one whose first file is a card too', () => {
	const old = memoryHome({ HOME: tempDir() });
	mkdirSync(old, { recursive: true });
	git(old, 'init', '-q');
	putFiles(old, { 'notes/a1.json': rawCard('a1') });
	write(old);
	assert.equal(homeFormat(old), BEFORE_NOTES);
	const brought = memoryHome({ HOME: tempDir() });
	const from = join(tempDir(), 'a1.json');
	writeFileSync(from, JSON.stringify(rawCard('a1')));
	commitHome(brought, { copy: [{ path: join(brought, inProject(KEY, 'notes/a1.json')), from }] }, 'a moved project');
	assert.equal(homeFormat(brought), BEFORE_NOTES);
});

/** Puts the ref of a machine into a home, as a fetch does. */
function saidBy(home: string, machine: string, format: string): void {
	const made = (args: string[], input: string) => execFileSync('git', ['-C', home, ...args], { input, encoding: 'utf8' }).trim();
	const tree = made(['mktree'], `100644 blob ${made(['hash-object', '-w', '--stdin'], format)}\tformat.yaml\n`);
	git(home, 'update-ref', `${KNOWN_MACHINES}${machine}`, git(home, 'commit-tree', '-m', machine, tree));
}

test('a home that machines share is raised only when each of them says that it knows the number', async () => {
	const { env, refusal, json, shop } = noteMachine();
	const home = memoryHome(env);
	homeWith(home, {});
	saidBy(home, 'desk', 'format: 6\n');
	saidBy(home, 'laptop', 'format: 6\nknows: 7\n');
	write(home);
	assert.equal(homeFormat(home), BEFORE_NOTES);
	assert.match(await refusal(shop, ['add', '--title', 'New']), /the kalfa of desk did not say that it reads Notes: upgrade it there/);
	saidBy(home, 'desk', 'format: 6\nknows: 7\n');
	const { note } = await json(shop, ['add', '--title', 'New']);
	assert.equal(homeFormat(home), HOME_FORMAT);
	assert.match(git(home, 'show', '--format=%s', '--name-only', 'HEAD'), new RegExp(`^note add ${note.id} \\(${KEY}\\)\\n\\nformat.yaml\\n.*/notes/${note.id}.json$`));
	assert.match(readFileSync(join(home, 'format.yaml'), 'utf8'), /^format: 7$/m);
});
