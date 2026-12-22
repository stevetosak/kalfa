// What read deferred items reads Notes in a home that has them (ADR 0006):
// `kalfa defer`, the line at a session start, the memory search, the check of a
// merge, the preview of `kalfa sync add` and doctor. In a home from before the
// Notes each does what it did, which planner.test.ts and the tests of the homes
// cover; here is that a card in such a home changes nothing for them. And what
// is the Operator's alone is refused in an agent's shell.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { plannerModule } from '../modules/planner/handlers.ts';
import { refusedToAgent } from '../modules/planner/operators-alone.ts';
import { faultsOf } from '../modules/sync/home-files.ts';
import { main } from '../src/cli/main.ts';
import { NOTES_FORMAT } from '../src/core/memory/home-format.ts';
import { memoryHome, twoHomes } from '../src/core/memory/homes.ts';
import { dispatch } from '../src/core/dispatcher.ts';
import { loadProject } from '../src/core/project.ts';
import { loadSettings } from '../src/core/settings.ts';
import { modules } from '../src/modules/index.ts';
import { fakeAdapter } from './fakes.ts';
import { git, stateOf } from './homes-fixtures.ts';
import { captureIo, tempDir, tempRepo } from './helpers.ts';
import { card, homeWith, inProject, item, noteMachine, oldTopic, putFiles, rawCard } from './note-fixtures.ts';
import { shimIn } from './shim-fixtures.ts';

const KEY = 'github.com/o/shop';
const day = /^\d{4}-\d\d-\d\d$/;

/** The memory Module, whose search is one of the readers, in the machine settings. */
function withMemory<T extends { env: NodeJS.ProcessEnv }>(world: T): T {
	appendFileSync(join(world.env.XDG_CONFIG_HOME!, 'kalfa', 'config.yaml'), 'modules: [memory]\n');
	return world;
}

/** `kalfa …` as the CLI runs it, on the machine of `world`. */
async function kalfa(env: NodeJS.ProcessEnv, cwd: string, args: string[], stdin = '') {
	const io = captureIo(cwd, env, stdin);
	const code = await main(args, io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

/** What a command that has to succeed prints. */
async function ok(env: NodeJS.ProcessEnv, cwd: string, args: string[], stdin = ''): Promise<string> {
	const { code, out, err } = await kalfa(env, cwd, args, stdin);
	assert.equal(code, 0, `${args.join(' ')}: ${err}`);
	return out;
}

function sessionStart(env: NodeJS.ProcessEnv, cwd: string) {
	const context = { project: loadProject(cwd), settings: loadSettings(env), env, capabilities: fakeAdapter.capabilities };
	return plannerModule.handlers['session.start']({ name: 'session.start', harness: 'fake', cwd, source: 'startup' }, context);
}

/** A machine whose home has Notes: one in each state of the project, and one for every project. */
async function withNotes() {
	const world = withMemory(noteMachine([KEY]));
	await world.apply([
		{ add: { id: 'aa01', key: KEY, words: [{ text: 'A walrus in the inbox' }] } },
		{ add: { id: 'aa02', key: KEY, title: 'Walrus later', state: 'deferred', condition: 'the redesign is live', body: 'Why it waits.' } },
		{ add: { id: 'aa03', key: KEY, title: 'Walrus now', state: 'ready' } },
		{ add: { id: 'aa04', key: KEY, title: 'Walrus done', state: 'done', result: 'Task feat-tusk' } },
		{ add: { id: 'aa05', layer: 'personal', title: 'Walrus anywhere', state: 'deferred' } },
		{ topic: 'bb01', set: { key: KEY, name: 'Walrus topic' } },
	]);
	return { ...world, home: memoryHome(world.env) };
}

test('kalfa defer works on the Notes, and its JSON keeps its shape', async () => {
	const { env, shop, home, json } = await withNotes();
	const list = async (...args: string[]) => JSON.parse(await ok(env, shop, ['defer', 'list', ...args, '--json']));
	const { items, problems } = await list();
	assert.deepEqual(problems, []);
	assert.match(items[0].created, day);
	const created = items[0].created;
	const anywhere = { id: 'aa05', layer: 'personal', status: 'open', summary: 'Walrus anywhere', created };
	const later = { id: 'aa02', layer: 'project', key: KEY, status: 'open', summary: 'Walrus later', created, condition: 'the redesign is live' };
	assert.deepEqual(items, [anywhere, later], 'what is in the inbox or ready is no deferred item');
	assert.deepEqual((await list('--all')).items.at(-1), { id: 'aa04', layer: 'project', key: KEY, status: 'taken', summary: 'Walrus done', created, closed: created });
	assert.deepEqual(JSON.parse(await ok(env, shop, ['defer', 'show', 'aa02', '--json'])), { schema: 2, item: { ...later, body: 'Why it waits.' } });
	assert.match((await kalfa(env, shop, ['defer', 'show', 'aa01'])).err, /no deferred item 'aa01'/);

	const added = /^Deferred ([0-9a-f]{8}) in the github\.com\/o\/shop layer: (.*)$/.exec(await ok(env, shop, ['defer', 'add', '--layer', 'project', '--summary', 'Fork the parser', '--when', 'upstream is dead'], 'Why.\n'))!;
	assert.equal(added[2], join(home, inProject(KEY, `notes/${added[1]}.json`)));
	const { note } = await json(shop, ['show', added[1]!]);
	assert.deepEqual([note.state, note.title, note.condition, note.body, note.words, note.yours], ['deferred', 'Fork the parser', 'upstream is dead', 'Why.', [], []]);
	await ok(env, shop, ['defer', 'add', '--layer', 'personal', '--summary', 'By name', '--id', 'by-name']);
	assert.match((await kalfa(env, shop, ['defer', 'add', '--layer', 'personal', '--summary', 'By name', '--id', 'by-name'])).err, /'by-name' already exists/);

	await ok(env, shop, ['defer', 'take', 'aa02', 'Plan', 'docs/dark.md']);
	await ok(env, shop, ['defer', 'drop', 'by-name', 'not needed']);
	const closed = await Promise.all(['aa02', 'by-name'].map(async (id) => (await json(shop, ['show', id])).note));
	assert.deepEqual(closed.map(({ state, closed }) => [state, closed?.result]), [['done', 'Plan docs/dark.md'], ['dropped', 'not needed']]);
	assert.match((await kalfa(env, shop, ['defer', 'take', 'aa02'])).err, /'aa02' is already taken/);
	assert.ok(!existsSync(join(home, inProject(KEY, 'deferred'))), 'nothing is written in the old form');
});

test('the session start counts the Notes by state and layer, and names a file that cannot be read', async () => {
	const { env, shop, home, outside } = await withNotes();
	assert.deepEqual(sessionStart(env, shop), {
		context:
			'Notes, work that is no Task yet: 4 open (personal: 1 deferred; project: 1 inbox, 1 deferred, 1 ready; 1 with a condition). The list: kalfa planner note list. The Operator alone makes one ready, and it is closed (done, dropped) on their word; a condition is only something to report, it never starts the work.',
		notice: 'kalfa: planner: 4 open Notes',
	});
	putFiles(home, { [inProject(KEY, 'notes/cc01.json')]: '{' });
	assert.match(sessionStart(env, shop)?.notice ?? '', /\nkalfa: Notes left out: .*cc01\.json: not valid JSON$/);
	await ok(env, outside, ['planner', 'note', 'add', '--title', 'Of no project']);
	assert.match(sessionStart(env, shop)?.context ?? '', /; this machine: 1 inbox; /);
});

test('the memory search finds Notes, the open ones before the closed, and no topic', async () => {
	const { env, shop } = await withNotes();
	const hits = (await ok(env, shop, ['memory', 'search', 'walrus', '--limit', '20'])).split('\n').filter((line) => line.startsWith('Note ')).map((line) => line.replace(/ {2,}/g, ' '));
	assert.deepEqual(hits.slice(0, -1).sort(), ['Note aa01 (inbox) A walrus in the inbox', 'Note aa02 (deferred) Walrus later', 'Note aa03 (ready) Walrus now', 'Note aa05 (deferred) Walrus anywhere']);
	assert.equal(hits.at(-1), 'Note aa04 (done) Walrus done');
	assert.match(await ok(env, shop, ['memory', 'search', 'tusk']), /^Note +aa04 [^]*\nRead a Note: kalfa planner note show <id>$/m, 'the result is in it');
});

test('in a home from before the Notes a card changes nothing for what reads deferred items', async () => {
	const { env, shop } = withMemory(noteMachine([KEY]));
	const files = { [inProject(KEY, 'deferred/wait.md')]: item('open', 'condition: it is live\n') };
	homeWith(memoryHome(env), files);
	const readers = async () => [
		await ok(env, shop, ['defer', 'list', '--all', '--json']),
		sessionStart(env, shop),
		await ok(env, shop, ['memory', 'search', 'later', 'dark', 'idea']),
		(await ok(env, shop, ['setup', 'doctor'])).split('\n').filter((line) => line.includes('form')),
	];
	const before = await readers();
	assert.match(JSON.stringify(before[1]), /Deferred items: 1 open \(project 1; 1 with a condition\)\. The list: kalfa defer list\./);
	putFiles(memoryHome(env), { [inProject(KEY, 'notes/3f9a01bc.json')]: card, [inProject(KEY, 'notes/aa01.json')]: rawCard('aa01', { later: true }), [inProject(KEY, 'notes/topic-77aa00ff.json')]: oldTopic });
	assert.deepEqual(await readers(), before);
	await ok(env, shop, ['defer', 'add', '--layer', 'project', '--summary', 'One more']);
	assert.ok(existsSync(join(memoryHome(env), inProject(KEY, 'deferred/one-more.md'))));
});

test('doctor names the files in the old form in a home with Notes, which every reader takes as Notes', async () => {
	const { env, shop } = withMemory(noteMachine([KEY]));
	const home = memoryHome(env);
	const doctor = () => ok(env, shop, ['setup', 'doctor']);
	homeWith(home, {}, NOTES_FORMAT);
	assert.doesNotMatch(await doctor(), /before the Notes/);
	const old = [inProject(KEY, 'notes/aa01.json'), inProject(KEY, 'deferred/wait.md')];
	putFiles(home, { [old[0]!]: rawCard('aa01', { later: true }), [old[1]!]: item('open') });
	assert.match(await doctor(), new RegExp(`2 files in the form from before the Notes; [^\n]*:\n${old.map((path) => `\\s+${join(home, path)}`).join('\n')}\n`));
	assert.match(await ok(env, shop, ['defer', 'list']), /- wait .*\n- aa01 .*Idea aa01/);
	await ok(env, shop, ['defer', 'take', 'wait', 'Task feat-x']);
	assert.match(await doctor(), /1 file in the form from before the Notes/);
});

test('the check of a merge reads each file for Notes where the home has them, and none of booster before', () => {
	const path = inProject(KEY, 'notes/aa01.json');
	const why = (text: string | object, format: number) => faultsOf([path], [{ path, content: Buffer.from(typeof text === 'string' ? text : JSON.stringify(text)) }], format).map((fault) => fault.why);
	for (const broken of ['{', { ...rawCard('aa01'), column: 'nowhere' }]) {
		assert.deepEqual(why(broken, NOTES_FORMAT - 1), []);
		assert.equal(why(broken, NOTES_FORMAT).length, 1);
	}
	for (const format of [NOTES_FORMAT - 1, NOTES_FORMAT]) {
		assert.deepEqual(why(rawCard('aa01'), format), []);
		assert.match(why({ schema: 2, id: 'aa01' }, format)[0]!, /^state: /);
	}
});

const SHARED = 'github.com/o/heron';
const LOCAL = 'github.com/o/quokka';

/** A Shared and a Local project, each with a Note. */
async function twoSides() {
	const world = withMemory(noteMachine([SHARED, LOCAL], `[${SHARED}]`));
	await world.apply([{ add: { id: 'aa01', key: SHARED, title: 'Heron walrus', state: 'deferred' } }]);
	await world.apply([{ add: { id: 'bb01', key: LOCAL, title: 'Quokka walrus', state: 'deferred' } }, { topic: 'cc01', set: { key: LOCAL, name: 'Quokka topic' } }, { add: { id: 'bb02', title: 'Quokka of no project' } }]);
	return { ...world, inShared: world.repos[0]!, inLocal: world.repos[1]!, homes: twoHomes(world.env)! };
}

test('a reader in a Shared project says nothing of the Notes of the Local home', async () => {
	const { env, inShared, inLocal, homes } = await twoSides();
	const readers = async (cwd: string) => [await ok(env, cwd, ['defer', 'list', '--all']), await ok(env, cwd, ['memory', 'search', 'walrus', 'quokka']), JSON.stringify(sessionStart(env, cwd)), await ok(env, cwd, ['setup', 'doctor'])];
	putFiles(homes.local, { 'notes/dd01.json': rawCard('dd01') });
	const [list, search, start, doctor] = await readers(inShared);
	assert.match(list! + search!, /Heron walrus/);
	assert.match(start!, /1 open \(project: 1 deferred\)/);
	assert.ok(!/quokka|dd01/i.test([list, search!.replace('for "walrus quokka"', ''), start].join()) && !doctor!.includes('dd01'));
	const [, , ofLocal, doctorOfLocal] = await readers(inLocal);
	assert.match(ofLocal!, /3 open \(project: 1 deferred; this machine: 2 inbox\)/);
	assert.ok(doctorOfLocal!.includes('dd01.json'));
});

test('the preview of kalfa sync add names the Notes and topics that would leave, and changes nothing', async () => {
	const { env, inLocal, homes } = await twoSides();
	const before = [homes.shared, homes.local].map(stateOf);
	const look = await ok(env, inLocal, ['sync', 'add']);
	assert.ok(look.includes(`\nNotes and topics leave this machine too:\n  ${LOCAL}:\n    bb01 (deferred): Quokka walrus\n    topic-cc01: Quokka topic\nRead them before --yes: `), look);
	assert.doesNotMatch(look, /of no project|Better wait/);
	assert.deepEqual([homes.shared, homes.local].map(stateOf), before);
});

test('the preview says to wait where the Shared home takes no Notes yet', async () => {
	const { env, repos, apply } = withMemory(noteMachine([SHARED, LOCAL], `[${SHARED}]`));
	homeWith(twoHomes(env)!.shared, { [inProject(SHARED, 'notes/aa01.json')]: rawCard('aa01') });
	await apply([{ add: { id: 'bb01', key: LOCAL, title: 'Quokka walrus' } }]);
	assert.match(await ok(env, repos[1]!, ['sync', 'add']), /\nBetter wait with --yes: .* takes no Notes yet: its cards and deferred items/);
});

/** Commands that an agent may not run, with what each is refused for. */
const REFUSED: readonly (readonly [string, RegExp])[] = [
	['kalfa planner note apply --json < changes.json', /note apply is for booster/],
	["cat x | kalfa planner 'note'  apply", /note apply is for booster/],
	['node dist/kalfa.mjs planner note \\\n  apply', /note apply is for booster/],
	['kalfa note apply', /note apply is for booster/],
	['kalfa planner note change 3f9a01bc --state ready --operator', /--operator is the Operator's alone/],
	['cd /tmp && kalfa planner note change 3f9a01bc \\\n  --operator --state ready', /--operator is the Operator's alone/],
	['bash -c "kalfa planner note add --operator --words x"', /--operator is the Operator's alone/],
];
const ALLOWED = ['kalfa planner note add --title "One"', 'kalfa planner note change 3f9a01bc --state done --result "Task x"', 'kalfa planner note list --state ready', 'kubectl apply -f note.yaml', 'other-tool --operator', 'git apply notes.patch'];

test("what is the Operator's alone is refused in an agent's shell", async () => {
	const guard = (command: string) => refusedToAgent(command);
	for (const [command, why] of REFUSED) assert.match(guard(command) ?? '', why, command);
	for (const command of ALLOWED) assert.equal(guard(command), undefined, command);
	const result = await dispatch({ name: 'command.before', harness: 'fake', cwd: tempDir(), command: REFUSED[0]![0] }, modules, { project: undefined, settings: loadSettings({ HOME: tempDir() }), env: { HOME: tempDir() }, capabilities: fakeAdapter.capabilities });
	assert.match(result.block.join(), REFUSED[0]![1], 'in no repository and with no Module turned on');
	assert.ok(plannerModule.failClosed.includes('command.before'));
});

test('the shim starts Node for what is refused in every folder, with no settings and an empty table, and not for other commands', () => {
	const dir = tempDir();
	const shim = shimIn(dir);
	const stub = join(dir, 'node-stub');
	writeFileSync(stub, '#!/bin/sh\necho ran\n');
	chmodSync(stub, 0o755);
	const env = { ...process.env, KALFA_NODE: stub, XDG_CONFIG_HOME: join(dir, 'config'), XDG_CACHE_HOME: join(dir, 'cache'), XDG_DATA_HOME: join(dir, 'data') };
	mkdirSync(join(dir, 'cache', 'kalfa'), { recursive: true });
	writeFileSync(join(dir, 'cache', 'kalfa', 'events'), '');
	const starts = (cwd: string, command: string) => execFileSync('bash', [shim, 'claude', 'command.before'], { cwd, env, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' }) !== '';
	for (const cwd of [tempDir(), tempRepo()]) {
		for (const [command] of REFUSED) assert.ok(starts(cwd, command), command);
		for (const command of ['git status', 'kubectl apply -f x.yaml', 'kalfa planner note list']) assert.ok(!starts(cwd, command), command);
	}
	assert.match(readFileSync(shim, 'utf8'), /\ncore_filters=\$'\\n''command\.before\t/);
});

test('a home that holds the Notes of one kalfa keeps one commit for each change of kalfa defer', async () => {
	const { env, shop, home } = await withNotes();
	const count = () => Number(git(home, 'rev-list', '--count', 'HEAD'));
	const before = count();
	await ok(env, shop, ['defer', 'add', '--layer', 'project', '--summary', 'One', '--id', 'one']);
	await ok(env, shop, ['defer', 'drop', 'one', 'no', 'use']);
	assert.equal(count(), before + 2);
	assert.equal(git(home, 'log', '-2', '--format=%s'), `note change one (${KEY})\nnote add one (${KEY})`, 'no text in the message');
});
