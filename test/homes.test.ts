// The two Memory homes of a machine: which one a project's memory is in, what
// the settings say about it, and how a project moves from one to the other.
// That no command and no reader crosses between them is homes-boundary.test.ts.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readRegistry, registryPath } from '../src/core/agents.ts';
import { KalfaError } from '../src/core/errors.ts';
import { machineName } from '../src/core/machine-name.ts';
import { allLayers, commitHome, projectLayerOfKey, recordPath } from '../src/core/memory/home.ts';
import { homeLockPath } from '../src/core/memory/home-lock.ts';
import { commonPersonalLayer, homeOfKey, isShared, memoryHome, placeOf, twoHomes, withHomesLock } from '../src/core/memory/homes.ts';
import { loadSettings, settingsPath } from '../src/core/settings.ts';
import { listShares, syncListProblems } from '../src/core/sync-list.ts';
import { as, COMMON, filled, git, LOCAL, machine, registry, SHARED, stateOf, threadOf } from './homes-fixtures.ts';
import { factLines, tempDir, tempRepo } from './helpers.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HOMES = join('src', 'core', 'memory', 'homes.ts');

/** The files of kalfa's program, without its tests. */
const sources = (): string[] =>
	['src', 'modules'].flatMap((dir) => (readdirSync(join(ROOT, dir), { recursive: true }) as string[]).map((name) => join(dir, name))).filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'));

test('only homes.ts names a Memory home from the environment; all other code takes it from a layer or from a place', () => {
	const named = sources().filter((path) => path !== HOMES && /\bmemoryHome\b/.test(readFileSync(join(ROOT, path), 'utf8')));
	assert.deepEqual(named, [], 'ask for the home of a layer (layer.home) or of the session (placeOf) instead');
	assert.match(readFileSync(join(ROOT, HOMES), 'utf8'), /export function memoryHome\(/, 'the name this test looks for is still the one in use');
});

const settings = (text: string): NodeJS.ProcessEnv => ({ HOME: tempRepo({ '.config/kalfa/config.yaml': `schema: 1\nmodules: []\n${text}` }) });

test('a pattern of the sync list reads a project key: an owner, every project, an exclude wherever it stands', () => {
	const shares = (list: string[], key: string) => listShares(list, key);
	assert.ok(shares(['github.com/o/*'], 'github.com/o/app'));
	assert.ok(shares(['github.com/O/*'], 'github.com/o/app'), 'a key is lower case, whatever the pattern has');
	assert.ok(shares(['github.com/o/*'], 'github.com/o/.github'), 'a repository can start with a dot');
	assert.ok(!shares(['github.com/o/*'], 'github.com/other/app'));
	assert.ok(!shares(['github.com/o/*'], 'gitlab.com/o/group/app'));
	for (const key of ['github.com/o/app', 'gitlab.com/o/group/app', 'local/folder']) assert.ok(shares(['**'], key), key);
	assert.ok(!shares(['!github.com/o/client', 'github.com/o/*'], 'github.com/o/client'), 'the exclude comes first');
	assert.ok(!shares(['github.com/o/*', '!github.com/o/client'], 'github.com/o/client'), 'the exclude comes last');
	assert.ok(shares(['github.com/o/*', '!github.com/o/client'], 'github.com/o/app'), 'an exclude shares nothing by itself');
});

test('a repository with the name of a folder of a layer is a layer of its own, not one of its owner', () => {
	const home = memoryHome({ HOME: tempDir() });
	const keys = ['github.com/o/skills', 'github.com/o/tasks', 'gitlab.com/o/group/app', 'local/rules'];
	for (const key of keys) commitHome(home, { write: [{ path: recordPath(projectLayerOfKey(home, key), 'a'), text: 'x' }] }, key);
	assert.deepEqual(allLayers(home).map(({ label }) => label), ['personal', ...keys]);
});

test('a sync list that is empty or only excludes is refused, as is a pattern that is none, with the setting named', () => {
	for (const list of [[], ['!github.com/o/client']]) assert.match(syncListProblems(list).join(), /names at least one project to share/);
	for (const pattern of ['', '!', 'github.com/o/', '/o/*', 'https://github.com/o/*', 'github.com/o/a b']) assert.equal(syncListProblems(['**', pattern]).length, 1, pattern);
	assert.throws(() => loadSettings(settings('sync-list: []\n')), /names at least one project to share[^]*sync-list/);
	assert.throws(() => loadSettings(settings("sync-list: ['**', '/o']\n")), /'\/o' is no pattern over project keys/);
});

test("the machine's name is the setting, else the first label of the hostname, and doctor says which", async () => {
	assert.deepEqual(machineName(settings('machine: desk\n'), 'Laptop.lan'), { name: 'desk', from: 'settings' });
	assert.deepEqual(machineName(settings(''), 'Laptop.lan'), { name: 'laptop', from: 'hostname' });
	assert.deepEqual(machineName(settings(''), "Some_One's Mac.local"), { name: 'some-one-s-mac', from: 'hostname' });
	assert.throws(() => machineName(settings(''), '...'), /gives this machine no name: set machine:/);
	for (const name of ['Desk', 'my desk', '-desk', 'a/b']) assert.throws(() => loadSettings(settings(`machine: '${name}'\n`)), /a machine's name has lower-case letters/);

	const one = machine('');
	const out = factLines((await one.ok(one.local, ['doctor'])).out);
	assert.match(out, /^sync: this machine: box \(machine: in the machine settings; after a change of it, the sessions and Sections written before count as those of another machine\)\n {2}no sync list, so one Memory home and nothing is shared: the sync is not set up \(kalfa sync init\)$/m);
	assert.match(out, /^Memory home: \S+\/kalfa\/memory \(none yet; the first write makes it\)$/m);
});

test('without a sync list there is one home, and with one the projects it names are in a new one beside it', () => {
	const none = settings('');
	assert.equal(twoHomes(none), undefined);
	assert.deepEqual(placeOf(none, 'github.com/o/app'), { home: memoryHome(none), reads: [memoryHome(none)] });
	assert.equal(commonPersonalLayer(none).home, memoryHome(none));

	const env = settings('sync-list: [github.com/o/*]\n');
	const { shared, local } = twoHomes(env)!;
	assert.equal(local, memoryHome(env), 'the home from before the list is the Local one');
	assert.notEqual(shared, local);
	assert.deepEqual([homeOfKey(env, 'github.com/o/app'), homeOfKey(env, 'github.com/x/app')], [shared, local]);
	assert.deepEqual(placeOf(env, 'github.com/o/app'), { kind: 'shared', home: shared, reads: [shared] });
	assert.deepEqual(placeOf(env, 'github.com/x/app'), { kind: 'local', home: local, reads: [shared, local] });
	assert.deepEqual(placeOf(env, undefined), { kind: 'local', home: local, reads: [shared, local] }, 'a folder outside every repository counts as Local');
	assert.equal(commonPersonalLayer(env).home, shared);
});

test('settings that cannot be read stop every read and write once there is a Shared home, and change nothing before', async () => {
	const broken = settings('sync-list: nonsense\n');
	assert.deepEqual(placeOf(broken, 'github.com/o/app').reads, [memoryHome(broken)], 'nothing was ever shared');

	const world = await filled();
	appendFileSync(settingsPath(world.env), 'no-such-setting: 1\n');
	const before = [world.sharedHome, world.localHome].map(stateOf);
	const payload = JSON.stringify({ session_id: 's1', hook_event_name: 'SessionStart', source: 'startup', cwd: world.shared });
	const start = await world.kalfa(world.shared, ['hook', 'claude', 'session.start'], { stdin: payload, session: as(SHARED, 'main') });
	assert.match(start.all, /no-such-setting/);
	assert.doesNotMatch(start.all, new RegExp(`The (?:${SHARED}|${LOCAL}) ${COMMON} (?:personal|project)`), 'the session start reads neither home');
	assert.equal((await world.kalfa(world.shared, ['rule', 'remove', `${SHARED}-personal-rule`, 'gone'])).code, 1);
	assert.deepEqual([world.sharedHome, world.localHome].map(stateOf), before);
});

test('a change of both homes holds the lock of each', () => {
	const { env } = machine();
	const homes = twoHomes(env)!;
	const held: boolean[] = withHomesLock(homes, () => [homes.shared, homes.local].map((home) => existsSync(homeLockPath(home))));
	assert.deepEqual(held, [true, true]);
	assert.notEqual(homeLockPath(homes.shared), homeLockPath(homes.local));
});

test('a new personal record, rule or item of a Local project gets an id that is free in both Personal layers', async () => {
	const world = await filled();
	const { ok, kalfa, local, shared } = world;
	await ok(shared, ['memory', 'add', '--type', 'fact', '--layer', 'personal', '--summary', 'One title']);
	assert.match((await ok(local, ['memory', 'add', '--type', 'fact', '--layer', 'personal', '--summary', 'One title'])).out, /^Added fact one-title-2 in the local personal layer: /);
	await ok(shared, ['rule', 'add', '--layer', 'personal', '--summary', 'One title']);
	assert.match((await ok(local, ['rule', 'add', '--layer', 'personal', '--summary', 'One title'])).out, /^Added the rule one-title-2 \(always\) to the local personal layer: /);
	await ok(shared, ['defer', 'add', '--layer', 'personal', '--summary', 'One title']);
	assert.match((await ok(local, ['defer', 'add', '--layer', 'personal', '--summary', 'One title'])).out, /^Deferred one-title-2 in the local personal layer: /);
	const taken = await kalfa(local, ['memory', 'add', '--type', 'fact', '--layer', 'personal', '--id', 'one-title', '--summary', 'One title']);
	assert.match(taken.err, /'one-title' already exists/);
});

test('an id that a Shared project took later is in both Personal layers: --layer personal means the local one, and no option is refused', async () => {
	const { ok, kalfa, local, shared, localHome } = await filled();
	for (const [repo, word] of [[local, LOCAL], [shared, SHARED]] as const) await ok(repo, ['memory', 'add', '--type', 'fact', '--layer', 'personal', '--id', 'twice', '--summary', `The ${word} text`]);
	assert.match((await kalfa(local, ['memory', 'show', 'twice'])).err, /'twice' is in more than one layer; name one with --layer/);
	assert.match((await ok(local, ['memory', 'show', 'twice', '--layer', 'personal'])).out, new RegExp(`The ${LOCAL} text`));
	assert.match((await ok(shared, ['memory', 'show', 'twice'])).out, /History\n- \S+ add fact twice \(personal\)$/, 'its history is its own alone');
	await ok(local, ['memory', 'close', 'twice', 'done', '--layer', 'personal']);
	assert.match(readFileSync(join(localHome, 'personal', 'twice.md'), 'utf8'), /^status: closed$/m);
});

test('[[personal:id]] of a Local project reaches both Personal layers; a Shared record reaches no local one, and the lint says so without its text', async () => {
	const { ok, local, shared } = await filled();
	const body = `[[personal:${SHARED}-personal-fact]] and [[personal:${LOCAL}-personal-fact]]`;
	await ok(local, ['memory', 'add', '--type', 'fact', '--layer', 'project', '--id', 'links', '--summary', 'It links to both'], { stdin: body });
	const { out } = await ok(local, ['memory', 'show', 'links']);
	for (const word of [SHARED, LOCAL]) assert.match(out, new RegExp(`→ fact +${word}-personal-fact +\\(.*personal\\) The ${word} ${COMMON} personal fact`));
	const lintLine = (text: string) => text.split('\n').filter((line) => line.includes('broken link') || line.includes('link into'));
	assert.deepEqual(lintLine((await ok(local, ['memory', 'lint'])).out), []);

	await ok(shared, ['memory', 'add', '--type', 'fact', '--layer', 'personal', '--id', 'reaches-out', '--summary', 'It links out'], { stdin: `[[${LOCAL}-personal-fact]]` });
	const [seen, ...more] = lintLine((await ok(local, ['memory', 'lint'])).out);
	assert.equal(more.length, 0);
	assert.match(seen!, /personal\/reaches-out: broken link \[\[quokka-personal-fact\]\]: the record with that id is in the Local home, and a record of the Shared home cannot link to it/);
	assert.doesNotMatch(seen!, new RegExp(`The ${LOCAL}`), "the local record's text is not in it");
	assert.match(lintLine((await ok(shared, ['memory', 'lint'])).out).join('\n'), /no record in this layer has that id/, 'a Shared project knows only that it is broken');
});

test('a name in both registries and a repository in the wrong one are told in a Local project alone', async () => {
	const { ok, local, local2, shared, sharedHome, localHome } = await filled();
	commitHome(sharedHome, { write: [{ path: registryPath(sharedHome), text: registry({ [SHARED]: SHARED, twin: `${SHARED}-two`, stray: `${LOCAL}-three` }) }] }, 'by hand');
	commitHome(localHome, { write: [{ path: registryPath(localHome), text: registry({ [LOCAL]: LOCAL, twin: `${LOCAL}-two`, early: `${SHARED}-three` }) }] }, 'by hand');
	const problems = [/Agent twin is in the registries of both homes/, /Agent stray is in the shared registry, but its repository github\.com\/o\/quokka-three is a Local project: move its entry to \S+\/memory\/agents\.yaml by hand/, /Agent early is in the local registry, but the sync list shares its repository github\.com\/o\/heron-three: kalfa sync add in that repository moves it/];
	for (const args of [['agent', 'list'], ['agent', 'list', '--json'], ['doctor']]) {
		const here = (await ok(local, args)).all;
		const there = (await ok(shared, args)).all;
		for (const problem of problems) assert.match(here, problem, args.join(' '));
		assert.doesNotMatch(there, /registries of both homes|in the (?:local|shared) registry/, args.join(' '));
	}
	// The threads of the other Agent of that name are not this one's.
	await ok(shared, ['request', 'new', '--to', 'twin', '--summary', 'For the shared twin'], { stdin: 'Please.', session: as(SHARED, 'main') });
	await ok(local, ['request', 'new', '--to', 'twin', '--summary', 'For the local twin'], { stdin: 'Please.', session: as(LOCAL, 'main') });
	const start = await ok(local2, ['hook', 'claude', 'session.start'], { stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'SessionStart', source: 'startup', cwd: local2 }), session: as('twin', 'main') });
	assert.match(start.out, /For the local twin/);
	assert.doesNotMatch(start.out, /For the shared twin/);
});

test('a request between a Shared and a Local project is refused with the reason, in both directions', async () => {
	const { kalfa, local, outside, sharedHome, localHome } = await filled();
	const before = [sharedHome, localHome].map(stateOf);
	const across = /a request thread lies in the home of both its Agents, and one of quokka and heron has a Shared project, the other a Local one: no request goes between them/;
	const ask = (cwd: string, from: string, to: string) => kalfa(cwd, ['request', 'new', '--to', to, '--summary', 'Across'], { stdin: 'Please.', session: as(from, 'main') });
	assert.match((await ask(local, LOCAL, SHARED)).err, across);
	assert.match((await ask(outside, SHARED, LOCAL)).err, /one of heron and quokka has a Shared project/);
	assert.deepEqual([sharedHome, localHome].map(stateOf), before);
});

/** Ends the live thread of a side, so that nothing holds its projects together. */
const endThread = (world: Awaited<ReturnType<typeof filled>>) => world.ok(world.local, ['request', 'drop', threadOf(LOCAL), 'for the test'], { session: as(LOCAL, 'main') });

const LOCAL_KEY = `github.com/o/${LOCAL}`;

test('kalfa sync add shows what moves and changes nothing; with --yes the list gets the key and the layer moves, with its Agent and its history', async () => {
	const world = await filled();
	const { env, ok, local, local2, sharedHome, localHome } = world;
	await endThread(world);
	await ok(local, ['memory', 'confirm', `${LOCAL}-project-fact`, 'the old proof']);
	const layer = (home: string) => projectLayerOfKey(home, LOCAL_KEY);
	const record = readFileSync(recordPath(layer(localHome), `${LOCAL}-project-fact`));
	const state = () => [readFileSync(settingsPath(env), 'utf8'), ...[sharedHome, localHome].map(stateOf)];
	const before = state();

	const look = await ok(local, ['sync', 'add']);
	assert.match(look.out, /^github\.com\/o\/quokka goes on the sync list\. From the Local home to the Shared one:\n/);
	for (const line of ['its layer, records: 2 files', 'its layer, rules: 1 file', 'its layer, deferred: 1 file', `its Agent ${LOCAL}, in the registry`]) assert.ok(look.out.includes(`\n  ${line}\n`), line);
	assert.match(look.out, /To share it: kalfa sync add --yes$/);
	assert.deepEqual(state(), before);

	await ok(local, ['sync', 'add', '--yes']);
	assert.ok(isShared(env, LOCAL_KEY));
	const text = readFileSync(settingsPath(env), 'utf8');
	assert.match(text, /^# the Operator's own line\n/, 'the comments stay');
	assert.deepEqual(loadSettings(env)['sync-list'], [`github.com/o/${SHARED}*`, LOCAL_KEY]);
	assert.ok(record.equals(readFileSync(recordPath(layer(sharedHome), `${LOCAL}-project-fact`))));
	assert.ok(!existsSync(layer(localHome).dir), 'no empty folder stays, which would count as a layer');
	assert.deepEqual([sharedHome, localHome].map((home) => readRegistry(home).map((a) => a.name)), [[SHARED, `${SHARED}-two`, LOCAL], [`${LOCAL}-two`]]);
	assert.deepEqual([sharedHome, localHome].map((home) => git(home, 'log', '-1', '--format=%s')), [`import ${LOCAL_KEY}`, `moved to the Shared home: ${LOCAL_KEY}`], 'one commit on each side');
	assert.deepEqual([sharedHome, localHome].map((home) => git(home, 'status', '--porcelain')), ['', '']);

	const shown = (await ok(local, ['memory', 'show', `${LOCAL}-project-fact`])).out;
	assert.match(shown, new RegExp(`History\\n- \\S+ import ${LOCAL_KEY}\\n(?:- .*\\n)*- \\S+ add fact ${LOCAL}-project-fact`), 'the history goes on before the move');
	assert.doesNotMatch(await ok(local, ['memory', 'list', '--status', 'all']).then((r) => r.out), /local personal/, 'it reads the Shared home alone now');
	assert.match((await ok(local, ['sync', 'add'])).out, /is a Shared project already, and nothing of it is in the Local home$/);
	assert.match((await ok(local2, ['memory', 'list', '--layer', 'personal'])).out, /^local personal · /m, 'the other Local project stays one');
});

test('the history of a moved record ends at its move: what another record of that id did in the Local home later is not shown', async () => {
	const world = await filled();
	const { ok, local, localHome } = world;
	await endThread(world);
	await ok(local, ['sync', 'add', '--yes']);
	const path = recordPath(projectLayerOfKey(localHome, LOCAL_KEY), `${LOCAL}-project-fact`);
	commitHome(localHome, { write: [{ path, text: 'later\n' }] }, 'a secret of the Local home');
	commitHome(localHome, {}, `confirm ${LOCAL}-project-fact: a secret proof`);
	assert.doesNotMatch((await ok(local, ['memory', 'show', `${LOCAL}-project-fact`])).out, /secret/);
});

test('kalfa sync add takes the threads whose two Agents are both Shared then, and a live one with a Local Agent stops it', async () => {
	const world = await filled();
	const { ok, kalfa, local, local2, sharedHome, localHome } = world;
	const before = stateOf(localHome);
	const stopped = await kalfa(local, ['sync', 'add', '--yes']);
	assert.equal(stopped.code, 1);
	assert.match(stopped.err, /nothing was moved: a live request thread cannot lie between a Shared and a Local project: the-quokka-migration-request \(quokka → quokka-two\); end each one first/);
	assert.equal(stateOf(localHome), before);

	await endThread(world);
	const threads = (home: string) => readdirSync(join(home, 'requests')).sort();
	await ok(local, ['sync', 'add', '--yes']);
	assert.deepEqual(threads(localHome), [`${threadOf(LOCAL)}.yaml`], 'one of its Agents is still Local');
	await ok(local2, ['sync', 'add', '--yes']);
	assert.deepEqual(threads(sharedHome), [`${threadOf(SHARED)}.yaml`, `${threadOf(LOCAL)}.yaml`].sort());
	assert.deepEqual(readRegistry(localHome), []);
});

test('two projects that a list edited by hand names move one after the other, with the live thread between them', async () => {
	const { env, ok, local, local2, sharedHome, localHome } = await filled();
	writeFileSync(settingsPath(env), readFileSync(settingsPath(env), 'utf8').replace('sync-list: [', `sync-list: [${LOCAL_KEY}*, `));
	const left = async () => ((await ok(local, ['doctor'])).out.match(/is on the sync list, but its memory is still in the Local home/g) ?? []).length;
	const start = async (cwd: string) => (await ok(cwd, ['hook', 'claude', 'session.start'], { stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'SessionStart', source: 'startup', cwd }) })).out;
	assert.match(await start(local2), /This project is on the sync list, but its memory is still in the Local home/, 'it has an Agent and no layer');
	assert.equal(await left(), 1, 'a Shared project names itself alone');
	await ok(local, ['sync', 'add', '--yes']);
	assert.deepEqual(readdirSync(join(sharedHome, 'requests')).sort(), [threadOf(SHARED), threadOf(LOCAL)].map((id) => `${id}.yaml`).sort());
	await ok(local2, ['sync', 'add', '--yes']);
	assert.equal(await left(), 0);
	assert.doesNotMatch(await start(local2), /Local home/);
	assert.deepEqual(readRegistry(localHome), []);
	await ok(local2, ['request', 'take', threadOf(LOCAL)], { session: as(`${LOCAL}-two`, 'request') });
});

test('a project that a list edited by hand names is told at its session start and in doctor until kalfa sync add moves it, and reads nothing of the Local home', async () => {
	const world = await filled();
	const { env, ok, local, shared, localHome } = world;
	await endThread(world);
	writeFileSync(settingsPath(env), readFileSync(settingsPath(env), 'utf8').replace('sync-list: [', `sync-list: [${LOCAL_KEY}, `));
	const start = async () => {
		const { out } = await ok(local, ['hook', 'claude', 'session.start'], { stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'SessionStart', source: 'startup', cwd: local }) });
		return out;
	};
	const left = /This project is on the sync list, but its memory is still in the Local home/;
	const report = await start();
	assert.match(report, left);
	assert.doesNotMatch(report, new RegExp(`The ${LOCAL} ${COMMON} p`), 'no silent fall back to the Local home');
	const problem = /problem: github\.com\/o\/quokka is on the sync list, but its memory is still in the Local home; run kalfa sync add in that repository/;
	assert.match((await ok(local, ['doctor'])).out, problem);
	assert.doesNotMatch((await ok(shared, ['doctor'])).out, problem);

	assert.match((await ok(local, ['sync', 'add'])).out, /^github\.com\/o\/quokka is on the sync list\. From the Local home/);
	await ok(local, ['sync', 'add', '--yes']);
	assert.doesNotMatch(await start(), left);
	assert.ok(!allLayers(localHome).some((layer) => layer.label === LOCAL_KEY));
});

test('kalfa sync add that stopped between its two commits is finished by the same command', async () => {
	const world = await filled();
	const { env, ok, local, sharedHome, localHome } = world;
	await endThread(world);
	const head = git(localHome, 'rev-parse', 'HEAD');
	await ok(local, ['sync', 'add', '--yes']);
	// As if the process had ended before the Local home's commit.
	git(localHome, 'reset', '-q', '--hard', head);
	const imported = git(sharedHome, 'rev-parse', 'HEAD^{tree}');
	assert.match((await ok(local, ['doctor'])).out, /problem: github\.com\/o\/quokka is on the sync list, but its memory is still in the Local home/);
	await ok(local, ['sync', 'add', '--yes']);
	assert.equal(git(sharedHome, 'rev-parse', 'HEAD^{tree}'), imported, 'the Shared home has the same files');
	assert.ok(!existsSync(projectLayerOfKey(localHome, LOCAL_KEY).dir));
	assert.deepEqual(loadSettings(env)['sync-list'], [`github.com/o/${SHARED}*`, LOCAL_KEY], 'the key is on the list once');
});

test('kalfa sync add refuses, and moves nothing, where it cannot be safe: no list, an exclude, another text in the Shared home, a home that takes no write', async () => {
	const one = machine('');
	assert.match((await one.kalfa(one.local, ['sync', 'add', '--yes'])).err, /this machine has no sync list, so it has one Memory home and shares nothing/);
	assert.equal(loadSettings(one.env)['sync-list'], undefined);

	const world = await filled();
	const { env, kalfa, local, outside, sharedHome, localHome } = world;
	await endThread(world);
	const original = readFileSync(settingsPath(env), 'utf8');
	const refuses = async (why: RegExp) => {
		const before = [readFileSync(settingsPath(env), 'utf8'), ...[sharedHome, localHome].map(stateOf)];
		const { code, err } = await kalfa(local, ['sync', 'add', '--yes']);
		assert.equal(code, 1);
		assert.match(err, why);
		assert.deepEqual([readFileSync(settingsPath(env), 'utf8'), ...[sharedHome, localHome].map(stateOf)], before);
	};
	writeFileSync(settingsPath(env), original.replace('sync-list: [', `sync-list: ['!${LOCAL_KEY}', `));
	await refuses(/the sync list keeps github\.com\/o\/quokka on this machine with '!github\.com\/o\/quokka'/);
	writeFileSync(settingsPath(env), original);

	const there = recordPath(projectLayerOfKey(sharedHome, LOCAL_KEY), `${LOCAL}-project-fact`);
	commitHome(sharedHome, { write: [{ path: there, text: 'another text\n' }] }, 'from another machine');
	await refuses(/the Shared home already holds another text of projects\/github\.com\/o\/quokka\/quokka-project-fact\.md/);
	commitHome(sharedHome, { remove: [there] }, 'gone');

	commitHome(sharedHome, { write: [{ path: registryPath(sharedHome), text: registry({ [LOCAL]: 'something-else' }) }] }, 'a clash of names');
	await refuses(/the shared registry has another Agent quokka \(github\.com\/o\/something-else\)/);
	commitHome(sharedHome, { write: [{ path: registryPath(sharedHome), text: registry({ [SHARED]: SHARED }) }] }, 'no clash');

	mkdirSync(join(sharedHome, '.git', 'rebase-merge'));
	await refuses(/nothing can be written/);
	rmSync(join(sharedHome, '.git', 'rebase-merge'), { recursive: true });
	assert.match((await kalfa(outside, ['sync', 'add'])).err, /not in a git repository/);
});

test('a machine whose list came first is told that the Shared home has no Personal layer, until it has one', async () => {
	const { env, ok, local, shared } = machine();
	const homes = twoHomes(env)!;
	const told = /the Shared home has no Personal layer yet, so the personal rules and records of this machine hold in its Local projects alone/;
	const start = async (cwd: string) => (await ok(cwd, ['hook', 'claude', 'session.start'], { stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'SessionStart', source: 'startup', cwd }) })).out;
	assert.doesNotMatch(await start(shared), told, 'no Personal layer at all');
	await ok(local, ['rule', 'add', '--layer', 'personal', '--summary', 'An old rule']);
	for (const cwd of [shared, local]) {
		assert.match(await start(cwd), told);
		assert.match((await ok(cwd, ['doctor'])).out, told);
	}
	commitHome(homes.shared, { write: [{ path: recordPath(commonPersonalLayer(env), 'rules-come'), text: 'x\n' }] }, 'the import');
	assert.doesNotMatch(await start(shared), told);
});

test('a Local project is told that its memory stays here; a Shared one in its place and a machine without a list are told nothing', async () => {
	const world = await filled();
	const start = async (w: Pick<typeof world, 'ok'>, cwd: string) => (await w.ok(cwd, ['hook', 'claude', 'session.start'], { stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'SessionStart', source: 'startup', cwd }) })).out;
	assert.match(await start(world, world.local), /This is a Local project: its memory, its Agent and its requests stay on this machine[^]*Only the Operator decides to share it \(kalfa sync add\)/);
	assert.doesNotMatch(await start(world, world.shared), /Local project|sync list|Local home/);
	assert.doesNotMatch(await start(world, world.outside), /This is a Local project/, 'a folder outside every repository has no project to share');
	const one = machine('');
	assert.doesNotMatch(await start(one, one.local), /Local project|sync/);
});

test('the lines of work that a continue word offers in a Shared project leave out those of Local projects', async () => {
	const world = await filled();
	const { ok, local, shared } = world;
	const say = async (cwd: string, session: string) => {
		const payload = (event: string, more: object) => ({ stdin: JSON.stringify({ session_id: session, hook_event_name: event, cwd, ...more }), session: { BOOSTER_SESSION_ID: session, BOOSTER_SOCKET: 'x' } });
		await ok(cwd, ['hook', 'claude', 'session.start'], payload('SessionStart', { source: 'startup' }));
		return (await ok(cwd, ['hook', 'claude', 'prompt.submit'], payload('UserPromptSubmit', { prompt: 'continue' }))).out;
	};
	const inLocal = await say(local, 'new1');
	for (const word of [SHARED, LOCAL]) assert.match(inLocal, new RegExp(`Task ${word}-task`));
	const inShared = await say(shared, 'new2');
	assert.match(inShared, new RegExp(`Task ${SHARED}-task`));
	assert.doesNotMatch(inShared, new RegExp(LOCAL));
	// A session that worked on a Local Task elsewhere does not go on with it in a Shared project.
	const moved = await say(shared, `${LOCAL}-main`);
	assert.doesNotMatch(moved.replaceAll(`${LOCAL}-main`, ''), new RegExp(LOCAL));
});

test('a KalfaError is what a wrong place gives, never a stack', async () => {
	const { env } = await filled();
	appendFileSync(settingsPath(env), 'no-such-setting: 1\n');
	assert.throws(() => placeOf(env, undefined), KalfaError);
});
