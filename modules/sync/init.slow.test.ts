// `kalfa sync init` (ADR 0004): the first machine makes the Shared home from its
// one home, another one takes it from the remote. No commit of the remote holds
// a word of a Local project or of the old history, and a kalfa that was killed
// at any step leaves a machine that reads all its memory and that the same
// command brings to the same end.
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readRegistry } from '../../src/core/agents.ts';
import { homeLinePath, homeLockPath } from '../../src/core/memory/home-lock.ts';
import { commitHome, projectLayerOfKey, recordPath } from '../../src/core/memory/home.ts';
import { homesWith, memoryHome, twoHomes } from '../../src/core/memory/homes.ts';
import { copyToShared, planShare, removeFromLocal } from '../../src/core/memory/share.ts';
import { loadSettings, settingsPath } from '../../src/core/settings.ts';
import { filledOneHome, LOCAL, type Machine, machine, SHARED } from '../../test/homes-fixtures.ts';
import { factLines, tempDir } from '../../test/helpers.ts';
import { putOldRecord } from '../../test/task-fixtures.ts';
import { githubToken } from './made-up-secrets.ts';
import { importHome } from './init.ts';
import { REMOTE_REF } from './remote-home.ts';
import { filesOf, git, recordText } from './sync-fixtures.ts';

const LIST = `github.com/o/${SHARED}*`;
const bareRemote = (): string => {
	const bare = join(tempDir(), 'remote.git');
	git(tempDir(), 'init', '-q', '--bare', bare);
	return bare;
};
const initArgs = (remote: string, ...more: string[]) => ['sync', 'init', '--remote', remote, '--share', LIST, ...more];
const homesOf = (world: Machine) => homesWith(world.env, [LIST]);

/** Every byte of every object a repository holds that a clone of it would get. */
const everything = (repo: string): string => git(repo, 'log', '--all', '-p', '--format=%H %an %s %b') + git(repo, 'for-each-ref');
const tree = (repo: string): string[] => git(repo, 'ls-tree', '-r', '--name-only', 'memory').split('\n');
/** All a command could change on a machine: its settings and its homes, with their commits. */
const stateOf = ({ home }: Machine) => filesOf(home);

const SHARED_FILES = [
	'agents.yaml',
	'format.yaml',
	'personal/personal-fact-2.md',
	'personal/personal-fact.md',
	'personal/rules/personal-rule.md',
	`projects/github.com/o/${SHARED}/deferred/${SHARED}-item.md`,
	`projects/github.com/o/${SHARED}/${SHARED}-fact.md`,
	`projects/github.com/o/${SHARED}/rules/${SHARED}-rule.md`,
	`requests/a-request-of-${SHARED}.yaml`,
].sort();

/** What holds on the first machine and at the remote after `init`, however it got there. */
function assertStarted(world: Machine, bare: string): void {
	const { shared, local } = homesOf(world);
	assert.deepEqual(tree(bare).sort(), SHARED_FILES);
	assert.doesNotMatch(everything(bare), new RegExp(LOCAL), 'no commit of the remote holds anything of a Local project');
	assert.equal(git(bare, 'rev-list', '--count', 'memory'), '1', 'none of the old history');
	assert.equal(git(shared, 'rev-parse', 'HEAD'), git(bare, 'rev-parse', 'memory'));
	const here = Object.keys(filesOf(local));
	assert.deepEqual(here, ['agents.yaml', 'format.yaml', `projects/github.com/o/${LOCAL}/${LOCAL}-fact.md`, `projects/github.com/o/${LOCAL}/deferred/${LOCAL}-item.md`, `projects/github.com/o/${LOCAL}/rules/${LOCAL}-rule.md`, `requests/a-request-of-${LOCAL}.yaml`].sort());
	assert.ok(!existsSync(join(local, 'personal')), 'no empty folder stays, which would count as a layer');
	assert.deepEqual([shared, local].map((home) => readRegistry(home).map(({ name }) => name)), [[SHARED, `${SHARED}-two`], [LOCAL, `${LOCAL}-two`]]);
	assert.deepEqual([shared, local].map((home) => git(home, 'status', '--porcelain')), ['', '']);
	const settings = loadSettings(world.env);
	assert.deepEqual([settings['sync-list'], settings.modules, settings.settings?.sync], [[LIST], ['memory', 'plans', 'agents', 'herdr', 'sync'], { remote: bare, 'idle-minutes': 0 }]);
	assert.match(readFileSync(settingsPath(world.env), 'utf8'), /^# the Operator's own line\n/);
	assert.deepEqual(readdirSync(`${shared}.sync`).sort(), ['lock', 'machine', 'machine.json', 'sent.git', 'state.json', 'typed']);
}

test('on the first machine init shows what leaves it and changes nothing; with --yes the remote gets one commit with the Personal layer and the listed projects', async () => {
	const world = await filledOneHome();
	const bare = bareRemote();
	const before = stateOf(world);
	const look = await world.ok(world.outside, initArgs(bare));
	assert.deepEqual(stateOf(world), before);
	assert.equal(git(bare, 'for-each-ref'), '');
	assert.doesNotMatch(look.out, /Cards and topics/, 'no project here has one');
	for (const line of [
		'This machine is the first. From its Memory home to a new Shared one:',
		'  the Personal layer: records 2, rules 1',
		'    record personal-fact-2: The personal fact, as it is now',
		'    rule personal-rule: A rule for every project',
		`  github.com/o/${SHARED}: deferred 1, records 1, rules 1`,
		`  Agents: ${SHARED}, ${SHARED}-two`,
		'  1 request thread',
		`2 projects stay on this machine: github.com/o/${LOCAL}, github.com/o/${LOCAL}-two`,
		'The secret scan found nothing in it',
	]) assert.ok(look.out.split('\n').includes(line), `${line}\n---\n${look.out}`);
	const command = look.out.split('\n').at(-1)!.trim();
	assert.equal(command, `kalfa sync init --remote ${bare} --share '${LIST}' --yes`);
	assert.doesNotMatch((await world.ok(world.shared, initArgs(bare))).out, new RegExp(LOCAL), 'a session in a Shared project hears of no Local one');

	const done = await world.ok(world.outside, initArgs(bare, '--yes'));
	assert.match(done.out, /The Shared home is in step: 1 commit went to the remote\nNow run kalfa setup install: /);
	assertStarted(world, bare);
	assert.equal(git(homesOf(world).local, 'log', '-1', '--format=%s'), 'moved to the Shared home: the Personal layer and 1 project');
	assert.match((await world.ok(world.shared, ['memory', 'show', `${SHARED}-fact`])).out, new RegExp(`add fact ${SHARED}-fact`), 'the history goes on before the move');
	assert.match((await world.ok(world.shared, ['rules', 'list'])).out, /personal-rule/);
	const doctor = factLines((await world.kalfa(world.outside, ['setup', 'doctor'])).out);
	assert.match(doctor, /^machine settings: .*Modules: .*sync$/m);
	assert.doesNotMatch(doctor, /unknown Module/);
	assert.doesNotMatch(doctor.slice(doctor.indexOf('\nsync:')), /problem: /, 'nothing is wrong with the homes, the Agents and the rules');

	assert.match((await world.ok(world.outside, initArgs(bare))).out, /This machine is set up for .*To sync now: kalfa sync now$/m);
	await world.ok(world.outside, initArgs(bare, '--yes'));
	assertStarted(world, bare);
});

test('init without options says what it needs, with the known owners and how to make a key, and refuses --yes', async () => {
	const world = await filledOneHome();
	const before = stateOf(world);
	const { out } = await world.ok(world.outside, ['sync', 'init']);
	assert.match(out, /--remote <url>: the private repository for the Shared home/);
	assert.match(out, /ssh-keygen -t ed25519 -N '' -C kalfa-memory -f \S+\/\.ssh\/kalfa-memory$/m);
	assert.match(out, new RegExp(`--share 'github.com/o/\\*' {3}${SHARED}, ${SHARED}-two, ${LOCAL}, ${LOCAL}-two`));
	const refused = await world.kalfa(world.outside, ['sync', 'init', '--yes']);
	assert.equal(refused.code, 1);
	assert.match(refused.err, /nothing was changed\. Still missing:/);
	const noKey = await world.ok(world.outside, ['sync', 'init', '--remote', 'git@git.test:o/memory.git', '--key', join(world.root, 'no-key'), '--share', LIST]);
	assert.match(noKey.out, /the key \S+\/no-key, which is not there/);
	for (const args of [['--share', '/o'], ['--remote', 'https://git.test/o/r', '--share', LIST]]) assert.notEqual((await world.kalfa(world.outside, ['sync', 'init', ...args])).code, 0);
	assert.deepEqual(stateOf(world), before);
});

test('--copy-to makes the Shared home as a copy to read and changes nothing else', async () => {
	const world = await filledOneHome();
	const before = stateOf(world);
	const copy = join(world.root, 'copy');
	const { out } = await world.ok(world.outside, ['sync', 'init', '--share', LIST, '--copy-to', copy]);
	assert.match(out, /A copy of what the Shared home would hold is in \S+\/copy; nothing uses it/);
	assert.deepEqual(Object.keys(filesOf(copy)), SHARED_FILES);
	assert.doesNotMatch(everything(copy), new RegExp(LOCAL));
	assert.deepEqual(stateOf(world), before);
	assert.ok(!existsSync(homeLockPath(copy)) && !existsSync(homeLinePath(copy)));
	assert.match((await world.kalfa(world.outside, ['sync', 'init', '--share', LIST, '--copy-to', copy])).err, /is not empty/);
});

test('a secret in what would leave stops init before anything moves, and is named without its text; one in a Local project does not', async () => {
	const world = await filledOneHome();
	const bare = bareRemote();
	const [bad, fine] = [githubToken('a'), githubToken('b')];
	const write = (key: string, token: string) => commitHome(world.memory, { write: [{ path: recordPath(projectLayerOfKey(world.memory, key), 'a-key'), text: recordText('A key', token) }] }, 'a key');
	write(`github.com/o/${LOCAL}`, fine);
	assert.match((await world.ok(world.outside, initArgs(bare))).out, /The secret scan found nothing in it/);
	write(`github.com/o/${SHARED}`, bad);
	const before = stateOf(world);
	const look = await world.ok(world.outside, initArgs(bare));
	assert.match(look.out, new RegExp(`The secret scan found what must not leave this machine: projects/github.com/o/${SHARED}/a-key.md, line \\d+ \\(github\\)\\. Take the value out of the file`));
	assert.match(look.out, /kalfa sync init moves nothing before that is put right/);
	assert.doesNotMatch(look.out, /--yes/);
	const { code, err } = await world.kalfa(world.outside, initArgs(bare, '--yes'));
	assert.equal(code, 1);
	assert.match(err, /the secret scan found what must not leave this machine, so nothing was moved/);
	assert.ok(!`${err}${look.all}`.includes(bad));
	const after = stateOf(world);
	for (const path of Object.keys(after)) if (path.includes('.sync/')) delete after[path];
	assert.deepEqual(after, before);
	assert.equal(git(bare, 'for-each-ref'), '');
});

test('a file that cannot be read stops init before anything moves; a folder of a layer that kalfa does not read goes along', async () => {
	const world = await filledOneHome();
	const bare = bareRemote();
	const layer = projectLayerOfKey(world.memory, `github.com/o/${SHARED}`).dir;
	mkdirSync(join(layer, 'data', 'a-run'), { recursive: true });
	writeFileSync(join(layer, 'data', 'a-run', 'README.md'), 'No record.\n');
	writeFileSync(join(layer, 'broken.md'), 'no header\n');
	const before = stateOf(world);
	assert.match((await world.ok(world.outside, initArgs(bare))).out, /These files cannot be read: \S+\/broken\.md: a Memory record starts with/);
	assert.deepEqual(stateOf(world), before);
	assert.match((await world.kalfa(world.outside, initArgs(bare, '--yes'))).err, /cannot be read, so nothing was moved: \S+\/broken\.md: /);
	assert.equal(loadSettings(world.env)['sync-list'], undefined);
	rmSync(join(layer, 'broken.md'));
	await world.ok(world.outside, initArgs(bare, '--yes'));
	assert.ok(tree(bare).includes(`projects/github.com/o/${SHARED}/data/a-run/README.md`));
});

const oldRecord = (repo: string, id = 'feat-old') => putOldRecord(repo, { id, header: { schema: 1, goal: 'From before the move', status: 'open', started: '2026-12-01' }, sections: [] });

test('init moves nothing while the Task Records of a listed project are not in its layer, and names the repository; after their move they go along', async () => {
	const world = await filledOneHome();
	const bare = bareRemote();
	const path = oldRecord(world.shared2);
	oldRecord(world.local);
	const before = stateOf(world);
	const where = `github.com/o/${SHARED}-two, in ${world.shared2}: still in ${join(world.shared2, '.kalfa')}`;
	const { out } = await world.ok(world.outside, initArgs(bare));
	assert.ok(out.includes(`\nThe Task Records of these projects are not in the Memory home, so they would not go along:\n  ${where}\nIn each repository: kalfa planner task migrate --dry-run, then kalfa planner task migrate\nNothing was changed, and kalfa sync init moves nothing before that is put right`), out);
	const { code, err } = await world.kalfa(world.outside, initArgs(bare, '--yes'));
	assert.deepEqual([code, err.includes(`nothing was moved. The Task Records of these projects are not in the Memory home, so they would not go along: ${where}. In each`)], [1, true], err);
	assert.deepEqual(stateOf(world), before);
	assert.equal(git(bare, 'for-each-ref'), '');

	await world.ok(world.shared2, ['planner', 'task', 'migrate']);
	await world.ok(world.outside, initArgs(bare, '--yes'));
	assert.ok(!existsSync(path));
	assert.ok(tree(bare).includes(`projects/github.com/o/${SHARED}-two/tasks/feat-old.md`));
	assert.match((await world.ok(world.shared2, ['planner', 'task', 'list'])).out, /feat-old/, 'the session there reads it in the Shared home');
	assert.doesNotMatch(everything(bare), new RegExp(LOCAL));
	assert.match((await world.kalfa(world.shared2, ['planner', 'task', 'migrate', '--back'])).err, /is a Shared project now/);
});

const notesOf = (home: string) => join(projectLayerOfKey(home, `github.com/o/${SHARED}`).dir, 'notes');

test('the notes of a listed project go along, finished ones only; those of no project stay', async () => {
	const world = await filledOneHome();
	const bare = bareRemote();
	for (const dir of [notesOf(world.memory), join(world.memory, 'notes')]) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, 'n1.json'), '{}');
		writeFileSync(join(dir, '.n2.json'), '{');
	}
	const look = (await world.ok(world.outside, initArgs(bare))).out;
	assert.ok(look.includes(`\nCards and topics of booster leave this machine too:\n  github.com/o/${SHARED}: 1 file in ${notesOf(world.memory)}\nLook at them in booster before --yes. `), look);
	assert.equal(look.split('1 file in').length, 2, 'only of a project that leaves');
	await world.ok(world.outside, initArgs(bare, '--yes'));
	assert.deepEqual(tree(bare).filter((path) => path.includes('notes/')), [`projects/github.com/o/${SHARED}/notes/n1.json`]);
	const { local } = homesOf(world);
	assert.deepEqual(readdirSync(join(local, 'notes')).sort(), ['.n2.json', 'n1.json']);
	assert.deepEqual(readdirSync(notesOf(local)), ['.n2.json']);
});

test('a note that changes between its copy and the commit that takes it out of the Local home stays there; one that the Shared home had before goes', async () => {
	const world = await filledOneHome();
	const homes = homesOf(world);
	mkdirSync(notesOf(homes.local), { recursive: true });
	const note = (home: string, name: string) => join(notesOf(home), name);
	for (const name of ['still.json', 'changed.json', 'old.json']) writeFileSync(note(homes.local, name), '{"text":"first"}');
	for (const text of ['{"text":"first"}', '{"text":"newer"}']) commitHome(homes.shared, { write: [{ path: note(homes.shared, 'old.json'), text }] }, 'a note');
	const share = planShare(homes, { keys: [`github.com/o/${SHARED}`], threads: [] });
	copyToShared(homes, share, 'import');
	writeFileSync(note(homes.local, 'changed.json'), '{"text":"second"}');
	removeFromLocal(homes, share, 'a project');
	assert.deepEqual(readdirSync(notesOf(homes.local)), ['changed.json']);
	assert.equal(readFileSync(note(homes.local, 'changed.json'), 'utf8'), '{"text":"second"}');
	assert.deepEqual(Object.fromEntries(readdirSync(notesOf(homes.shared)).map((name) => [name, readFileSync(note(homes.shared, name), 'utf8')])), { 'changed.json': '{"text":"first"}', 'old.json': '{"text":"newer"}', 'still.json': '{"text":"first"}' });
});

test('a listed project with a live request to one that stays stops init with the names', async () => {
	const world = await filledOneHome();
	const before = stateOf(world);
	await world.ok(world.shared, ['agents', 'request', 'new', '--to', LOCAL, '--summary', 'Across'], { stdin: 'Please.', session: { KALFA_AGENT: SHARED, KALFA_AGENT_ROLE: 'main' } });
	assert.notDeepEqual(stateOf(world), before);
	const { code, err } = await world.kalfa(world.outside, initArgs(bareRemote(), '--yes'));
	assert.equal(code, 1);
	assert.match(err, new RegExp(`a live request thread cannot lie between a Shared and a Local project: across \\(${SHARED} → ${LOCAL}\\)`));
	assert.equal(loadSettings(world.env)['sync-list'], undefined);
});

test('a machine without any memory starts with an empty Shared home', async () => {
	const world = machine('');
	const bare = bareRemote();
	await world.ok(world.outside, initArgs(bare, '--yes'));
	assert.deepEqual(tree(bare), ['format.yaml']);
	await world.ok(world.shared, ['memory', 'add', '--type', 'fact', '--layer', 'project', '--id', 'first', '--summary', 'The first'], { stdin: 'x' });
	assert.match((await world.ok(world.shared, ['sync', 'now'])).out, /^The Shared home is in step: 1 commit went to the remote$/);
	assert.equal(tree(bare).length, 2);
});

/** Files of the machine as they were before `init` and after it, to put together what a kill in between leaves. */
async function killed(step: string): Promise<{ world: Awaited<ReturnType<typeof filledOneHome>>; bare: string }> {
	const world = await filledOneHome();
	const bare = bareRemote();
	const { shared, local } = homesOf(world);
	const settings = settingsPath(world.env);
	const kept = join(world.root, 'kept');
	mkdirSync(kept);
	cpSync(local, join(kept, 'local'), { recursive: true });
	const before = readFileSync(settings, 'utf8');
	await world.ok(world.outside, initArgs(bare, '--yes'));
	git(bare, 'update-ref', '-d', 'refs/heads/memory');
	git(shared, 'update-ref', '-d', REMOTE_REF);
	rmSync(`${shared}.sync`, { recursive: true });
	const localAsBefore = () => {
		rmSync(local, { recursive: true });
		cpSync(join(kept, 'local'), local, { recursive: true });
	};
	const list = `${before}sync-list: [${LIST}]\n`;
	const steps: Record<string, () => void> = {
		'while the new home is made': () => {
			mkdirSync(`${shared}.sync`);
			renameSync(shared, join(`${shared}.sync`, 'new'));
			rmSync(join(`${shared}.sync`, 'new', 'agents.yaml'));
			writeFileSync(settings, before);
			localAsBefore();
		},
		'before the list is written': () => {
			writeFileSync(settings, before);
			localAsBefore();
		},
		'before the Local home is changed': () => {
			writeFileSync(settings, list);
			localAsBefore();
		},
		'before the commit of the Local home': () => {
			writeFileSync(settings, list);
			git(local, 'update-ref', 'HEAD', 'HEAD~1');
		},
		'before the remote is written': () => writeFileSync(settings, list),
		'before the push': () => undefined,
	};
	steps[step]!();
	return { world, bare };
}

for (const step of ['while the new home is made', 'before the list is written', 'before the Local home is changed', 'before the commit of the Local home', 'before the remote is written', 'before the push']) {
	test(`an init that is killed ${step} leaves every record readable, and the same command ends as if it had not been`, async () => {
		const { world, bare } = await killed(step);
		const list = (await world.ok(world.shared, ['memory', 'list', '--status', 'all'])).out;
		for (const id of ['personal-fact-2', `${SHARED}-fact`]) assert.ok(list.includes(id), `${id} in\n${list}`);
		assert.match((await world.ok(world.shared, ['rules', 'list'])).out, /personal-rule/);
		const look = await world.ok(world.outside, initArgs(bare));
		assert.match(look.out, /kalfa sync init .*--yes|kalfa sync now$/m);
		await world.ok(world.outside, initArgs(bare, '--yes'));
		const { shared } = homesOf(world);
		const aside = readdirSync(join(shared, '..')).filter((name) => name.includes('.unused-'));
		assert.equal(aside.length, step === 'before the list is written' ? 1 : 0, 'a home that no list names is kept, not removed');
		if (git(homesOf(world).local, 'log', '-1', '--format=%s') === 'hand edits') assert.equal(step, 'before the commit of the Local home');
		assertStarted(world, bare);
	});
}

test('a Shared home that is not in use and changed meanwhile, and a record that changed after the import stopped, are both kept', async () => {
	const { world, bare } = await killed('before the Local home is changed');
	await world.ok(world.shared, ['memory', 'supersede', `${SHARED}-fact`, '--id', 'newer', '--summary', 'A newer fact'], { stdin: 'x' });
	await world.ok(world.local, ['memory', 'add', '--type', 'fact', '--layer', 'personal', '--id', 'stays-here', '--summary', 'A personal fact of this machine'], { stdin: 'x' });
	await world.ok(world.outside, initArgs(bare, '--yes'));
	const { local } = homesOf(world);
	assert.ok(tree(bare).includes(`projects/github.com/o/${SHARED}/newer.md`));
	assert.match(git(bare, 'show', `memory:projects/github.com/o/${SHARED}/${SHARED}-fact.md`), /superseded-by: newer/, 'the older text of the Local home does not come back');
	assert.ok(!tree(bare).includes('personal/stays-here.md'));
	assert.deepEqual(readdirSync(join(local, 'personal')), ['stays-here.md']);
});

test('what a session writes while init scans the new home goes along: the import starts again', async () => {
	const world = await filledOneHome();
	const homes = homesOf(world);
	const path = recordPath(projectLayerOfKey(world.memory, `github.com/o/${SHARED}`), 'meanwhile');
	let looks = 0;
	const threadsOf = () => {
		// It runs at the first wait, which is the scan.
		if (!looks++) queueMicrotask(() => commitHome(world.memory, { write: [{ path, text: recordText('Meanwhile') }] }, 'meanwhile'));
		return [];
	};
	await importHome(world.env, homes, threadsOf);
	assert.equal(looks, 2);
	assert.ok(!existsSync(path));
	assert.equal(readFileSync(recordPath(projectLayerOfKey(homes.shared, `github.com/o/${SHARED}`), 'meanwhile'), 'utf8'), recordText('Meanwhile'));
});

test('a text that was only fetched into the Shared home is not taken for one that it has', async () => {
	const world = await filledOneHome();
	const homes = homesOf(world);
	commitHome(homes.shared, {}, 'a beginning');
	git(homes.shared, 'fetch', '-q', world.memory, 'HEAD:refs/kalfa/other');
	const share = planShare(homes, { keys: [`github.com/o/${SHARED}`], personal: true, threads: [] });
	assert.equal(share.known.size, 0);
	assert.equal(share.layers.length, 2);
});

async function secondMachine(bare: string, fill = filledOneHome) {
	const world = await fill();
	return { world, args: initArgs(bare, '--yes') };
}

async function firstMachine(): Promise<{ bare: string; one: Machine }> {
	const one = await filledOneHome();
	const bare = bareRemote();
	await one.ok(one.outside, initArgs(bare, '--yes'));
	return { bare, one };
}

test('a second machine takes the Shared home of the remote; its own home stays whole as the Local one, and nothing of it reaches the remote', async () => {
	const { bare, one } = await firstMachine();
	await one.ok(one.shared, ['memory', 'add', '--type', 'fact', '--layer', 'personal', '--id', 'from-one', '--summary', 'A fact of the first machine'], { stdin: 'x' });
	await one.ok(one.shared, ['sync', 'now']);
	const remote = everything(bare);

	const { world, args } = await secondMachine(bare);
	await world.ok(world.shared, ['memory', 'add', '--type', 'fact', '--layer', 'project', '--id', 'only-on-two', '--summary', 'A fact of the second machine'], { stdin: 'x' });
	await world.ok(world.shared, ['memory', 'close', `${SHARED}-fact`, 'it ended here']);
	const before = filesOf(world.memory);
	const all = stateOf(world);
	const look = await world.ok(world.outside, args.slice(0, -1));
	assert.match(look.out, /The remote has the Shared home of another machine\. It becomes the Shared home here/);
	assert.match(look.out, /The Memory home of this machine stays whole as its Local home, with its own Personal layer/);
	assert.match(look.out, new RegExp(`2 projects on the list have memory in the Local home.*kalfa sync add in each repository: github.com/o/${SHARED}, github.com/o/${SHARED}-two$`, 'm'));
	const after = stateOf(world);
	for (const path of Object.keys(after)) if (path.includes('memory-shared.sync/')) delete after[path];
	assert.deepEqual(after, all);

	await world.ok(world.outside, args);
	assert.deepEqual(filesOf(world.memory), before);
	assert.equal(everything(bare), remote);
	const { shared } = homesOf(world);
	assert.equal(git(shared, 'rev-parse', 'HEAD'), git(bare, 'rev-parse', 'memory'));
	assert.equal(git(shared, 'status', '--porcelain'), '');
	assert.match((await world.ok(world.shared, ['memory', 'list'])).out, /from-one/);
	assert.match((await world.ok(world.local, ['memory', 'list'])).out, /local personal · [^]*personal-fact-2/, 'its own Personal layer holds in its Local projects');

	const added = await world.kalfa(world.shared, ['sync', 'add', '--yes']);
	assert.equal(added.code, 1, 'a file that both machines have with another text is joined by hand');
	assert.match(added.err, new RegExp(`the Shared home already holds another text of projects/github.com/o/${SHARED}/${SHARED}-fact.md; join the two texts by hand`));
	assert.deepEqual(filesOf(world.memory), before);
});

test('on a second machine init names the repositories whose Task Records are not in the home, and they move into the Shared one later', async () => {
	const { bare } = await firstMachine();
	const { world, args } = await secondMachine(bare);
	oldRecord(world.shared2);
	const says = new RegExp(`^The Task Records of these projects are not in the Memory home, so they stay on this machine until they move there\\. In each repository: kalfa planner task migrate --dry-run, then kalfa planner task migrate\n  github\\.com/o/${SHARED}-two, in `, 'm');
	assert.match((await world.ok(world.outside, args.slice(0, -1))).out, says);
	assert.match((await world.ok(world.outside, args)).out, says);
	assert.match((await world.ok(world.shared2, ['planner', 'task', 'list'])).out, /feat-old/, 'it goes on in its old place');
	await world.ok(world.shared2, ['planner', 'task', 'migrate']);
	await world.ok(world.shared2, ['sync', 'now']);
	assert.ok(tree(bare).includes(`projects/github.com/o/${SHARED}-two/tasks/feat-old.md`));
});

test('a listed project that only the second machine knows comes over with kalfa sync add, and goes to the first', async () => {
	const { bare, one } = await firstMachine();
	const { world, args } = await secondMachine(bare, async () => ({ ...machine(''), memory: '' }));
	await world.ok(world.shared2, ['memory', 'add', '--type', 'fact', '--layer', 'project', '--id', 'only-on-two', '--summary', 'A fact of the second machine'], { stdin: 'x' });
	await world.ok(world.outside, args);
	await world.ok(world.shared2, ['sync', 'add', '--yes']);
	assert.match((await world.ok(world.shared2, ['sync', 'now'])).out, /went to the remote/);
	await one.ok(one.shared, ['sync', 'now']);
	assert.match((await one.ok(one.shared2, ['memory', 'list'])).out, /only-on-two/);
});

test('a second machine whose init was killed before its settings were written starts again', async () => {
	const { bare } = await firstMachine();
	const { world, args } = await secondMachine(bare);
	const { shared } = homesOf(world);
	git(world.root, 'clone', '-q', '--branch', 'memory', bare, shared);
	mkdirSync(join(`${shared}.sync`, 'new'), { recursive: true });
	assert.match((await world.ok(world.shared, ['memory', 'list'])).out, new RegExp(`${SHARED}-fact`));
	await world.ok(world.outside, args);
	assert.equal(git(shared, 'rev-parse', 'HEAD'), git(bare, 'rev-parse', 'memory'));
	assert.equal(readdirSync(join(shared, '..')).filter((name) => name.includes('.unused-')).length, 1);
});

test('a machine whose sync list was written by hand brings its Personal layer along, and one with a Shared home of its own is not joined to another', async () => {
	const world = await filledOneHome();
	const bare = bareRemote();
	writeFileSync(settingsPath(world.env), `${readFileSync(settingsPath(world.env), 'utf8')}sync-list: [${LIST}]\n`);
	await world.ok(world.shared, ['sync', 'add', '--yes']);
	assert.match((await world.ok(world.outside, initArgs(bare))).out, /Still to move from the Local home to the Shared one:\n {2}the Personal layer: records 2, rules 1/);
	const other = await firstMachine();
	const refused = await world.kalfa(world.outside, initArgs(other.bare, '--yes'));
	assert.equal(refused.code, 1);
	assert.match(refused.err, /nothing joins the two/);
	assert.equal(loadSettings(world.env).settings?.sync, undefined);
	await world.ok(world.outside, initArgs(bare, '--yes'));
	assert.deepEqual(tree(bare).sort(), SHARED_FILES);
	assert.doesNotMatch(everything(bare), new RegExp(LOCAL));
});

test('a remote that is not private, holds something else, cannot be read or has a home that this kalfa cannot use stops init before anything changes', async () => {
	const world = await filledOneHome();
	const bare = bareRemote();
	const before = stateOf(world);
	const refuses = async (why: RegExp, remote = bare) => {
		const { code, err } = await world.kalfa(world.outside, initArgs(remote, '--yes'));
		assert.equal(code, 1);
		assert.match(err, why);
		const after = stateOf(world);
		for (const path of Object.keys(after)) if (path.includes('memory-shared.sync/')) delete after[path];
		assert.deepEqual(after, before);
	};
	await refuses(/the remote cannot be read, so nothing was changed/, join(world.root, 'nowhere.git'));
	const blob = git(world.memory, 'rev-parse', 'HEAD');
	git(bare, 'fetch', '-q', world.memory, 'HEAD:refs/heads/main');
	assert.equal(git(bare, 'rev-parse', 'main'), blob);
	await refuses(/the remote holds something else: it has the branches main and none named memory/);
	git(bare, 'update-ref', '-d', 'refs/heads/main');

	const other = join(world.root, 'other');
	git(world.root, 'init', '-q', other);
	const commit = (path: string, text: string) => {
		mkdirSync(join(other, path, '..'), { recursive: true });
		writeFileSync(join(other, path), text);
		git(other, 'add', path);
		git(other, 'commit', '-q', '-m', 'x');
		git(other, 'push', '-q', '-f', bare, 'HEAD:refs/heads/memory');
	};
	commit('personal/broken.md', 'no header\n');
	await refuses(/the Shared home on the remote has files that cannot be read[^]*personal\/broken\.md/);
	commit('format.yaml', 'format: 99\n');
	await refuses(/the Shared home on the remote: its format 99 is newer than this kalfa knows/);
});

test('the home of the first machine is private to its user wherever it was made, and the settings stay a link', async () => {
	const world = await filledOneHome();
	const bare = bareRemote();
	const settings = settingsPath(world.env);
	const real = join(world.root, 'dotfiles.yaml');
	cpSync(settings, real);
	rmSync(settings);
	const { symlinkSync, lstatSync, statSync } = await import('node:fs');
	symlinkSync(real, settings);
	chmodSync(real, 0o600);
	await world.ok(world.outside, initArgs(bare, '--yes'));
	assert.ok(lstatSync(settings).isSymbolicLink());
	assert.equal(statSync(real).mode & 0o777, 0o600);
	assert.ok(twoHomes(world.env));
	assert.equal(memoryHome(world.env), world.memory);
});
