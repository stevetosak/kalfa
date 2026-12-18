// `kalfa memory promote`, the one way of a record from the Local home into the
// Shared one: what it shows, what it moves, and each case it refuses. That no
// other command has such a way is test/homes-boundary.test.ts.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitHome, personalLayer, projectLayerOfKey, recordPath } from '../../src/core/memory/home.ts';
import { filled, git, LOCAL, machine, SHARED, stateOf } from '../../test/homes-fixtures.ts';
import { linkToPersonal } from './links.ts';

type World = Awaited<ReturnType<typeof filled>>;

const PROJECT = `github.com/o/${LOCAL}`;
const FACT = { personal: `${LOCAL}-personal-fact`, project: `${LOCAL}-project-fact` };

const statesOf = ({ sharedHome, localHome }: World) => [sharedHome, localHome].map(stateOf);
const sharedPath = ({ sharedHome }: World, id: string) => recordPath(personalLayer(sharedHome), id);
const localPath = ({ localHome }: World, id: string, layer: 'personal' | 'project') => recordPath(layer === 'personal' ? personalLayer(localHome) : projectLayerOfKey(localHome, PROJECT), id);

const add = (world: World, cwd: string, layer: string, id: string, body: string, ...more: string[]) =>
	world.ok(cwd, ['memory', 'add', '--type', 'fact', '--layer', layer, '--id', id, '--summary', `The fact ${id}`, ...more], { stdin: body });

const faults = async ({ ok }: World, cwd: string) => (await ok(cwd, ['memory', 'lint'])).out.split('\n').filter((line) => /broken link|link into|superseded-by/.test(line));

test('without --yes it shows the whole text, where it goes and the links that would break, and changes neither home', async () => {
	const world = await filled();
	const { ok, local } = world;
	const body = `A body with [[${LOCAL}-project-hub]], [[personal:${LOCAL}-personal-fact]], [[personal:${SHARED}-personal-fact]], [[nowhere]] and \`[[in-code]]\`.`;
	await add(world, local, 'project', 'to-share', body, '--source', 'Task feat-x');
	await add(world, local, 'project', 'stays', 'It leans on [[to-share]].');
	const before = statesOf(world);
	const { out } = await ok(local, ['memory', 'promote', 'to-share']);
	assert.deepEqual(statesOf(world), before);
	assert.ok(out.includes(readFileSync(localPath(world, 'to-share', 'project'), 'utf8').trimEnd()), 'the header with its source, and the body');
	assert.ok(out.includes(`would move from the Project layer (${PROJECT}) to the shared Personal layer (${sharedPath(world, 'to-share')})`));
	assert.match(
		out,
		new RegExp(
			`\\nLinks of it that break there:\\n- \\[\\[${LOCAL}-project-hub\\]\\]: its record stays in the Project layer \\(${PROJECT}\\)\\n- \\[\\[personal:${LOCAL}-personal-fact\\]\\]: its record stays in the local Personal layer\\n- \\[\\[nowhere\\]\\]: it names no record here either\\n\\n`,
		),
	);
	assert.match(out, /Records that stay and link to it, as \[\[personal:to-share\]\] from then on: stays\n/);
	assert.match(out, /Nothing was moved\.[^]*Show the Operator this text, and only with their yes: kalfa memory promote to-share --yes$/);
});

test('a link that would name another record there is told as well', async () => {
	const world = await filled();
	const { ok, local, shared } = world;
	await add(world, shared, 'personal', 'namesake', 'The shared one.');
	await add(world, local, 'project', 'namesake', 'The one of the project.');
	await add(world, local, 'project', 'to-share', 'See [[namesake]].');
	assert.match((await ok(local, ['memory', 'promote', 'to-share'])).out, /- \[\[namesake\]\]: there it names another record, The fact namesake\n/);
});

for (const layer of ['personal', 'project'] as const) {
	test(`with --yes a record of the ${layer} layer of a Local project moves byte for byte, in one commit on each side`, async () => {
		const world = await filled();
		const { ok, local, shared, sharedHome, localHome } = world;
		const id = FACT[layer];
		const text = readFileSync(localPath(world, id, layer));
		const heads = [sharedHome, localHome].map((home) => git(home, 'rev-parse', 'HEAD'));
		const { out } = await ok(local, ['memory', 'promote', id, '--yes']);
		assert.ok(out.startsWith(`Moved '${id}' from the ${layer === 'personal' ? 'local Personal layer' : `Project layer (${PROJECT})`} to the shared Personal layer: ${sharedPath(world, id)}`), out);
		assert.ok(text.equals(readFileSync(sharedPath(world, id))));
		assert.ok(!existsSync(localPath(world, id, layer)));
		assert.deepEqual([sharedHome, localHome].map((home) => git(home, 'rev-parse', 'HEAD~1')), heads, 'one commit on each side');
		assert.deepEqual([sharedHome, localHome].map((home) => git(home, 'log', '-1', '--format=%s')), [`add ${id} (personal), from a Local home`, `moved to the Shared home: ${id}`]);
		assert.deepEqual([sharedHome, localHome].map((home) => git(home, 'status', '--porcelain')), ['', '']);
		assert.equal(git(sharedHome, 'show', '--format=', '--name-only', 'HEAD'), `personal/${id}.md`, 'nothing else crosses');
		assert.ok(!git(sharedHome, 'log', '-1', '--format=%B').includes(PROJECT), 'the Shared home does not learn which project it is from');
		assert.match((await ok(shared, ['memory', 'show', id])).out, new RegExp(`The ${LOCAL} migration ${layer} body`), 'a Shared project reads it now');
	});
}

test('a record of one machine moves with its name, whatever machine that is', async () => {
	const world = await filled();
	const { ok, local, shared } = world;
	await ok(local, ['memory', 'label', FACT.project, '--machine', 'elsewhere']);
	assert.match((await ok(local, ['memory', 'promote', FACT.project])).out, /\nmachine: elsewhere\n/, 'the text that is shown has it');
	await ok(local, ['memory', 'promote', FACT.project, '--yes']);
	assert.match((await ok(shared, ['memory', 'show', FACT.project])).out, /^machine +It holds on elsewhere only, not on this machine \(box\): no session here loads it$/m);
	assert.deepEqual(await faults(world, shared), []);
});

test('records that stay and link to it go on reaching it, and a record it replaced has its successor still', async () => {
	const world = await filled();
	const { ok, local, shared } = world;
	await add(world, local, 'project', 'first', 'Old.');
	await ok(local, ['memory', 'supersede', 'first', '--id', 'second', '--summary', 'The second text'], { stdin: 'New.' });
	await add(world, local, 'project', 'stays', 'On [[second]], as `[[second]]` says.');
	assert.deepEqual(await faults(world, local), []);
	await ok(local, ['memory', 'promote', 'second', '--yes']);
	assert.match(readFileSync(localPath(world, 'stays', 'project'), 'utf8'), /\nOn \[\[personal:second\]\], as `\[\[second\]\]` says\.\n$/);
	assert.match((await ok(local, ['memory', 'show', 'stays'])).out, /^→ fact +second +\(personal\) The second text$/m);
	assert.deepEqual(await faults(world, local), []);
	// The same from the Personal layer, where a link had no prefix either.
	await ok(local, ['memory', 'promote', FACT.personal, '--yes']);
	assert.match(readFileSync(localPath(world, `${LOCAL}-personal-hub`, 'personal'), 'utf8'), new RegExp(`\\n\\[\\[personal:${FACT.personal}\\]\\]\\n$`));
	assert.deepEqual(await faults(world, local), []);
	assert.deepEqual(await faults(world, shared), []);
});

test('linkToPersonal changes the plain links to one record alone, outside code', () => {
	assert.equal(linkToPersonal('[[a]] [[a-b]] [[personal:a]] `[[a]]`\n```\n[[a]]\n```\n[[a]]', 'a'), '[[personal:a]] [[a-b]] [[personal:a]] `[[a]]`\n```\n[[a]]\n```\n[[personal:a]]');
});

test('its history goes on before the move in a Local project, and a Shared project sees none of it, since it names the Local one', async () => {
	const world = await filled();
	const { ok, local, shared, outside, localHome } = world;
	await ok(local, ['memory', 'confirm', FACT.project, 'a local proof']);
	await ok(local, ['memory', 'promote', FACT.project, '--yes']);
	// What has its place in the Local home later is another record.
	commitHome(localHome, { write: [{ path: localPath(world, FACT.project, 'project'), text: 'later\n' }] }, 'later there');
	rmSync(localPath(world, FACT.project, 'project'));
	const history = async (cwd: string) => (await ok(cwd, ['memory', 'show', FACT.project])).out.split('History\n')[1]!.split('\n').map((line) => line.slice(13));
	const whole = [`add ${FACT.project} (personal), from a Local home`, `confirm ${FACT.project}: a local proof`, `add fact ${FACT.project} (${PROJECT})`];
	assert.deepEqual(await history(local), whole);
	assert.deepEqual(await history(outside), whole);
	assert.deepEqual(await history(shared), whole.slice(0, 1));
});

test('from outside every repository it moves a record of the local Personal layer', async () => {
	const world = await filled();
	await world.ok(world.outside, ['memory', 'promote', FACT.personal, '--yes']);
	assert.ok(existsSync(sharedPath(world, FACT.personal)));
	assert.match((await world.kalfa(world.outside, ['memory', 'promote', FACT.project, '--yes'])).err, /no Memory record 'quokka-project-fact' of the Local home here/);
});

test('a move that stopped between its two commits is told, and the same command finishes it', async () => {
	const world = await filled();
	const { ok, local, sharedHome, localHome } = world;
	const head = git(localHome, 'rev-parse', 'HEAD');
	await ok(local, ['memory', 'promote', FACT.project, '--yes']);
	// As if the process had ended before the Local home's commit.
	git(localHome, 'reset', '-q', '--hard', head);
	const tree = git(sharedHome, 'rev-parse', 'HEAD^{tree}');
	assert.match((await ok(local, ['memory', 'promote', FACT.project])).out, /A move that stopped has put this text there already\./);
	await ok(local, ['memory', 'promote', FACT.project, '--yes']);
	assert.equal(git(sharedHome, 'rev-parse', 'HEAD^{tree}'), tree);
	assert.ok(!existsSync(localPath(world, FACT.project, 'project')));
});

/** Runs it with and without --yes; both are refused with `why` and leave both homes as they are. */
async function refuses(world: World, cwd: string, args: string[], why: RegExp): Promise<void> {
	const before = statesOf(world);
	for (const yes of [[], ['--yes']]) {
		const { code, err, out } = await world.kalfa(cwd, ['memory', 'promote', ...args, ...yes]);
		assert.equal(code, 1, args.join(' '));
		assert.match(err, why);
		assert.equal(out, '', 'nothing of the record is shown');
	}
	assert.deepEqual(statesOf(world), before);
}

test('refused on a machine without a sync list, which has one Personal layer', async () => {
	const one = machine('');
	await one.ok(one.local, ['memory', 'add', '--type', 'fact', '--layer', 'project', '--id', 'mine', '--summary', 'Mine']);
	const home = join(one.home, '.local', 'share', 'kalfa', 'memory');
	const before = stateOf(home);
	for (const yes of [[], ['--yes']]) assert.match((await one.kalfa(one.local, ['memory', 'promote', 'mine', ...yes])).err, /this machine has no sync list, so it has one Personal layer and nothing to promote to/);
	assert.equal(stateOf(home), before);
});

test('refused while the Shared home has no Personal layer: the first record would look like the whole layer, which is still in the Local home', async () => {
	const world = await filled();
	commitHome(world.sharedHome, { remove: readdirSync(personalLayer(world.sharedHome).dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)) }, 'as before the import');
	await refuses(world, world.local, [FACT.project], /the Shared home has no Personal layer yet, .*; that layer goes there first, as a whole/);
	assert.ok(!existsSync(personalLayer(world.sharedHome).dir));
});

test('refused in a Shared project, which reads nothing of the Local home: a local id and one that does not exist get the same answer', async () => {
	const world = await filled();
	for (const id of [FACT.personal, 'no-such-record']) await refuses(world, world.shared, [id], /^kalfa memory promote: this is a Shared project, and a session here reads nothing of the Local home \(ADR 0004\): run this in the Local project that has the record/);
});

test('refused for an id that the shared Personal layer has', async () => {
	const world = await filled();
	const { local, shared } = world;
	await add(world, local, 'project', 'twice', 'The local text.');
	await add(world, shared, 'personal', 'twice', 'The shared text.');
	await refuses(world, local, ['twice', '--layer', 'project'], /the shared Personal layer has another record 'twice': give this one an id that is free with kalfa memory supersede twice --id <id>/);
	await refuses(world, local, [`${SHARED}-personal-fact`], /'heron-personal-fact' is in the shared Personal layer already/);
});

test('refused for an id whose file in the shared Personal layer is no valid record', async () => {
	const world = await filled();
	commitHome(world.sharedHome, { write: [{ path: sharedPath(world, FACT.project), text: 'of a newer kalfa\n' }] }, 'from another machine');
	await refuses(world, world.local, [FACT.project], /the shared Personal layer has another record 'quokka-project-fact'/);
});

test("refused for a project's record whose id the local Personal layer has", async () => {
	const world = await filled();
	const { ok, local } = world;
	await add(world, local, 'project', 'twice', 'Of the project.');
	await add(world, local, 'personal', 'twice', 'Of the local Personal layer.');
	await refuses(world, local, ['twice'], /'twice' is in more than one layer; name one with --layer/);
	await refuses(world, local, ['twice', '--layer', 'project'], /the local Personal layer has another record 'twice'/);
	await ok(local, ['memory', 'promote', 'twice', '--layer', 'personal', '--yes']);
	assert.match(readFileSync(sharedPath(world, 'twice'), 'utf8'), /Of the local Personal layer\./);
	assert.match(readFileSync(localPath(world, 'twice', 'project'), 'utf8'), /Of the project\./);
});

test('refused for a record that no longer holds or does not hold yet, and for one that is not there', async () => {
	const world = await filled();
	const { ok, local, localHome } = world;
	await add(world, local, 'project', 'old', 'Old.');
	await ok(local, ['memory', 'supersede', 'old', '--id', 'new', '--summary', 'New']);
	await add(world, local, 'project', 'done', 'Done.');
	await ok(local, ['memory', 'close', 'done', 'it is done']);
	await add(world, local, 'project', 'waits', 'Not read yet.');
	const path = localPath(world, 'waits', 'project');
	commitHome(localHome, { write: [{ path, text: readFileSync(path, 'utf8').replace('status: active', 'status: proposed') }] }, 'by hand');
	await refuses(world, local, ['old'], /'old' is already superseded by 'new'; promote that one/);
	await refuses(world, local, ['done'], /'done' is closed; add a new record instead/);
	await refuses(world, local, ['waits'], /'waits' is only proposed: kalfa memory activate waits comes first/);
	await refuses(world, local, ['nowhere'], /no Memory record 'nowhere' of the Local home here/);
});

test("refused for the map of a layer and for an old rule record", async () => {
	const world = await filled();
	const { ok, local, localHome } = world;
	await ok(local, ['memory', 'add', '--type', 'hub', '--layer', 'project', '--id', 'root', '--summary', 'The map']);
	await ok(local, ['memory', 'supersede', 'root', '--id', 'the-map', '--summary', 'The map, newer']);
	await refuses(world, local, ['the-map'], /'the-map' is the map of the Project layer \(github\.com\/o\/quokka\), so it stays with that layer/);
	const path = localPath(world, FACT.project, 'project');
	commitHome(localHome, { write: [{ path, text: readFileSync(path, 'utf8').replace('type: fact', 'type: rule') }] }, 'by hand');
	await refuses(world, local, [FACT.project], /is a rule record, and a rule is not a Memory record/);
});

test('refused while one of the homes takes no write, so it never stops between the two for that', async () => {
	for (const home of ['sharedHome', 'localHome'] as const) {
		const world = await filled();
		const stopped = join(world[home], '.git', 'rebase-merge');
		mkdirSync(stopped);
		await refuses(world, world.local, [FACT.project], /nothing was moved: nothing can be written: .* has an unfinished rebase/);
		rmSync(stopped, { recursive: true });
		const marked = join(world[home], 'personal', 'marked.md');
		writeFileSync(marked, '<<<<<<< HEAD\n');
		// In a layer this session reads, the file that is no record is named first.
		assert.equal((await world.kalfa(world.local, ['memory', 'promote', FACT.project, '--yes'])).code, 1);
		assert.ok(existsSync(localPath(world, FACT.project, 'project')) && !existsSync(sharedPath(world, FACT.project)));
	}
});
