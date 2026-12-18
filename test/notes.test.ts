// booster's notes in the Memory homes: the place that `kalfa notes` names in
// each case, what a commit and a move do with them, and that nothing in kalfa
// stumbles over them or reads what they say. That a writer of notes stops no
// write of kalfa is home-lock.test.ts.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { allLayers, commitHome, homeProblems, projectLayerOfKey } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { programsOnPath } from '../src/core/path-lookup.ts';
import { settingsPath } from '../src/core/settings.ts';
import { as, boosterNote, COMMON, filled, git, LOCAL, type Machine, machine, SHARED, stateOf, threadOf } from './homes-fixtures.ts';
import { tempDir } from './helpers.ts';
import { writeNote } from './home-writer.ts';

type World = Awaited<ReturnType<typeof filled>>;
interface Answer {
	places: { folder?: string; key?: string; dir: string; shared: boolean }[];
	problems: string[];
}

const ask = async ({ ok }: Machine, cwd: string, ...args: string[]): Promise<Answer> => {
	const { schema, ...answer } = JSON.parse((await ok(cwd, ['notes', ...args, '--json'])).out);
	assert.equal(schema, 2);
	return answer;
};
const placeOf = async (world: Machine, folder: string) => {
	const { places, problems } = await ask(world, world.outside, folder);
	assert.deepEqual(problems, []);
	assert.equal(places.length, 1);
	assert.equal(places[0]!.folder, folder);
	return places[0]!;
};
const notesOf = (home: string, key: string) => join(projectLayerOfKey(home, key).dir, 'notes');
const SHARED_KEY = `github.com/o/${SHARED}`;
const LOCAL_KEY = `github.com/o/${LOCAL}`;

/** A repository at `dir`, with this origin if any. */
function repository(dir: string, origin?: string): string {
	mkdirSync(dir, { recursive: true });
	git(dir, 'init', '-q');
	if (origin) git(dir, 'remote', 'add', 'origin', origin);
	return dir;
}

test('kalfa notes names the folder notes/ in the layer of the project, in the home of that project', async () => {
	const world = await filled();
	const { shared, local, sharedHome, localHome } = world;
	assert.deepEqual(await placeOf(world, shared), { folder: shared, key: SHARED_KEY, dir: notesOf(sharedHome, SHARED_KEY), shared: true });
	assert.deepEqual(await placeOf(world, local), { folder: local, key: LOCAL_KEY, dir: notesOf(localHome, LOCAL_KEY), shared: false });
	const { places } = await ask(world, world.outside, shared, local);
	assert.deepEqual(places.map((p) => p.key), [SHARED_KEY, LOCAL_KEY], 'several folders in one run, in their order');
	const text = (await world.ok(shared, ['notes'])).out;
	assert.equal(text, `${notesOf(sharedHome, SHARED_KEY)}\n  ${SHARED_KEY}; in the Shared home, which every machine that syncs has`, 'with no folder: the one it runs in');
	assert.equal((await world.ok(local, ['notes'])).out, `${notesOf(localHome, LOCAL_KEY)}\n  ${LOCAL_KEY}; they stay on this machine`);
});

test('a repository without a kalfa.yaml, or with one that is broken, has its place; a folder in it, a worktree and a link to it have the same', async () => {
	const world = await filled();
	const { root, shared, sharedHome } = world;
	const place = { key: SHARED_KEY, dir: notesOf(sharedHome, SHARED_KEY), shared: true };
	const worktree = join(root, 'worktree');
	git(shared, 'worktree', 'add', '-q', worktree, '-b', 'side');
	const link = join(root, 'link');
	mkdirSync(join(shared, 'deep', 'er'), { recursive: true });
	symlinkSync(join(shared, 'deep'), link);
	for (const folder of [join(shared, 'deep', 'er'), worktree, link]) assert.deepEqual(await placeOf(world, folder), { folder, ...place });
	writeFileSync(join(shared, 'kalfa.yaml'), 'no: [project file');
	assert.deepEqual(await placeOf(world, shared), { folder: shared, ...place });
	rmSync(join(shared, 'kalfa.yaml'));
	assert.deepEqual(await placeOf(world, shared), { folder: shared, ...place });
	assert.equal((await ask(world, shared)).places[0]!.dir, place.dir, 'and where the command runs there');
});

test('a repository without an origin has the place of its folder name, which is Local', async () => {
	const world = await filled();
	const folder = repository(join(world.root, 'No Origin'));
	assert.deepEqual(await placeOf(world, folder), { folder, key: 'local/no-origin', dir: notesOf(world.localHome, 'local/no-origin'), shared: false });
});

test('a folder in no repository and one that is gone have a place at the root of the Local home, also below a Shared project, where nothing says that they belong to it', async () => {
	const world = await filled();
	const { root, outside, shared, localHome } = world;
	const none = { dir: join(localHome, 'notes'), shared: false };
	const file = join(outside, 'a-file');
	writeFileSync(file, '');
	for (const folder of [outside, file, join(root, 'gone'), join(shared, 'gone')]) assert.deepEqual(await placeOf(world, folder), { folder, ...none });
	assert.deepEqual((await ask(world, outside)).places, [{ folder: outside, ...none }], 'a note with no Project: ask from outside every repository');
	assert.match((await world.ok(outside, ['notes'])).out, /\/memory\/notes\n {2}of no repository; they stay on this machine$/);
	assert.ok(!allLayers(localHome).some((layer) => none.dir.startsWith(layer.dir)), 'in no layer, so it goes nowhere with one');
});

test('without a sync list every place is in the one home, and nothing is shared; settings that cannot be read after a list was there give no place', async () => {
	const one = machine('');
	const home = memoryHome(one.env);
	assert.deepEqual(await placeOf(one, one.shared), { folder: one.shared, key: SHARED_KEY, dir: notesOf(home, SHARED_KEY), shared: false });
	assert.deepEqual(await placeOf(one, one.outside), { folder: one.outside, dir: join(home, 'notes'), shared: false });
	assert.ok(!existsSync(home), 'it only names the place');

	const world = await filled();
	writeFileSync(settingsPath(world.env), 'sync-list: nonsense\n');
	const { code, out } = await world.kalfa(world.outside, ['notes', world.shared, '--json']);
	assert.deepEqual([code, out], [1, '']);
});

test('--all names every place that holds notes, of a project that is nowhere on this machine too, and only those of the Shared home in a Shared project', async () => {
	const world = await filled();
	const { ok, outside, shared, sharedHome, localHome } = world;
	// Came with the sync; booster has no Project for it here. Another place has only a file that is not finished.
	commitHome(sharedHome, { write: [{ path: join(notesOf(sharedHome, `${SHARED_KEY}-elsewhere`), 'n.json'), text: '{}\n' }] }, 'from another machine');
	mkdirSync(notesOf(localHome, 'github.com/x/unfinished'), { recursive: true });
	writeFileSync(join(notesOf(localHome, 'github.com/x/unfinished'), '.n.json-1'), '{');
	const ofShared = [SHARED_KEY, `${SHARED_KEY}-elsewhere`].map((key) => ({ key, dir: notesOf(sharedHome, key), shared: true }));
	assert.deepEqual(await ask(world, outside, '--all'), { places: [...ofShared, { key: LOCAL_KEY, dir: notesOf(localHome, LOCAL_KEY), shared: false }, { dir: join(localHome, 'notes'), shared: false }], problems: [] });
	assert.deepEqual(await ask(world, shared, '--all'), { places: ofShared, problems: [] });
	const one = machine('');
	assert.deepEqual(await ask(one, one.outside, '--all'), { places: [], problems: [] });
	assert.equal((await one.ok(one.outside, ['notes', '--all'])).out, 'no notes here');
	assert.equal((await world.kalfa(outside, ['notes', '--all', shared])).code, 2);
	assert.match((await ok(outside, ['notes', '--all'])).out, new RegExp(`${SHARED_KEY}-elsewhere; in the Shared home`));
});

test('a session in a Shared project gets no place of the Local home, whichever folder it names', async () => {
	const world = await filled();
	const { kalfa, shared, shared2, local, outside, localHome } = world;
	assert.equal((await ask(world, shared, shared2)).places[0]!.key, `${SHARED_KEY}-two`);
	for (const folder of [local, outside, join(outside, 'gone')]) {
		const { code, all } = await kalfa(shared, ['notes', folder, '--json']);
		assert.equal(code, 1);
		assert.match(all, /is in no Shared project, and a session in one reads nothing of the Local home \(ADR 0004\): run this in that folder, or outside every repository/);
		assert.ok(!all.includes(localHome));
	}
});

test('a repository whose name is that of a folder in a layer hides no other project, and notes alone make a layer', () => {
	const home = join(tempDir(), 'memory');
	const keys = ['github.com/o/app', 'github.com/o/notes', 'github.com/o/skills', 'local/tasks'];
	for (const key of keys) commitHome(home, { write: [{ path: join(notesOf(home, key), 'n.json'), text: '{}\n' }] }, key);
	assert.deepEqual(allLayers(home).map((layer) => layer.label), ['personal', ...keys]);
});

test('the next write of kalfa commits what booster wrote, changed and removed, as a change of its own; an unfinished file is in no commit', async () => {
	const world = await filled();
	const { ok, local, localHome } = world;
	const kept = await boosterNote(world, local, 'kept');
	const removed = await boosterNote(world, local, 'removed');
	const unfinished = join(dirname(kept), '.kept.json-123');
	writeFileSync(unfinished, '<<<<<<< half of it');
	assert.deepEqual(homeProblems(localHome), [], 'nothing looks into it');
	const write = (id: string) => ok(local, ['memory', 'add', '--type', 'fact', '--layer', 'project', '--id', id, '--summary', id]);
	const last = () => git(localHome, 'log', '-2', '--format=%s', '--name-status').split('\n').filter(Boolean);
	const path = (id: string) => `projects/${LOCAL_KEY}/notes/${id}.json`;
	await write('one');
	assert.deepEqual(last(), [`add fact one (${LOCAL_KEY})`, `A\tprojects/${LOCAL_KEY}/one.md`, 'hand edits', `A\t${path('kept')}`, `A\t${path('removed')}`]);
	await boosterNote(world, local, 'kept', 'changed');
	rmSync(removed);
	await write('two');
	assert.deepEqual(last().slice(2), ['hand edits', `M\t${path('kept')}`, `D\t${path('removed')}`]);
	assert.equal(git(localHome, 'status', '--porcelain', '--untracked-files=all'), `?? projects/${LOCAL_KEY}/notes/.kept.json-123`);
	await write('three');
	assert.equal(git(localHome, 'log', '-2', '--format=%s').split('\n')[1], `add fact two (${LOCAL_KEY})`, 'no commit for it');
	assert.ok(existsSync(unfinished));
});

/** Runs `work` with a git that does `then` in the shell each time it has read the notes, as a booster that writes at that moment. */
function whileGitReadsNotes(then: string, work: () => void): void {
	const bin = tempDir();
	const [real] = programsOnPath(process.env, 'git');
	writeFileSync(join(bin, 'git'), `#!/bin/sh\n"${real}" "$@"\ncode=$?\ncase "$*" in *"add -A -- :(glob)"*) ${then} ;; esac\nexit $code\n`, { mode: 0o755 });
	const path = process.env.PATH;
	process.env.PATH = `${bin}:${path}`;
	try {
		work();
	} finally {
		process.env.PATH = path;
	}
}

test('a note that booster changes while git reads it is in the commit as it is afterwards', () => {
	const home = join(tempDir(), 'memory');
	const note = join(notesOf(home, LOCAL_KEY), 'n.json');
	const next = join(tempDir(), 'next');
	writeNote(note, '{"text": "first"}\n');
	writeFileSync(next, '{"text": "the next one"}\n');
	whileGitReadsNotes(`[ ! -e "${next}" ] || mv "${next}" "${note}"`, () => commitHome(home, {}, 'a write'));
	assert.ok(!existsSync(next));
	assert.equal(git(home, 'show', `HEAD:projects/${LOCAL_KEY}/notes/n.json`), '{"text": "the next one"}');
	assert.equal(git(home, 'status', '--porcelain'), '');
});

test('a note that does not hold still is in no commit until it does, and the write goes on', () => {
	const home = join(tempDir(), 'memory');
	const note = join(notesOf(home, LOCAL_KEY), 'n.json');
	const record = join(home, 'record.md');
	writeNote(note, '{"text": ""}\n');
	whileGitReadsNotes(`echo '{"text": "'$$'"}' > "${note}"`, () => commitHome(home, { write: [{ path: record, text: 'a record\n' }] }, 'a write'));
	assert.equal(git(home, 'show', 'HEAD:record.md'), 'a record');
	assert.equal(git(home, 'log', '--format=%s', '--', `projects/${LOCAL_KEY}/notes`), '');
	commitHome(home, {}, 'the next write');
	assert.equal(`${git(home, 'show', `HEAD:projects/${LOCAL_KEY}/notes/n.json`)}\n`, readFileSync(note, 'utf8'));
});

test('a home that booster writes to before kalfa ever did takes both', async () => {
	const one = machine('');
	const path = await boosterNote(one, one.local, 'first');
	await one.ok(one.local, ['memory', 'add', '--type', 'fact', '--layer', 'project', '--id', 'one', '--summary', 'One']);
	const home = memoryHome(one.env);
	assert.deepEqual(git(home, 'log', '--format=%s').split('\n'), [`add fact one (${LOCAL_KEY})`, 'hand edits']);
	assert.equal(git(home, 'show', `HEAD:./${path.slice(home.length + 1)}`), readFileSync(path, 'utf8').trim());
});

test('conflict markers that a note talks about stop nothing; the ones that a merge left in it do', async () => {
	const world = await filled();
	const { ok, kalfa, local, localHome } = world;
	const write = ['memory', 'add', '--type', 'fact', '--layer', 'project', '--summary', 'One more'];
	const talk = '<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> other\n';
	// A writer that leaves the line separator of Unicode as it is, which is no line of git's.
	const path = await boosterNote(world, local, 'talks', `${talk} ${talk}`);
	assert.ok(readFileSync(path, 'utf8').includes(' <<<<<<< '));
	assert.deepEqual(homeProblems(localHome), []);
	await ok(local, write);

	writeFileSync(path, talk);
	assert.match((await kalfa(local, write)).err, /this change was not written: .* has conflict markers in projects\/github\.com\/o\/quokka\/notes\/talks\.json/);
});

/** What each reader of a layer prints, with what differs from run to run taken out. */
async function readersOf(world: World, cwd: string, word: string): Promise<string[]> {
	const hook = (event: string, name: string, more: object) => ['setup', 'hook', 'claude', event, JSON.stringify({ session_id: 's1', cwd, hook_event_name: name, ...more })];
	const outputs: string[] = [];
	for (const [args, stdin] of [
		...[
			['memory', 'list', '--status', 'all'],
			['memory', 'lint'],
			['memory', 'search', COMMON, 'notes', '--limit', '50'],
			['memory', 'show', `${word}-project-hub`],
			['memory', 'migrate', '--dry-run'],
			['rules', 'list'],
			['rules', 'migrate'],
			['defer', 'list', '--all'],
			['agents', 'list'],
			['agents', 'request', 'list', '--all'],
			['agents', 'request', 'show', threadOf(word)],
			['setup', 'build', '--dry-run'],
			['setup', 'doctor'],
		].map((list) => [list, ''] as const),
		...[hook('session.start', 'SessionStart', { source: 'startup' }), hook('prompt.submit', 'UserPromptSubmit', { prompt: `what of the ${COMMON} notes` })].map((list) => [list.slice(0, 4), list[4]!] as const),
	]) {
		const { code, all } = await world.kalfa(cwd, args, { stdin, session: as(word, 'main') });
		outputs.push(`${args.join(' ')} → ${code}\n${all.replace(/prompt-[0-9a-f-]+/g, 'prompt-id').replace(/(at the last session start) \([^)]+\)/g, '$1')}`);
	}
	return outputs;
}

test('every reader of a layer prints the same with notes in it as without, whatever is in their files', async () => {
	const world = await filled();
	for (const [cwd, word] of [
		[world.shared, SHARED],
		[world.local, LOCAL],
	] as const) {
		// The first run writes what a later one finds, such as the search index.
		await readersOf(world, cwd, word);
		const before = await readersOf(world, cwd, word);
		const dir = dirname(await boosterNote(world, cwd, 'one-more'));
		for (const [name, text] of [
			['broken.json', '{"id": '],
			['empty.json', ''],
			['a-record.md', `---\nschema: 1\n---\nThe ${COMMON} notes`],
			['.unfinished.json-1', '{'],
		] as const)
			writeFileSync(join(dir, name), text);
		assert.deepEqual(await readersOf(world, cwd, word), before);
		await world.ok(cwd, ['memory', 'confirm', `${word}-project-fact`, 'checked'], { session: as(word, 'main') });
		assert.deepEqual(homeProblems(word === SHARED ? world.sharedHome : world.localHome), []);
	}
});

test('kalfa sync add takes the notes along whole and shows their number, and leaves a file that is not finished', async () => {
	const world = await filled();
	const { ok, local, outside, sharedHome, localHome } = world;
	await ok(local, ['request', 'drop', threadOf(LOCAL), 'for the test'], { session: as(LOCAL, 'main') });
	await boosterNote(world, local, 'another');
	const [from, to] = [notesOf(localHome, LOCAL_KEY), notesOf(sharedHome, LOCAL_KEY)];
	writeFileSync(join(from, '.another.json-1'), '{');
	const textsIn = (dir: string) => readdirSync(dir).filter((name) => !name.startsWith('.')).sort().map((name) => [name, readFileSync(join(dir, name), 'utf8')]);
	const notes = textsIn(from);
	assert.equal(notes.length, 2);
	const look = (await ok(local, ['sync', 'add'])).out;
	assert.match(look, /\n {2}its layer, notes: 2 files\n/);
	assert.ok(look.includes(`\nCards and topics of booster leave this machine too:\n  ${LOCAL_KEY}: 2 files in ${from}\nLook at them in booster before --yes. Its sort reads all Local projects in one run, so a title, a goal or a topic can hold a word of another Local project; kalfa does not read them and cannot tell\n`), look);
	await ok(local, ['sync', 'add', '--yes']);
	assert.deepEqual(textsIn(to), notes);
	assert.doesNotMatch((await ok(local, ['sync', 'add'])).out, /Cards and topics/, 'none is left to leave');
	assert.deepEqual(readdirSync(from), ['.another.json-1']);
	assert.deepEqual(await placeOf(world, local), { folder: local, key: LOCAL_KEY, dir: to, shared: true }, 'booster gets the new place');
	assert.ok(existsSync(join(localHome, 'notes', `${LOCAL}-no-project.json`)), 'what belongs to no project stays');
	assert.ok(!(await ask(world, outside, '--all')).places.some((place) => place.key === LOCAL_KEY && !place.shared));
});

test('a note that booster changes while its project moves is not lost: the copy in the Local home stays until it is the same, and is told', async () => {
	const world = await filled();
	const { env, ok, outside, sharedHome, localHome } = world;
	const note = join(notesOf(localHome, LOCAL_KEY), `${LOCAL}-note.json`);
	const copy = join(notesOf(sharedHome, LOCAL_KEY), `${LOCAL}-note.json`);
	commitHome(sharedHome, { copy: [{ path: copy, from: note }] }, 'the first half of the move');
	writeFileSync(note, '{"changed": true}\n');
	commitHome(localHome, { moved: [{ path: note, to: copy }] }, 'the second half');
	assert.equal(readFileSync(note, 'utf8'), '{"changed": true}\n');

	writeFileSync(settingsPath(env), readFileSync(settingsPath(env), 'utf8').replace('sync-list: [', `sync-list: [${LOCAL_KEY}, `));
	const { places, problems } = await ask(world, outside, '--all');
	assert.deepEqual(places.filter((p) => p.key === LOCAL_KEY).map((p) => p.shared), [true, false], 'both are named');
	assert.deepEqual(problems, [`${LOCAL_KEY} is on the sync list, but these notes are still in the Local home; run kalfa sync add in that repository`]);
	assert.match((await ok(outside, ['notes', '--all'])).err, /these notes are still in the Local home/);

	writeFileSync(copy, readFileSync(note));
	commitHome(localHome, { moved: [{ path: note, to: copy }] }, 'the second half again');
	assert.ok(!existsSync(note));
});
