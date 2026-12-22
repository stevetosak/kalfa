// The move of the cards, topics and deferred items to Notes, and the way back
// (ADR 0006): nothing of them is lost, whatever happens on the way.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deferCommand } from '../modules/planner/command.ts';
import { commitHome } from '../src/core/memory/home.ts';
import { formatFile, formatPath, homeFormat } from '../src/core/memory/home-format.ts';
import { KNOWN_MACHINES } from '../src/core/memory/home-raise.ts';
import { memoryHome, twoHomes } from '../src/core/memory/homes.ts';
import { filesBelow } from '../src/core/files-below.ts';
import { MachineNames } from '../src/core/planner/note-machines.ts';
import { captureIo, tempDir } from './helpers.ts';
import { git, stateOf } from './homes-fixtures.ts';
import { board, card, document, homeWith, inProject, item, NINE, NINE_LATER, type NoteMachine, noteMachine, oldTopic, putFiles, rawCard } from './note-fixtures.ts';

const KEY = 'github.com/o/shop';
const at = (file: string) => inProject(KEY, file);

const OLD = {
	[at('notes/3f9a01bc.json')]: card,
	[at('notes/aa01.json')]: rawCard('aa01', { later: true, rank: 2 }),
	[at('notes/bb02.json')]: rawCard('bb02', { column: 'done', closed: { how: 'duplicate', at: NINE } }),
	[at('notes/dd04.json')]: rawCard('dd04', { column: 'ready', approved: NINE_LATER, readyOn: 'laptop' }),
	[at('notes/topic-77aa00ff.json')]: oldTopic,
	[at('deferred/wait.md')]: item('open', 'condition: it is live\n'),
	[at('deferred/taken-one.md')]: item('taken', 'closed: 2026-02-03\n'),
	'personal/deferred/everywhere.md': item('dropped', 'closed: 2026-02-03\n'),
	'notes/cc03.json': rawCard('cc03', { key: KEY, project: 'Shop' }),
};

/** A home with the number 6 as kalfa itself writes it. */
function oldHome(home: string, files: Record<string, string | object>): void {
	homeWith(home, { ...files });
	writeFileSync(formatPath(home), formatFile(home, 6).text);
	git(home, 'commit', '-q', '-a', '--amend', '--no-edit');
}

function unmoved(files: Record<string, string | object> = OLD) {
	const world = noteMachine();
	const home = memoryHome(world.env);
	commitHome(home, {}, `defer take taken-one (${KEY}): the Plan docs/plan-x.md`);
	oldHome(home, files);
	board(world.env);
	return { ...world, home };
}

/** The files of a home without git's own, as they are. */
const filesOf = (home: string): Record<string, string> => Object.fromEntries(filesBelow(home).filter((path) => !path.startsWith('.git/')).map((path) => [path, readFileSync(join(home, path), 'utf8')]));

const all = async ({ json, outside }: NoteMachine) => {
	const { notes, topics, problems } = await json(outside, ['list', '--all', '--everywhere']);
	assert.deepEqual(problems, []);
	const bare = <T extends { version: string }>({ version: _, ...rest }: T) => rest;
	const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
	return { notes: notes.map(bare).sort(byId), topics: topics.map(bare).sort(byId) };
};

async function ok(world: NoteMachine, ...args: string[]): Promise<string> {
	const { code, out, err } = await world.run(world.outside, ['migrate', ...args]);
	assert.equal(code, 0, err);
	return out;
}

/** A run that is refused and changes nothing. */
async function refused(world: NoteMachine & { home: string }, why: RegExp, ...args: string[]): Promise<void> {
	const before = [stateOf(world.home), JSON.stringify(filesOf(world.home))];
	assert.match(await world.refusal(world.outside, ['migrate', ...(args.length ? args : ['--yes'])]), why);
	assert.deepEqual([stateOf(world.home), JSON.stringify(filesOf(world.home))], before);
}

async function defer(world: NoteMachine, ...args: string[]): Promise<void> {
	assert.equal(await deferCommand().run(args, captureIo(world.shop, world.env)), 0);
}

test('the dry run shows counts and changes nothing; --yes gives the same Notes, in one commit; --back gives each file back byte for byte', async () => {
	const world = unmoved();
	const { home } = world;
	const [before, files, was] = [stateOf(home), filesOf(home), await all(world)];
	const shown = await ok(world);
	assert.match(shown, /5 cards, 1 topic and 3 deferred items\n {2}Notes after it: 1 inbox, 2 deferred, 1 ready, 2 done, 2 dropped/);
	assert.match(shown, /keeps something on this machine for 3 cards, 2 of them/);
	assert.match(shown, /No commit says what became of everywhere/);
	assert.match(shown, /Nothing is changed\.\nTo move them.* --yes$/);
	assert.ok(!/Dark mode|Idea|Later on/.test(shown), 'no text of the Operator');
	assert.match(await ok(world, '--titles'), /3f9a01bc \(done\): Dark mode/);
	assert.deepEqual([stateOf(home), filesOf(home)], [before, files]);
	assert.ok(!existsSync(join(world.env.HOME!, '.local/share/kalfa/note-backups')));

	await ok(world, '--yes');
	const taken = was.notes.find(({ id }) => id === 'taken-one')!;
	taken.closed = { at: '2026-02-03', result: 'the Plan docs/plan-x.md' };
	assert.deepEqual(await all(world), was);
	assert.equal(homeFormat(home), 7);
	assert.equal(git(home, 'rev-parse', 'HEAD^'), before.split('\n')[0], 'one commit');
	assert.equal(git(home, 'status', '--porcelain'), '');
	assert.ok(!existsSync(join(home, at('deferred'))) && existsSync(join(home, at('notes/wait.json'))));
	const [backup] = readdirSync(join(dirname(home), 'note-backups'));
	assert.ok(filesBelow(join(dirname(home), 'note-backups', backup!)).some((path) => path.endsWith('booster/cards-starts.json')));
	assert.match(await ok(world), /nothing to move/);

	await ok(world, '--back');
	assert.deepEqual(filesOf(home), files);
	assert.equal(git(home, 'status', '--porcelain'), '');
	assert.match(await ok(world, '--back'), /nothing to take back/);
});

test('a kind of work goes back beside the old form, and the next move has it and its number again', async () => {
	const world = unmoved();
	const { home, apply, json, outside } = world;
	await ok(world, '--yes');
	assert.equal(homeFormat(home), 7);
	const version = async (id: string) => (await json(outside, ['show', id])).note.version;
	await apply([
		{ change: '3f9a01bc', base: await version('3f9a01bc'), set: { kind: 'screen' } },
		{ change: 'wait', base: await version('wait'), set: { kind: 'research' } },
	]);
	assert.equal(homeFormat(home), 8);
	const kinds = async () => Object.fromEntries((await all(world)).notes.flatMap(({ id, kind, yours }) => (kind ? [[id, [kind, yours.includes('kind')]]] : [])));
	const before = await kinds();
	assert.deepEqual(before, { '3f9a01bc': ['screen', true], wait: ['research', true] });
	await ok(world, '--back');
	assert.equal(homeFormat(home), 6);
	assert.doesNotMatch(JSON.stringify(JSON.parse(filesOf(home)[at('notes/3f9a01bc.json')]!).yours ?? []), /kind/, 'booster knows no such part');
	assert.deepEqual(await kinds(), before);
	await ok(world, '--yes');
	assert.deepEqual([homeFormat(home), await kinds()], [8, before]);
});

test('changed and new Notes go back in the old form, go on there, and the next move has all of them again', async () => {
	const world = unmoved();
	const { home, apply, json, outside } = world;
	await ok(world, '--yes');
	const version = async (id: string) => (await json(outside, ['show', id])).note.version;
	await apply([
		{ change: '3f9a01bc', base: await version('3f9a01bc'), set: { body: 'An agent wrote this -->', booster: { schema: 1, rank: 3, later: 'a field of its own' } } },
		{ change: 'aa01', base: await version('aa01'), set: { condition: 'when it rains' } },
		{ change: 'wait', base: await version('wait'), set: { state: 'ready', goal: 'Do it', booster: { schema: 2, rank: 'first' } } },
		{ change: 'bb02', base: await version('bb02'), set: { result: 'In aa01' } },
		{ change: 'cc03', base: await version('cc03'), set: { state: 'dropped', result: 'No' } },
		{ remove: 'everywhere', base: await version('everywhere') },
		{ add: { id: 'ee05', key: KEY, words: [{ text: 'New words', written: NINE }], state: 'ready' } },
		{ add: { id: 'ff06', key: KEY, title: ' A title ', body: ' \n x\n', state: 'inbox', topic: '77aa00ff' } },
		{ add: { id: 'no-project', title: 'Of none', state: 'deferred', condition: 'some day' } },
		{ add: { id: 'slug-with-words', key: KEY, words: [{ text: 'Said' }] } },
		{ topic: '99', set: { key: KEY, name: 'New topic', booster: { schema: 3, deep: [1] } } },
	]);
	const now = await all(world);
	await ok(world, '--back');
	assert.equal(homeFormat(home), 6);
	const files = filesOf(home);
	assert.deepEqual(Object.keys(files).filter((path) => /deferred/.test(path)).map((path) => path.split('/').at(-1)), ['ff06.md', 'slug-with-words.md', 'taken-one.md', 'wait.md']);
	assert.equal(files[at('notes/dd04.json')], `${JSON.stringify(OLD[at('notes/dd04.json')], undefined, 2)}\n`, 'nobody changed it');
	for (const [path, text] of Object.entries(files)) if (path.includes('notes/')) assert.equal(JSON.parse(text).schema, 1, path);
	const { closed } = now.notes.find(({ id }) => id === 'taken-one')!;
	const old = await all(world);
	old.notes.find(({ id }) => id === 'taken-one')!.closed = closed; // its file is as it was, and the commit has the result
	assert.deepEqual(old, now, 'kalfa reads the same from the old form');
	await ok(world, '--yes');
	assert.deepEqual(await all(world), now);

	// The old programs go on with the old files: what they say since has the last word.
	await ok(world, '--back');
	await defer(world, 'take', 'wait', 'the Task feat-x');
	const path = join(home, at('notes/aa01.json'));
	writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), later: undefined, title: 'From the board' }));
	await ok(world, '--yes');
	const { notes } = await all(world);
	const get = (id: string) => notes.find((note) => note.id === id)!;
	assert.deepEqual([get('wait').state, get('wait').closed!.result, get('wait').goal], ['done', 'the Task feat-x', 'Do it']);
	assert.deepEqual([get('aa01').state, get('aa01').title, get('aa01').condition], ['inbox', 'From the board', undefined]);
});

/** The writes and removals that lead from one state of the files to the other, in the order of a commit of the home. */
function stepsBetween(from: Record<string, string>, to: Record<string, string>): ((home: string) => void)[] {
	const changed = Object.keys(to).filter((path) => from[path] !== to[path]).sort((a, b) => Number(a === 'format.yaml') - Number(b === 'format.yaml'));
	const gone = Object.keys(from).filter((path) => !(path in to));
	return [...changed.map((path) => (home: string) => putFiles(home, { [path]: to[path]! })), ...gone.map((path) => (home: string) => rmSync(join(home, path)))];
}

for (const way of ['--yes', '--back'] as const) {
	test(`a run of ${way} that was killed at any step is finished by the next one, and taken back by the other way`, async () => {
		const world = unmoved();
		const { home } = world;
		const data = dirname(home);
		const copies = tempDir();
		const keep = (name: string) => cpSync(data, join(copies, name), { recursive: true });
		const load = (name: string) => (rmSync(data, { recursive: true }), cpSync(join(copies, name), data, { recursive: true }));
		const manifest = () => join(data, 'note-backups', readdirSync(join(data, 'note-backups'))[0]!, 'move.json');
		const old = filesOf(home);
		keep('old');
		await ok(world, '--yes');
		const [moved, notes] = [filesOf(home), await all(world)];
		const moving = readFileSync(manifest(), 'utf8');
		const backups = join(copies, 'backups');
		cpSync(join(data, 'note-backups'), backups, { recursive: true });
		keep('moved');
		const isMove = way === '--yes';
		const steps = isMove ? stepsBetween(old, moved) : stepsBetween(moved, old);
		for (let done = 0; done <= steps.length; done++) {
			for (const next of ['--yes', '--back']) {
				load(isMove ? 'old' : 'moved');
				if (isMove) cpSync(backups, join(data, 'note-backups'), { recursive: true });
				const said = JSON.parse(moving);
				writeFileSync(manifest(), JSON.stringify({ ...said, state: isMove ? 'moving' : 'returning' }));
				for (const step of steps.slice(0, done)) step(home);
				await ok(world, next);
				const what = `${next} after ${done} of ${steps.length} steps`;
				assert.deepEqual(filesOf(home), next === '--yes' ? moved : old, what);
				if (next === '--yes') assert.deepEqual(await all(world), notes, what);
				assert.equal(git(home, 'status', '--porcelain'), '', what);
			}
		}
	});
}

test('an item that kalfa defer changed after a way back that was killed has the last word', async () => {
	const world = unmoved();
	const { home } = world;
	await ok(world, '--yes');
	const notes = filesOf(home);
	const dir = join(dirname(home), 'note-backups', readdirSync(join(dirname(home), 'note-backups'))[0]!, 'move.json');
	const versions = Object.fromEntries((JSON.parse(readFileSync(dir, 'utf8')).files as { note: string; version: string }[]).map(({ note, version }) => [note, version]));
	for (const next of ['--yes', '--back']) {
		writeFileSync(dir, JSON.stringify({ ...JSON.parse(readFileSync(dir, 'utf8')), state: 'returning', returning: versions }));
		putFiles(home, { ...notes, [at('deferred/wait.md')]: item('dropped', 'closed: 2026-03-03\n') });
		await ok(world, next);
		const wait = (await all(world)).notes.find(({ id }) => id === 'wait')!;
		assert.deepEqual([wait.state, wait.closed?.at], ['dropped', '2026-03-03'], next);
		if (next === '--yes') writeFileSync(formatPath(home), 'format: 7\n');
	}
});

test('it changes nothing and says why when a file cannot be read, an id is there twice, or something would be lost', async () => {
	await refused(unmoved({ ...OLD, [at('notes/bad1.json')]: '{"secret' }), /bad1\.json: not valid JSON$/);
	await refused(unmoved({ ...OLD, [at('deferred/bad.md')]: 'no header' }), /bad\.md: not a deferred item/);
	await refused(unmoved({ ...OLD, [at('notes/more/ab.json')]: rawCard('ab') }), /more\/ab\.json: it is no card/);
	await refused(unmoved({ ...OLD, 'personal/deferred/wait.md': item('open') }), /the id wait is there twice: .*personal\/deferred\/wait\.md.*shop\/deferred\/wait\.md/);
	await refused(unmoved({ ...OLD, [at('deferred/aa01.md')]: item('open') }), /the id aa01 is there twice/);
	await refused(unmoved({ ...OLD, [at('notes/ab.json')]: rawCard('ab', { notes: [{ text: 'x', written: NINE, mood: 'good' }] }) }), /ab\.json: converted and back it is not the same \(notes\)$/);
	const world = unmoved();
	writeFileSync(join(world.home, '.git', 'MERGE_HEAD'), git(world.home, 'rev-parse', 'HEAD'));
	await refused(world, /unfinished merge/);
	assert.match(await world.refusal(world.outside, ['migrate', '--back', '--yes']), /--back takes no other option/);
});

test('a merge of the sync that waits keeps it from running; a machine whose kalfa does not know the number does not, and is named', async () => {
	const world = unmoved();
	const { home } = world;
	const merge = join(`${home}.sync`, 'merge', '.git');
	putFiles('/', { [merge]: 'gitdir: x\n' });
	await refused(world, /a merge of the sync is not finished; finish it with kalfa sync now, or put it off with kalfa sync drop/);
	rmSync(merge);
	const other = tempDir();
	git(other, 'init', '-q');
	const says = (name: string, text: string) => {
		writeFileSync(join(other, 'format.yaml'), text);
		git(other, 'add', 'format.yaml');
		git(other, 'commit', '-q', '--allow-empty', '-m', name);
		git(home, 'fetch', '-q', other, `+HEAD:${KNOWN_MACHINES}${name}`);
	};
	says('desk', 'format: 6\n');
	says('laptop', 'format: 6\n');
	const shown = await ok(world);
	assert.match(shown, /The kalfa of desk does not read Notes yet\. That holds nothing up/);
	assert.ok(!shown.includes('cannot run') && !shown.includes('kalfa of laptop'), shown);
	await ok(world, '--yes');
	assert.equal(homeFormat(home), 7);
});

test('a ready card keeps its machine when booster and kalfa name it differently, there and back', async () => {
	const ready = (id: string, readyOn: string) => rawCard(id, { machine: readyOn, column: 'ready', approved: NINE, readyOn });
	const world = unmoved({ [at('notes/aa01.json')]: ready('aa01', 'host-a1'), [at('notes/bb02.json')]: rawCard('bb02', { machine: 'old-host' }) });
	const { home, json, outside, apply } = world;
	board(world.env, 'host-a1');
	const files = filesOf(home);
	const shown = await ok(world);
	assert.match(shown, /The machine host-a1 of the cards is laptop for kalfa/);
	assert.match(shown, /The machine old-host of 1 card is not known to kalfa/);
	await ok(world, '--yes');
	const get = async (id: string) => (await json(outside, ['show', id])).note;
	const { ready: yes, made, version } = await get('aa01');
	assert.deepEqual([yes, made], [{ at: NINE, machine: 'laptop' }, { at: NINE, machine: 'laptop' }]);
	assert.equal((await get('bb02')).made.machine, 'old-host');
	await ok(world, '--back');
	assert.deepEqual(filesOf(home), files);

	await ok(world, '--yes');
	await apply([{ change: 'aa01', base: version, set: { goal: 'Changed' } }, { add: { id: 'cc03', key: KEY, words: [{ text: 'New' }], state: 'ready' } }]);
	await ok(world, '--back');
	for (const id of ['aa01', 'cc03']) {
		const { readyOn, machine } = JSON.parse(readFileSync(join(home, at(`notes/${id}.json`)), 'utf8'));
		assert.deepEqual([readyOn, machine], ['host-a1', 'host-a1'], id);
	}
	await ok(world, '--yes');
	assert.equal((await get('cc03')).ready!.machine, 'laptop');
});

test('a ready card of a machine that kalfa does not know waits for the Operator to name it, and gets the old name back', async () => {
	const world = unmoved({ [at('notes/aa01.json')]: rawCard('aa01', { column: 'ready', approved: NINE, readyOn: 'old-host' }) });
	const { home, json, outside } = world;
	await refused(world, /the machine old-host of the ready card aa01 is not known to kalfa, so nothing would start it: say which one it is with --machine old-host=/);
	await refused(world, /kalfa knows no machine lptop: it knows laptop/, '--yes', '--machine', 'old-host=lptop');
	await ok(world, '--yes', '--machine', 'old-host=laptop');
	const { note } = await json(outside, ['show', 'aa01']);
	assert.equal(note.ready!.machine, 'laptop');
	await world.apply([{ change: 'aa01', base: note.version, set: { goal: 'Changed' } }]);
	await ok(world, '--back');
	assert.equal(JSON.parse(readFileSync(join(home, at('notes/aa01.json')), 'utf8')).readyOn, 'old-host');
});

test('the names of a machine: that of booster here, that of another one by its ref, and no guess beyond', () => {
	const { env, home } = unmoved();
	const commit = git(home, 'rev-parse', 'HEAD');
	for (const name of ['laptop', 'desk']) git(home, 'update-ref', `${KNOWN_MACHINES}${name}`, commit);
	board(env, 'host-a1');
	const names = new MachineNames(env, [home]);
	assert.deepEqual(['host-a1', 'desk', 'laptop', 'gone'].map((name) => names.ofBoard(name)), ['laptop', 'desk', undefined, undefined], 'a host that is named as kalfa names this machine is another one');
	assert.deepEqual([names.toBoard('laptop'), names.toBoard('desk'), names.toBoard('laptop', 'host-a1')], ['host-a1', 'desk', 'host-a1']);
	rmSync(join(env.HOME!, '.local', 'state'), { recursive: true });
	assert.equal(new MachineNames(env, [home], new Map(), 'Host-B2.lan').ofBoard('host-b2'), 'laptop', 'without a file of booster: as it would name the host');
});

test('with two homes both are moved, from outside every repository alone, and what a taken item became is found in the Local one', async () => {
	const [SHARED, LOCAL] = ['github.com/o/heron', 'github.com/o/quokka'];
	const world = noteMachine([SHARED, LOCAL], `[${SHARED}]`);
	const { shared, local } = twoHomes(world.env)!;
	board(world.env);
	commitHome(local, {}, `defer take taken-one (${SHARED}): the Task feat-y`);
	oldHome(shared, { [inProject(SHARED, 'notes/aa01.json')]: rawCard('aa01'), [inProject(SHARED, 'deferred/taken-one.md')]: item('taken', 'closed: 2026-02-03\n') });
	oldHome(local, { [inProject(LOCAL, 'deferred/quokka-item.md')]: item('open'), 'notes/bb02.json': rawCard('bb02') });
	const before = [filesOf(shared), filesOf(local)];
	for (const repo of world.repos) for (const way of ['--yes', '--back']) assert.match(await world.refusal(repo, ['migrate', way]), /run this outside every repository/);
	const inShared = await world.run(world.repos[0]!, ['migrate', '--titles']);
	assert.ok(inShared.code === 0 && !inShared.out.includes('quokka') && !inShared.out.includes(`${local}:`), inShared.out);
	await ok(world, '--yes');
	assert.deepEqual([homeFormat(shared), homeFormat(local)], [7, 7]);
	assert.equal((await world.json(world.outside, ['show', 'taken-one'])).note.closed!.result, 'the Task feat-y');
	assert.deepEqual((await world.json(world.outside, ['list', '--everywhere', '--all'])).problems, []);
	await ok(world, '--back');
	assert.deepEqual([filesOf(shared), filesOf(local)], before);

	putFiles(local, { 'personal/deferred/aa01.md': item('open') });
	assert.match(await world.refusal(world.outside, ['migrate', '--yes']), /the id aa01 is there twice/);
	assert.deepEqual([homeFormat(shared), homeFormat(local)], [6, 6], 'neither home, when one cannot');
});

test('a card that an older booster adds to a moved home is moved by the next run, and both moves go back', async () => {
	const world = unmoved();
	const { home } = world;
	const files = filesOf(home);
	await ok(world, '--yes');
	const late = { [at('notes/ee05.json')]: rawCard('ee05') };
	putFiles(home, late);
	assert.match(await ok(world, '--yes'), /1 card, 0 topics and 0 deferred items/);
	assert.equal(JSON.parse(readFileSync(join(home, at('notes/ee05.json')), 'utf8')).schema, 2);
	await ok(world, '--back');
	putFiles(world.outside, late);
	assert.deepEqual(filesOf(home), { ...files, [at('notes/ee05.json')]: readFileSync(join(world.outside, at('notes/ee05.json')), 'utf8') });
});

test('a Note that came into a home before its move, with a project that was shared, stays as it is there and back again as a card', async () => {
	const world = unmoved();
	const { home } = world;
	const early = `${JSON.stringify({ schema: 2, id: 'ab12', state: 'inbox', words: [{ text: 'Early', written: NINE }], made: { at: NINE, machine: 'laptop' } }, undefined, 2)}\n`;
	putFiles(home, { [at('notes/ab12.json')]: early });
	const now = await all(world);
	await ok(world, '--yes');
	assert.equal(filesOf(home)[at('notes/ab12.json')], early);
	assert.equal((await all(world)).notes.length, now.notes.length);
	await ok(world, '--back');
	assert.equal(JSON.parse(filesOf(home)[at('notes/ab12.json')]!).column, 'inbox');
	assert.deepEqual(await all(world), now);
});

test('a card that changes while the move runs stops it; the message says which home is moved and names --yes again first, which finishes it', async () => {
	const [SHARED, LOCAL] = ['github.com/o/heron', 'github.com/o/quokka'];
	const changes = { Shared: [SHARED, 'aa01'], Local: [LOCAL, 'bb02'] } as const;
	for (const [where, [key, id]] of Object.entries(changes)) {
		const world = noteMachine([SHARED, LOCAL], `[${SHARED}]`);
		const { shared, local } = twoHomes(world.env)!;
		board(world.env);
		oldHome(shared, { [inProject(SHARED, 'notes/aa01.json')]: rawCard('aa01') });
		oldHome(local, { [inProject(LOCAL, 'notes/bb02.json')]: rawCard('bb02') });
		const changed = join(tempDir(), 'changed.json');
		writeFileSync(changed, JSON.stringify(rawCard(id, { column: 'done', closed: { how: 'duplicate', at: NINE } })));
		// git runs this filter when the commit of the Shared home takes in format.yaml: the last moment before the move reads that home again and goes on to the Local one.
		const once = join(tempDir(), 'once.sh');
		writeFileSync(once, `text=$(cat)\ncase $text in *'format: 7'*) [ -e '${changed}' ] && mv '${changed}' '${join(where === 'Shared' ? shared : local, inProject(key, `notes/${id}.json`))}';; esac\nprintf '%s\\n' "$text"\n`);
		git(shared, 'config', 'filter.once.clean', `sh '${once}'`);
		mkdirSync(join(shared, '.git', 'info'), { recursive: true });
		writeFileSync(join(shared, '.git', 'info', 'attributes'), 'format.yaml filter=once\n');
		const why = await world.refusal(world.outside, ['migrate', '--yes']);
		assert.deepEqual([homeFormat(shared), homeFormat(local)], [7, 6], where);
		assert.ok(why.includes(`Moved: ${shared}. Not moved yet: ${local}. Close the board and run kalfa planner note migrate --yes again: it goes on from here. The second way, only`), why);
		await ok(world, '--yes');
		assert.deepEqual([homeFormat(shared), homeFormat(local)], [7, 7], where);
		assert.equal((await world.json(world.outside, ['show', id])).note.state, 'dropped', 'the change is in it');
	}
});
