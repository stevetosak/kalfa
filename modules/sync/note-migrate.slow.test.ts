// The move to Notes (ADR 0006) on two machines, the second with a kalfa from
// before it: that one is asked for first; and where it had said nothing, its
// upgrade joins both histories, with no card lost.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { homeFormat } from '../../src/core/memory/home-format.ts';
import { tempDir } from '../../test/helpers.ts';
import { board, item, NINE, putFiles, rawCard, runNote } from '../../test/note-fixtures.ts';
import { sendMachine } from './machine-ref.ts';
import { MACHINES } from './machines.ts';
import { mergeDir } from './sync-folder.ts';
import { git, inProject, type Machine, twoMachines } from './sync-fixtures.ts';

const outside = tempDir();
const cardAt = (id: string): string => inProject(`notes/${id}.json`);
const text = (data: object): string => `${JSON.stringify(data, undefined, 2)}\n`;

async function migrate(machine: Machine, ...args: string[]): Promise<string> {
	const { code, out, err } = await runNote(outside, machine.env, ['migrate', ...args]);
	assert.equal(code, 0, err);
	return out;
}

async function listed(machine: Machine) {
	const { out } = await runNote(outside, machine.env, ['list', '--everywhere', '--all', '--json']);
	const { notes, problems } = JSON.parse(out) as { notes: { id: string; state: string; version: string; words: unknown }[]; problems: string[] };
	assert.deepEqual(problems, []);
	return notes.map(({ id, state, version, words }) => ({ id, state, version, words })).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Two machines that are in step, with cards and an item in the old form. */
async function unmoved() {
	const world = await twoMachines();
	const { one, two } = world;
	for (const { env, name } of [one, two]) board(env, name);
	one.write({ 'format.yaml': 'format: 6\n', [cardAt('aa01')]: text(rawCard('aa01')), [cardAt('bb02')]: text(rawCard('bb02', { column: 'ready', approved: NINE, readyOn: 'one' })), [inProject('deferred/wait.md')]: item('open') });
	await one.synced();
	await two.synced();
	assert.deepEqual([homeFormat(one.home), homeFormat(two.home)], [6, 6]);
	return world;
}

/** What a kalfa from before the Notes does: it commits in its home, and takes in nothing with a newer number. */
function oldKalfaWrites({ home }: Machine, files: Record<string, string>): void {
	putFiles(home, files);
	git(home, 'add', '-A');
	git(home, 'commit', '-q', '-m', 'hand edits');
}

test('the move waits for a second machine with an older kalfa, and after its upgrade both have the same Notes', async () => {
	const { one, two, bare, root } = await unmoved();
	assert.equal((await sendMachine(one.env, {})).outcome, 'sent');
	const ref = join(root, 'ref-of-two');
	git(root, 'init', '-q', ref);
	writeFileSync(join(ref, 'format.yaml'), 'format: 6\n');
	git(ref, 'add', '-A');
	git(ref, 'commit', '-q', '-m', 'two');
	git(ref, 'push', '-q', bare, `HEAD:${MACHINES}two`);
	await one.synced();
	const before = one.state();
	assert.match((await runNote(outside, one.env, ['migrate', '--yes'])).err, /the kalfa of two did not say that it reads Notes: upgrade it there/);
	assert.deepEqual(one.state(), before);

	git(bare, 'update-ref', '-d', `${MACHINES}two`);
	assert.equal((await sendMachine(two.env, {})).outcome, 'sent', 'the upgraded one');
	await one.synced();
	await migrate(one, '--yes');
	await one.synced();
	await two.synced();
	assert.deepEqual([homeFormat(one.home), homeFormat(two.home)], [7, 7]);
	const notes = await listed(one);
	assert.deepEqual(notes.map(({ id, state }) => [id, state]), [['aa01', 'inbox'], ['bb02', 'ready'], ['wait', 'deferred']]);
	assert.deepEqual(await listed(two), notes);

	await migrate(one, '--back');
	await one.synced();
	await two.synced();
	assert.deepEqual([homeFormat(two.home), two.state().files], [6, one.state().files], 'the way back goes over too');
});

test('a machine that had said nothing goes on with the old form, and its upgrade joins both histories: a new card by itself, a changed one with a person', async () => {
	const { one, two } = await unmoved();
	await migrate(one, '--yes');
	await one.synced();
	const changed = text(rawCard('aa01', { title: 'Changed on two' }));
	oldKalfaWrites(two, { [cardAt('cc03')]: text(rawCard('cc03')), [inProject('deferred/later.md')]: item('open') });
	await two.synced();
	assert.deepEqual((await listed(two)).map(({ id }) => id), ['aa01', 'bb02', 'cc03', 'later', 'wait']);
	await one.synced();
	assert.match(await migrate(one, '--yes'), /1 card, 0 topics and 1 deferred item/);
	const notes = await listed(one);
	assert.deepEqual(notes.map(({ id, state }) => [id, state]), [['aa01', 'inbox'], ['bb02', 'ready'], ['cc03', 'inbox'], ['later', 'deferred'], ['wait', 'deferred']]);
	await one.synced();
	await two.synced();
	assert.deepEqual(await listed(two), notes);

	const late = await unmoved();
	await migrate(late.one, '--yes');
	await late.one.synced();
	oldKalfaWrites(late.two, { [cardAt('aa01')]: changed });
	const stopped = await late.two.sync();
	assert.deepEqual([stopped.outcome, stopped.stop!.files.map(({ path }) => path)], ['stopped', [cardAt('aa01')]]);
	assert.match((await runNote(outside, late.two.env, ['migrate', '--yes'])).err, /a merge of the sync is not finished/);
	putFiles(mergeDir(late.two.home), { [cardAt('aa01')]: changed });
	git(mergeDir(late.two.home), 'add', cardAt('aa01'));
	await late.two.synced({ finish: true });
	await migrate(late.two, '--yes');
	await late.two.synced();
	await late.one.synced();
	assert.equal(JSON.parse(late.one.read(cardAt('aa01'))).title, 'Changed on two');
	assert.deepEqual(await listed(late.one), await listed(late.two));
});
