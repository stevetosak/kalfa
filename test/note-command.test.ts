// `kalfa planner note` in a home that takes Notes (ADR 0006): what each
// subcommand does and prints, and each refusal. The JSON is a contract with
// booster, so the documents are pinned whole.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { HOME_FORMAT, homeFormat, KINDS_FORMAT, NOTES_FORMAT } from '../src/core/memory/home-format.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { notesCommand } from '../src/cli/commands/notes.ts';
import { captureIo, machineNamed } from './helpers.ts';
import { git, stateOf } from './homes-fixtures.ts';
import { card, document, homeWith, inProject, item, NINE, NINE_LATER, noteMachine, oldTopic, putFiles, rawCard, runNote } from './note-fixtures.ts';

const KEY = 'github.com/o/shop';
const OTHER = 'github.com/o/other';
const TIME = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;

/** A home that takes Notes, with one of the Operator's, one of an agent and a topic. */
async function moved() {
	const world = noteMachine([KEY, OTHER]);
	const home = memoryHome(world.env);
	await world.apply([
		{ topic: '77aa00ff', set: { key: KEY, name: 'Looks' } },
		{ add: { id: '3f9a01bc', key: KEY, words: [{ text: 'Dark mode?' }], title: 'Dark', booster: { schema: 1, rank: 1.5 } } },
	]);
	const { note } = await world.json(world.shop, ['add', '--title', 'An agent found this', '--id', 'abcd0001'], 'Its proof.\n');
	const get = async (id: string) => (await world.json(world.outside, ['show', id])).note;
	const fileOf = (id: string) => join(home, inProject(KEY, `notes/${id}.json`));
	return { ...world, home, note, get, fileOf };
}

test('add makes a Note in the inbox, with the body from stdin and the place of the directory', async () => {
	const { note, json, shop, outside, home, fileOf } = await moved();
	const { version, made, ...rest } = note;
	assert.deepEqual(rest, { id: 'abcd0001', layer: 'project', key: KEY, shared: false, state: 'inbox', words: [], title: 'An agent found this', body: 'Its proof.', yours: [] });
	assert.match(made.at, TIME);
	assert.equal(made.machine, 'laptop');
	assert.match(version, /^[0-9a-f]{16}$/);
	assert.ok(existsSync(fileOf('abcd0001')));
	assert.match(git(home, 'log', '-1', '--format=%s'), /^note add abcd0001 \(github\.com\/o\/shop\)$/);

	const later = (await json(shop, ['add', '--title', 'Later', '--state', 'deferred', '--when', 'it is live', '--layer', 'personal', '--topic', '77aa00ff', '--goal', 'G', '--done-when', 'D', '--task', 'feat-x', '--task-project', OTHER])).note;
	assert.match(later.id, /^[0-9a-f]{8}$/);
	assert.deepEqual([later.layer, later.key, later.state, later.condition, later.topic, later.goal, later.doneWhen, later.task], ['personal', undefined, 'deferred', 'it is live', '77aa00ff', 'G', 'D', { id: 'feat-x', key: OTHER }]);
	const none = (await json(outside, ['add', '--title', 'Of no project'])).note;
	assert.deepEqual([none.layer, none.key, none.shared], ['machine', undefined, false]);
	assert.ok(existsSync(join(home, 'notes', `${none.id}.json`)));
	const words = (await json(shop, ['add', '--operator', '--words', 'My idea', '--title', 'Mine'])).note;
	assert.deepEqual([words.words.map(({ text }) => text), words.yours], [['My idea'], ['title']]);
});

test('an add that is repeated with its id adds nothing and gives the Note as it is; the id of another Note is refused', async () => {
	const { apply, json, refusal, shop, outside, home, get } = await moved();
	const add = { id: '3f9a01bc', key: KEY, words: [{ text: 'Dark mode?' }] };
	const before = stateOf(home);
	assert.deepEqual(await apply([{ add }]), { notes: [await get('3f9a01bc')], topics: [] });
	assert.equal((await json(shop, ['add', '--title', 'An agent found this', '--id', 'abcd0001'], 'Its proof.')).note.id, 'abcd0001');
	assert.deepEqual((await apply([{ topic: '77aa00ff', set: { key: KEY, name: 'Looks' } }])).topics.length, 1);
	assert.match(await refusal(outside, ['apply', '--operator'], document([{ add: { ...add, words: [{ text: 'Other words' }] } }])), /3f9a01bc: another Note has this id/);
	assert.match(await refusal(shop, ['add', '--title', 'Other', '--id', 'abcd0001']), /another Note has this id/);
	assert.match(await refusal(outside, ['apply', '--operator'], document([{ topic: '77aa00ff', set: { name: 'Other' } }])), /topic-77aa00ff: another topic has this id/);
	assert.equal(stateOf(home), before);
});

test('change sets the fields that it names on the Note as it is now, and an empty text takes one away', async () => {
	const { json, run, shop, get, home } = await moved();
	const { note } = await json(shop, ['change', 'abcd0001', '--goal', 'A goal', '--task', 'feat-x', '--topic', '77aa00ff', '--body'], 'More.');
	assert.deepEqual([note.title, note.goal, note.body, note.task, note.topic], ['An agent found this', 'A goal', 'More.', { id: 'feat-x' }, '77aa00ff']);
	const next = (await json(shop, ['change', 'abcd0001', '--goal', '', '--task', ''])).note;
	assert.deepEqual(['goal' in next, 'task' in next, next.body], [false, false, 'More.']);
	assert.deepEqual(await get('abcd0001'), next);
	const commits = git(home, 'rev-list', '--count', 'HEAD');
	assert.equal((await run(shop, ['change', 'abcd0001', '--title', 'An agent found this'])).code, 0);
	assert.equal(git(home, 'rev-list', '--count', 'HEAD'), commits, 'a change that changes nothing makes no commit');
});

test('each state has what belongs to it: the condition, the yes with its machine, the close with its result', async () => {
	const { json, shop } = await moved();
	const change = async (...args: string[]) => (await json(shop, ['change', 'abcd0001', ...args])).note;
	assert.equal((await change('--state', 'deferred', '--when', 'it is live')).condition, 'it is live');
	const ready = await change('--state', 'ready', '--operator');
	assert.match(ready.ready!.at, TIME);
	assert.deepEqual([ready.ready!.machine, ready.condition], ['laptop', undefined]);
	assert.deepEqual((await change('--goal', 'G')).ready, ready.ready, 'the yes keeps its time');
	const done = await change('--state', 'done', '--result', 'It became feat-x.');
	assert.match(done.closed!.at, TIME);
	assert.deepEqual([done.closed!.result, done.ready], ['It became feat-x.', ready.ready]);
	assert.deepEqual((await change('--result', 'It became feat-y.')).closed, { at: done.closed!.at, result: 'It became feat-y.' });
	const back = await change('--state', 'inbox');
	assert.deepEqual([back.closed, back.ready, back.condition], [undefined, undefined, undefined]);
	assert.equal((await change('--state', 'dropped', '--result', 'Nobody needs it.')).state, 'dropped');
});

test('list gives what the session sees, and with --everywhere all that it may read, with the folder of each Agent', async () => {
	const { json, run, repos, shop, outside, home } = await moved();
	putFiles(home, { 'agents.yaml': 'schema: 1\nagents:\n  pay:\n    store: github.com/o/pay\n' });
	await json(shop, ['change', 'abcd0001', '--state', 'done', '--result', 'r']);
	const ids = async (cwd: string, ...args: string[]) => (await json(cwd, ['list', ...args])).notes.map(({ id }) => id);
	assert.deepEqual(await ids(shop), ['3f9a01bc']);
	assert.deepEqual(await ids(shop, '--all'), ['3f9a01bc', 'abcd0001']);
	assert.deepEqual(await ids(shop, '--state', 'done'), ['abcd0001']);
	assert.deepEqual(await ids(shop, '--all', '--layer', 'personal'), []);
	assert.deepEqual(await ids(repos[1]!, '--all'), [], 'another project');
	assert.deepEqual(await ids(outside, '--all'), []);
	const all = await json(outside, ['list', '--everywhere', '--all']);
	assert.deepEqual(all.notes.map(({ id }) => id), ['3f9a01bc', 'abcd0001']);
	assert.deepEqual(all.places, [
		{ layer: 'personal', shared: false, dir: join(home, 'personal', 'notes'), form: 2 },
		{ layer: 'project', key: 'github.com/o/pay', shared: false, dir: join(home, inProject('github.com/o/pay', 'notes')), form: 2 },
		{ layer: 'project', key: KEY, shared: false, dir: join(home, inProject(KEY, 'notes')), form: 2 },
		{ layer: 'machine', shared: false, dir: join(home, 'notes'), form: 2 },
	]);
	assert.deepEqual(Object.keys(all), ['machine', 'notes', 'topics', 'places', 'problems']);
	assert.equal((await run(repos[1]!, ['list'])).out, 'no open Notes here (--all shows the closed ones)');
});

test('list --folder adds the place of each folder and says which folders belong to it, also for a project with no Note and no Agent', async () => {
	const { json, env, repos, shop, outside, home } = await moved();
	const gone = join(outside, 'gone');
	const inside = join(shop, 'src');
	mkdirSync(inside);
	const { places, notes } = await json(outside, ['list', '--everywhere', ...[shop, inside, repos[1]!, outside, gone, shop].flatMap((folder) => ['--folder', folder])]);
	assert.deepEqual(places, [
		{ layer: 'personal', shared: false, dir: join(home, 'personal', 'notes'), form: 2 },
		{ layer: 'project', key: KEY, shared: false, dir: join(home, inProject(KEY, 'notes')), form: 2, folders: [shop, inside] },
		{ layer: 'machine', shared: false, dir: join(home, 'notes'), form: 2, folders: [outside, gone] },
		{ layer: 'project', key: OTHER, shared: false, dir: join(home, inProject(OTHER, 'notes')), form: 2, folders: [repos[1]] },
	]);
	assert.equal(notes.length, 2, 'a place that was there already is read once');
	const near = await json(outside, ['list', '--folder', shop]);
	assert.deepEqual([near.notes.length, near.places.map(({ folders }) => folders)], [2, [undefined, undefined, [shop]]]);
	const asked = captureIo(outside, env);
	await notesCommand.run([shop, inside, repos[1]!, outside, gone, '--json'], asked);
	const dirOf = (folder: string) => places.find(({ folders }) => folders?.includes(folder))?.dir;
	for (const { folder, dir } of JSON.parse(asked.stdout[0]!).places) assert.equal(dirOf(folder), dir, 'the same as kalfa notes says');
});

test('a ready Note gets the yes of another machine anew, and that of its own only once', async () => {
	const { apply, get, env, outside, home } = await moved();
	const ready = async (by: typeof env, ...args: string[]) => {
		const { code, out, err } = await runNote(outside, by, ['apply', '--json', ...args], document([{ change: '3f9a01bc', base: (await get('3f9a01bc')).version, set: { state: 'ready' } }]));
		return { code, err, note: code === 0 ? JSON.parse(out).notes[0] : undefined };
	};
	await apply([{ change: '3f9a01bc', base: (await get('3f9a01bc')).version, set: { state: 'ready' } }]);
	const first = await get('3f9a01bc');
	const before = stateOf(home);
	assert.deepEqual((await ready(env, '--operator')).note, first, 'the same machine changes nothing');
	const desk = machineNamed('desk', env.HOME);
	assert.match((await ready(desk)).err, /3f9a01bc: ready is the Operator's alone/);
	assert.equal(stateOf(home), before);
	const { note } = await ready(desk, '--operator');
	assert.equal(note.ready.machine, 'desk');
	assert.ok(Date.parse(note.ready.at) > Date.parse(first.ready!.at));
	assert.deepEqual({ ...note, ready: first.ready, version: first.version }, first, 'all else stays');
	await apply([{ change: '3f9a01bc', base: note.version, set: { goal: 'G' } }]);
	assert.deepEqual((await get('3f9a01bc')).ready, note.ready, 'a change that sets no state leaves it');
});

test('show prints the whole Note for a person and names what is for the board alone', async () => {
	const { run, shop, get } = await moved();
	const { version, words, made } = await get('3f9a01bc');
	assert.equal((await run(shop, ['show', '3f9a01bc'])).out, `3f9a01bc (${KEY}): Dark\n\nState: inbox\nMade: ${made.at} on laptop\nThe Operator's: title\nFor the board: rank\nVersion: ${version}\n\nWords of ${words[0]!.written}:\nDark mode?`);
	assert.deepEqual(await run(shop, ['show', 'none']), { code: 1, out: '', err: 'no Note none here (kalfa planner note list --all)' });
});

test('apply makes several changes as one commit and prints what it changed', async () => {
	const { apply, get, home, fileOf } = await moved();
	const [mine, agents] = [await get('3f9a01bc'), await get('abcd0001')];
	const before = Number(git(home, 'rev-list', '--count', 'HEAD'));
	const { notes, topics } = await apply([
		{ topic: '88bb', set: { key: KEY, name: 'New', booster: { schema: 1 } } },
		{ add: { id: '5c00d1e2', key: KEY, topic: '88bb', words: [{ text: 'One' }, { text: 'Two', written: NINE }, { text: 'Three' }], yours: ['place'] } },
		{ change: '3f9a01bc', base: mine.version, set: { state: 'ready', booster: { zoo: 1, schema: 2 } } },
		{ remove: 'abcd0001', base: agents.version },
	]);
	assert.equal(Number(git(home, 'rev-list', '--count', 'HEAD')), before + 1);
	assert.equal(git(home, 'log', '-1', '--format=%s'), 'note apply: add topic-88bb, add 5c00d1e2, change 3f9a01bc, remove abcd0001');
	assert.equal(git(home, 'status', '--porcelain'), '');
	assert.deepEqual([notes.map(({ id }) => id), topics.map(({ id }) => id)], [['5c00d1e2', '3f9a01bc'], ['88bb']]);
	assert.equal(existsSync(fileOf('abcd0001')), false);
	const times = notes[0]!.words.map(({ written }) => written);
	assert.equal(times[1], NINE, 'a time that booster has goes through unchanged');
	assert.equal(new Set(times).size, 3, 'each of the new words has a time of its own');
	assert.ok(Date.parse(times[0]!) > Date.parse(times[2]!), 'the newest first');
	assert.deepEqual(notes[0]!.yours, ['place']);
	assert.equal(JSON.stringify(notes[1]!.booster), '{"zoo":1,"schema":2}', 'the block is replaced whole');
	assert.deepEqual(notes[1], await get('3f9a01bc'));
	const same = await apply([{ change: '3f9a01bc', base: notes[1]!.version, set: { booster: null, yours: null, words: [{ text: 'Dark mode!', written: mine.words[0]!.written }] } }]);
	assert.deepEqual([same.notes[0]!.booster, same.notes[0]!.yours, same.notes[0]!.words], [undefined, [], [{ text: 'Dark mode!', written: mine.words[0]!.written }]]);
	assert.deepEqual((await apply([{ remove: 'topic-88bb', base: topics[0]!.version }])), { notes: [], topics: [] });
});

test('a stale base writes nothing, has the exit code 3, and gives each thing as it is now', async () => {
	const { run, apply, json, get, outside, shop, home } = await moved();
	const old = await get('3f9a01bc');
	await json(shop, ['change', '3f9a01bc', '--goal', 'From elsewhere']);
	const [topic] = (await json(shop, ['list'])).topics;
	await apply([{ topic: '77aa00ff', base: topic!.version, set: { about: 'More' } }]);
	const before = stateOf(home);
	const changes = [
		{ add: { id: 'ee01', key: KEY, words: [{ text: 'New' }] } },
		{ change: '3f9a01bc', base: old.version, set: { title: 'Other' } },
		{ remove: 'gone01', base: old.version },
		{ topic: '77aa00ff', base: topic!.version, set: { name: 'Other' } },
	];
	const { code, out, err } = await run(outside, ['apply', '--operator', '--json'], document(changes));
	assert.deepEqual([code, err], [3, '']);
	const now = (await json(shop, ['list'])).topics[0];
	assert.deepEqual(JSON.parse(out), { schema: 2, conflicts: [{ id: '3f9a01bc', why: 'changed', note: await get('3f9a01bc') }, { id: 'gone01', why: 'gone' }, { id: 'topic-77aa00ff', why: 'changed', topic: now }] });
	const one = await run(shop, ['change', '3f9a01bc', '--title', 'Other', '--base', old.version]);
	assert.equal(one.code, 3);
	assert.match(one.err, /3f9a01bc changed since that version \(now [0-9a-f]{16}\); nothing was written/);
	assert.equal(stateOf(home), before);
});

test('without --operator kalfa refuses ready, words, what is in yours, and a removal; all else an agent may do', async () => {
	const { refusal, json, apply, get, outside, shop, home } = await moved();
	const mine = await get('3f9a01bc');
	const topic = (await json(shop, ['list'])).topics[0]!;
	await apply([{ change: '3f9a01bc', base: mine.version, set: { topic: '77aa00ff' } }]);
	const { version } = await get('3f9a01bc');
	assert.deepEqual((await get('3f9a01bc')).yours, ['title', 'place']);
	const before = stateOf(home);
	const set = (fields: object) => document([{ change: '3f9a01bc', base: version, set: fields }]);
	const refused: [string[], RegExp, string?][] = [
		[['change', 'abcd0001', '--state', 'ready'], /abcd0001: ready is the Operator's alone/],
		[['add', '--title', 'T', '--state', 'ready'], /ready is the Operator's alone/],
		[['add', '--words', 'Not theirs'], /a change of its words is the Operator's alone/],
		[['change', '3f9a01bc', '--title', 'Other'], /a change of title, which they gave it, is the Operator's alone/],
		[['change', '3f9a01bc', '--title', ''], /a change of title/],
		[['change', '3f9a01bc', '--topic', ''], /a change of place/],
		[['change', '3f9a01bc', '--state', 'deferred'], /a change of place/],
		[['apply'], /a change of its words/, set({ words: [{ text: 'Other' }] })],
		[['apply'], /a change of its words/, set({ words: null })],
		[['apply'], /what is listed in yours/, set({ yours: null })],
		[['apply'], /ready is the Operator's alone/, set({ state: 'ready' })],
		[['apply'], /to remove it is the Operator's alone/, document([{ remove: '3f9a01bc', base: version }])],
		[['apply'], /topic-77aa00ff: to remove it/, document([{ remove: 'topic-77aa00ff', base: topic.version }])],
		[['apply'], /topic-77aa00ff: a change of name/, document([{ topic: '77aa00ff', base: topic.version, set: { name: 'Other' } }])],
		[['apply'], /a change of its words/, document([{ add: { id: 'ff01', words: [{ text: 'Not theirs' }] } }])],
	];
	for (const [args, why, stdin] of refused) assert.match(await refusal(args[0] === 'apply' ? outside : shop, args, stdin), why);
	assert.equal(stateOf(home), before);
	const shaped = await apply([{ change: '3f9a01bc', base: version, set: { goal: 'G', doneWhen: 'D', body: 'B', task: { id: 'feat-x' }, booster: { schema: 1 }, title: 'Dark' } }, { topic: '99', set: { key: KEY, name: "An agent's" } }], []);
	assert.deepEqual([shaped.notes[0]!.yours, shaped.topics[0]!.yours], [['title', 'place'], []], 'what an agent gives is not listed as the Operator\'s');
	assert.equal((await json(shop, ['change', '3f9a01bc', '--state', 'done', '--result', 'on their word'])).note.state, 'done');
});

test('a Note has a kind of work where somebody named one: in its text, its JSON, the list and the file; an empty one takes it away', async () => {
	const { run, json, refusal, shop, home, fileOf } = await moved();
	const text = async (...args: string[]) => (await run(shop, args)).out;
	assert.equal(homeFormat(home), NOTES_FORMAT);
	assert.doesNotMatch((await text('list')) + (await text('show', 'abcd0001')), /[Kk]ind/);
	const added = (await json(shop, ['add', '--title', 'A page', '--id', 'ab12', '--kind', 'screen'])).note;
	assert.deepEqual([added.kind, added.yours], ['screen', []], 'an agent may name it');
	assert.equal(homeFormat(home), KINDS_FORMAT);
	assert.match(await text('list'), /^- ab12 \(inbox, \d{4}-\d\d-\d\d, kind screen\): A page$/m);
	assert.match(await text('show', 'ab12'), /^Kind of work: screen$/m);
	assert.equal((await json(shop, ['list'])).notes.find(({ id }) => id === 'ab12')!.kind, 'screen');
	assert.equal((await json(shop, ['change', 'ab12', '--kind', 'structure'])).note.kind, 'structure');
	assert.equal((await json(shop, ['change', 'ab12', '--goal', 'G'])).note.kind, 'structure');
	assert.equal('kind' in (await json(shop, ['change', 'ab12', '--kind', ''])).note, false);
	assert.equal('kind' in JSON.parse(readFileSync(fileOf('ab12'), 'utf8')), false);
	assert.match(await refusal(shop, ['add', '--title', 'T', '--kind', 'large']), /--kind is small, screen, structure, direction or research, not 'large'/);
});

test("the kind that the Operator gave is in yours, and an agent's change of it is refused as for the title", async () => {
	const { apply, refusal, get, outside, shop, home } = await moved();
	const { version } = await get('3f9a01bc');
	const [given] = (await apply([{ change: '3f9a01bc', base: version, set: { kind: 'direction' } }])).notes;
	assert.deepEqual([given!.kind, given!.yours], ['direction', ['title', 'kind']]);
	const before = stateOf(home);
	const set = (fields: object) => document([{ change: '3f9a01bc', base: given!.version, set: fields }]);
	for (const fields of [{ kind: 'small' }, { kind: null }]) assert.match(await refusal(outside, ['apply'], set(fields)), /3f9a01bc: a change of kind, which they gave it, is the Operator's alone/);
	assert.match(await refusal(shop, ['change', '3f9a01bc', '--kind', 'small']), /a change of kind, which they gave it/);
	assert.match(await refusal(outside, ['apply', '--operator'], set({ kind: 'large' })), /changes\.0: set\.kind: /);
	assert.equal(stateOf(home), before);
	const listed = (await apply([{ change: '3f9a01bc', base: given!.version, set: { yours: ['kind'] } }])).notes[0]!;
	const [taken] = (await apply([{ change: '3f9a01bc', base: listed.version, set: { kind: null } }])).notes;
	assert.deepEqual([taken!.kind, taken!.yours], [undefined, []]);
});

test('what the Operator writes is listed in yours until they empty it', async () => {
	const { json, shop } = await moved();
	const yours = async (...args: string[]) => (await json(shop, ['change', 'abcd0001', '--operator', ...args])).note.yours;
	assert.deepEqual(await yours('--goal', 'G', '--done-when', 'D'), ['goal', 'doneWhen']);
	assert.deepEqual(await yours('--goal', ''), ['doneWhen']);
	assert.deepEqual(await yours('--state', 'ready'), ['doneWhen']);
	assert.deepEqual(await yours('--state', 'deferred'), ['doneWhen', 'place']);
});

test('a document or a field that is wrong is refused whole, with its name and never its text', async () => {
	const { refusal, run, get, outside, shop, home } = await moved();
	const { version } = await get('3f9a01bc');
	const before = stateOf(home);
	const on = (set: object) => document([{ change: '3f9a01bc', base: version, set }]);
	const add = (fields: object) => document([{ add: { id: 'ff01', key: KEY, words: [{ text: 'w' }], ...fields } }]);
	const refused: [string, RegExp][] = [
		['{"schema": 2, "changes": "secret', /^the document of changes on stdin is not valid JSON$/],
		['{"schema": 1, "changes": [{}]}', /schema/],
		[document([]), /changes/],
		[document([{ add: { id: 'a' }, remove: 'b' }]), /changes\.0: a change is one of add, change, remove, topic/],
		[document([{ change: '3f9a01bc', set: { title: 'x' } }]), /changes\.0: a change names the version/],
		[document([{ remove: '3f9a01bc' }]), /base/],
		[on({ other: 1 }), /changes\.0: set: Unrecognized key/],
		[on({ ready: { at: NINE } }), /Unrecognized key: "ready"/],
		[on({ state: 'secret' }), /set\.state/],
		[on({ title: 'secret\nsecret' }), /set\.title: it is one line/],
		[on({ goal: ' ' }), /set\.goal: it is empty/],
		[on({ words: [{ text: 'secret', written: 'now' }] }), /set\.words\.0\.written: a time is ISO 8601/],
		[on({ booster: { rank: 1 } }), /set\.booster\.schema/],
		[on({ condition: 'secret' }), /3f9a01bc: only a deferred Note has a condition/],
		[on({ result: 'secret' }), /only a Note that is done or dropped has a result/],
		[on({ topic: 'none' }), /3f9a01bc: no topic none in the home/],
		[document([{ change: '3f9a01bc', base: version, expectedHome: 'secret', set: { goal: 'x' } }]), /changes\.0: expectedHome/],
		[document([{ remove: '3f9a01bc', base: version, expectedHome: 'local' }]), /Unrecognized key: "expectedHome"/],
		[add({ id: 'topic-1' }), /an id does not start with topic-/],
		[add({ id: '../x' }), /an id is letters, digits and dashes/],
		[add({ key: '../../x' }), /a project is named by its key/],
		[document([{ add: { id: 'ff01' } }]), /ff01: a Note has a title or words/],
		[document([{ add: { id: 'ff01', title: 'a' } }, { add: { id: 'ff01', title: 'a' } }]), /ff01 is changed twice/],
		[document([{ topic: 'ff01', set: {} }]), /topic-ff01: a new topic has a name/],
	];
	for (const [text, why] of refused) {
		const said = await refusal(outside, ['apply', '--operator', '--json'], text);
		assert.match(said, why);
		assert.ok(!said.includes('secret'), said);
	}
	assert.match(await refusal(shop, ['change', 'abcd0001', '--state', 'done']), /give --result/);
	assert.match(await refusal(shop, ['change', 'abcd0001']), /name a field to change/);
	assert.match(await refusal(shop, ['add', '--title', 'x', '--state', 'done']), /close it with change/);
	assert.equal((await run(outside, ['change', 'none', '--title', 'x'])).code, 1);
	assert.equal(stateOf(home), before);
});

test('on a machine with one home every text is expected in the Local one', async () => {
	const { apply, run, get, outside, home } = await moved();
	const { version } = await get('3f9a01bc');
	const change = (expectedHome: string) => ({ change: '3f9a01bc', base: version, expectedHome, set: { goal: 'G' } });
	const before = stateOf(home);
	const { code, out } = await run(outside, ['apply', '--operator', '--json'], document([change('shared')]));
	assert.deepEqual([code, JSON.parse(out)], [3, { schema: 2, conflicts: [{ id: '3f9a01bc', why: 'home', note: await get('3f9a01bc') }] }]);
	assert.equal(stateOf(home), before);
	assert.equal((await apply([change('local')])).notes[0]!.goal, 'G');
});

test('a key moves a Note to that project, and no key to this machine', async () => {
	const { apply, json, get, fileOf, home, shop, repos } = await moved();
	const { version } = await get('3f9a01bc');
	const { notes } = await apply([{ change: '3f9a01bc', base: version, set: { key: OTHER } }]);
	assert.deepEqual([notes[0]!.key, existsSync(fileOf('3f9a01bc')), existsSync(join(home, inProject(OTHER, 'notes/3f9a01bc.json')))], [OTHER, false, true]);
	assert.match(git(home, 'show', '--format=', '--name-status', '-M', 'HEAD'), /^R100/);
	const none = (await json(repos[1]!, ['change', '3f9a01bc', '--to', 'machine'])).note;
	assert.deepEqual([none.layer, none.key], ['machine', undefined]);
	const held = (await apply([{ change: '3f9a01bc', base: none.version, set: { layer: 'machine', key: KEY } }])).notes[0]!;
	assert.deepEqual([held.layer, held.key], ['machine', KEY], 'the file says the project that its folder does not');
	assert.equal((await json(shop, ['change', '3f9a01bc', '--to', 'project'])).note.layer, 'project');
	assert.ok(!('key' in JSON.parse(readFileSync(fileOf('3f9a01bc'), 'utf8'))));
	assert.equal((await json(shop, ['change', '3f9a01bc', '--to', 'personal'])).note.layer, 'personal');
});

test('a file in the old form in a home with the number 7 is listed, and its first change writes it as a Note', async () => {
	const { env, json, shop } = noteMachine();
	const home = memoryHome(env);
	homeWith(home, { [inProject(KEY, 'notes/3f9a01bc.json')]: card, [inProject(KEY, 'notes/aa01.json')]: rawCard('aa01'), [inProject(KEY, 'notes/topic-77aa00ff.json')]: oldTopic, [inProject(KEY, 'deferred/wait.md')]: item('open') }, HOME_FORMAT);
	assert.deepEqual((await json(shop, ['list'])).notes.map(({ id }) => id), ['aa01', 'wait']);
	const before = (await json(shop, ['show', '3f9a01bc'])).note;
	const { version, goal, ...after } = (await json(shop, ['change', '3f9a01bc', '--goal', 'New'])).note;
	assert.deepEqual({ ...after, goal: before.goal, version: before.version }, before, 'nothing else changed');
	assert.equal(goal, 'New');
	assert.equal(JSON.parse(readFileSync(join(home, inProject(KEY, 'notes/3f9a01bc.json')), 'utf8')).words[0].written, NINE_LATER);
	await json(shop, ['change', 'wait', '--state', 'dropped', '--result', 'no']);
	assert.deepEqual([existsSync(join(home, inProject(KEY, 'deferred/wait.md'))), existsSync(join(home, inProject(KEY, 'notes/wait.json')))], [false, true]);
});

test('an id in two projects is refused without its layer, and a file that cannot be read is never taken for one that is gone', async () => {
	const { env, json, refusal, run, repos, shop, outside } = noteMachine([KEY, OTHER]);
	const home = memoryHome(env);
	homeWith(home, { [inProject(KEY, 'deferred/same.md')]: item('open'), [inProject(OTHER, 'deferred/same.md')]: item('open'), [inProject(KEY, 'notes/bad1.json')]: '{' }, HOME_FORMAT);
	assert.match(await refusal(outside, ['show', 'same']), /same is in several places \(github\.com\/o\/other, github\.com\/o\/shop\)/);
	assert.equal((await json(shop, ['change', 'same', '--title', 'Here'])).note.key, KEY, 'the one that the session sees');
	assert.equal((await json(repos[1]!, ['show', 'same'])).note.title, 'Later on');
	for (const change of [{ change: 'bad1', base: 'x', set: { title: 'x' } }, { add: { id: 'bad1', key: KEY, title: 'x' } }]) {
		const { code, err } = await run(outside, ['apply', '--operator', '--json'], document([change]));
		assert.equal(code, 1);
		assert.match(err, /bad1 cannot be read/);
	}
});
