// The Notes on a machine with a Shared and a Local home (ADR 0004, ADR 0006): a
// session in a Shared project neither reads nor names one of the Local home, and
// nothing goes from this machine to the others without the Operator, who saw it.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { twoHomes } from '../src/core/memory/homes.ts';
import { git, stateOf } from './homes-fixtures.ts';
import { document, homeWith, inProject, noteMachine, rawCard } from './note-fixtures.ts';

const SHARED = 'github.com/o/heron';
const LOCAL = 'github.com/o/quokka';

/** Both homes take Notes; each has one of its project with a topic, and the Local one a Note of no project. */
async function twoSides() {
	const world = noteMachine([SHARED, LOCAL], `[${SHARED}]`);
	const { shared, local } = twoHomes(world.env)!;
	await world.apply([{ topic: 'a1', set: { key: SHARED, name: 'Heron topic' } }, { add: { id: 'aa01', key: SHARED, words: [{ text: 'A heron' }] } }]);
	await world.apply([{ topic: 'b1', set: { key: LOCAL, name: 'Quokka topic' } }, { add: { id: 'bb01', key: LOCAL, words: [{ text: 'A quokka' }], goal: 'Feed it', topic: 'b1' } }, { add: { id: 'bb02', words: [{ text: 'Of no project' }] } }]);
	const get = async (id: string) => (await world.json(world.outside, ['show', id])).note;
	return { ...world, inShared: world.repos[0]!, inLocal: world.repos[1]!, shared, local, get };
}

test('each Note is in the home of its project, and from outside every repository all of them are seen and written', async () => {
	const { json, outside, shared, local, apply, get } = await twoSides();
	const { notes, places } = await json(outside, ['list', '--everywhere', '--all']);
	assert.deepEqual(notes.map(({ id, layer, shared }) => [id, layer, shared]), [['aa01', 'project', true], ['bb01', 'project', false], ['bb02', 'machine', false]]);
	assert.deepEqual(places.map(({ layer, shared, form }) => [layer, shared, form]), [['personal', true, 2], ['personal', false, 2], ['project', true, 2], ['project', false, 2], ['machine', false, 2]]);
	assert.ok(existsSync(join(shared, inProject(SHARED, 'notes/aa01.json'))) && existsSync(join(local, inProject(LOCAL, 'notes/bb01.json'))) && existsSync(join(local, 'notes/bb02.json')));
	await apply([{ change: 'aa01', base: (await get('aa01')).version, set: { state: 'ready' } }]);
	assert.equal((await get('aa01')).state, 'ready');
});

test('a session in a Shared project gets and names nothing of the Local home', async () => {
	const world = await twoSides();
	const { run, json, inShared, local, get } = world;
	const before = stateOf(local);
	const { version } = await get('bb01');
	const { notes, places } = await json(inShared, ['list', '--everywhere', '--all']);
	assert.deepEqual([notes.map(({ id }) => id), places.every(({ shared }) => shared)], [['aa01'], true]);
	const runs: [string[], string?][] = [
		[['list', '--everywhere', '--all']],
		[['show', 'bb01']],
		[['list', '--folder', world.outside]],
		[['list', '--folder', world.repos[1]!]],
		[['change', 'bb01', '--title', 'x', '--operator']],
		[['add', '--title', 'x', '--layer', 'machine']],
		[['add', '--title', 'x', '--topic', 'b1']],
		[['apply', '--operator', '--json'], document([{ change: 'bb01', base: version, set: { title: 'x' } }])],
		[['apply', '--operator'], document([{ add: { id: 'cc01', key: LOCAL, title: 'x' } }])],
		[['change', 'aa01', '--to', 'machine', '--operator']],
	];
	for (const [args, stdin] of runs) {
		const { code, out, err } = await run(inShared, args, stdin);
		assert.equal(code === 0, args[0] === 'list' && !args.includes('--folder'), args.join(' '));
		assert.ok(!/A quokka|Feed it|Quokka topic|no project/.test(out + err) && !`${out}${err}`.includes(local + '/'), `${args.join(' ')}: ${out}${err}`);
	}
	assert.equal(stateOf(local), before);
});

test('nothing is written to the Shared home from a Local project, and there only with apply from outside every repository', async () => {
	const { refusal, inLocal, outside, shared, get } = await twoSides();
	const before = stateOf(shared);
	const { version } = await get('aa01');
	const change = document([{ change: 'aa01', base: version, set: { goal: 'x' } }]);
	for (const [cwd, args, stdin] of [
		[inLocal, ['change', 'aa01', '--goal', 'x']],
		[inLocal, ['apply', '--operator'], change],
		[outside, ['change', 'aa01', '--goal', 'x']],
	] as [string, string[], string?][]) assert.match(await refusal(cwd, args, stdin), /the Shared home is not written from a Local project or from outside every repository/);
	assert.equal(stateOf(shared), before);
});

test('a Note in the Shared home names no project that is not shared', async () => {
	const { refusal, outside, get } = await twoSides();
	const { version } = await get('aa01');
	for (const change of [
		{ change: 'aa01', base: version, set: { task: { id: 'feat-x', key: LOCAL } } },
		{ add: { id: 'cc01', key: SHARED, title: 'x', task: { id: 'feat-x', key: LOCAL } } },
	]) {
		const said = await refusal(outside, ['apply', '--operator'], document([change]));
		assert.match(said, /it names a project that is not shared, and a Note in the Shared home names none/);
		assert.ok(!said.includes('quokka'));
	}
	assert.match(await refusal(outside, ['apply', '--operator'], document([{ add: { id: 'cc01', key: SHARED, title: 'x', topic: 'b1' } }])), /no topic b1 in the home/);
});

test('a move into the Shared home needs the Operator, the version whose text was shown, and a run of its own', async () => {
	const { refusal, apply, run, outside, shared, local, get } = await twoSides();
	const { version, words, made } = await get('bb01');
	const before = [stateOf(shared), stateOf(local)];
	const move = { change: 'bb01', base: version, set: { key: SHARED, topic: null } };
	assert.match(await refusal(outside, ['apply'], document([{ ...move, set: { key: SHARED } }])), /bb01: a move between the Shared home and this machine is the Operator's alone/);
	assert.match(await refusal(outside, ['apply', '--operator'], document([{ change: 'bb01', base: version, set: { key: SHARED } }])), /no topic b1 in the home/);
	const second = { change: 'bb02', base: (await get('bb02')).version, set: { goal: 'x' } };
	assert.match(await refusal(outside, ['apply', '--operator'], document([move, second])), /no commit spans both/);
	assert.match(await refusal(outside, ['apply', '--operator'], document([second, { add: { id: 'cc01', key: SHARED, title: 'x' } }])), /no commit spans both/);
	assert.match(await refusal(outside, ['change', 'bb01', '--to', SHARED]), /the Shared home is not written/);
	const shown = await run(outside, ['change', 'bb01', '--to', SHARED, '--topic', '', '--operator']);
	assert.equal(shown.code, 1);
	assert.match(shown.out, /A quokka[\s\S]*Feed it/, 'the whole text');
	assert.match(shown.err, new RegExp(`every machine that syncs.*--base ${version}$`));
	assert.deepEqual([stateOf(shared), stateOf(local)], before);

	const { notes } = await apply([move]);
	assert.deepEqual([notes[0]!.shared, notes[0]!.key, notes[0]!.words, notes[0]!.made], [true, SHARED, words, made]);
	assert.ok(!existsSync(join(local, inProject(LOCAL, 'notes/bb01.json'))));
	assert.equal(git(shared, 'log', '-1', '--format=%s'), `note add bb01 (${SHARED})`, 'the Shared home does not say where it was');
	assert.equal(git(local, 'log', '-1', '--format=%s'), 'note bb01 moved to the Shared home');
	assert.ok(!git(shared, 'log', '-p').includes('quokka topic'));
});

test('the command moves a Note with the version that it showed, and back to this machine', async () => {
	const { run, json, outside, get } = await twoSides();
	const { version } = await get('bb02');
	assert.equal((await run(outside, ['change', 'bb02', '--to', SHARED, '--operator', '--base', version])).code, 0);
	const there = await get('bb02');
	assert.deepEqual([there.shared, there.key], [true, SHARED]);
	const { note } = await json(outside, ['change', 'bb02', '--to', 'machine', '--operator', '--base', there.version]);
	assert.deepEqual([note.shared, note.layer], [false, 'machine']);
});

test('a home that was not moved takes nothing, also from the one that was, and a project left behind is named', async () => {
	const world = noteMachine([SHARED, LOCAL], `[${SHARED}]`);
	const { shared, local } = twoHomes(world.env)!;
	homeWith(shared, { [inProject(SHARED, 'notes/aa01.json')]: rawCard('aa01') });
	homeWith(local, { [inProject(SHARED, 'notes/aa02.json')]: rawCard('aa02') }, 7);
	const { notes, places, problems } = await world.json(world.outside, ['list', '--everywhere']);
	assert.deepEqual(notes.map(({ id, shared }) => [id, shared]), [['aa01', true], ['aa02', false]]);
	assert.deepEqual(places.map(({ shared, form }) => [shared, form]), [[true, 1], [false, 2], [true, 1], [false, 2], [false, 2]]);
	assert.deepEqual(problems, [`${SHARED} is on the sync list, but its Notes are still in the Local home; run kalfa sync add in that repository`]);
	const { version } = notes[1]!;
	assert.match(await world.refusal(world.outside, ['apply', '--operator'], document([{ change: 'aa02', base: version, set: { key: SHARED } }])), /memory-shared takes no Notes yet/);
	assert.ok(existsSync(join(local, inProject(SHARED, 'notes/aa02.json'))));
});
