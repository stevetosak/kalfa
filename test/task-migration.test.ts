// `kalfa planner task migrate` and its way back, over a repository with a record of
// each kind, through the command itself.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { readThread, writeThread } from '../modules/agents/threads.ts';
import { adapters } from '../src/adapters/index.ts';
import { doctorCommand } from '../src/cli/commands/doctor.ts';
import { main } from '../src/cli/main.ts';
import { registryPath } from '../src/core/agents.ts';
import { filesBelow } from '../src/core/files-below.ts';
import { commitHome, projectKey, projectLayerOfKey } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { moduleDirs } from '../src/core/module-dirs.ts';
import { renderRecord, type TaskHeader, type TaskRecord } from '../src/core/task-record.ts';
import { readPlace, readRecord, removePlace } from '../src/core/task-store.ts';
import { setTime, timeOf } from '../src/core/whole-file.ts';
import { captureIo, factLines, gitRepo, machineNamed } from './helpers.ts';
import { cloned, git } from './space-fixtures.ts';
import { oldPlace, putOldRecord } from './task-fixtures.ts';

const BIN = fileURLToPath(new URL('../src/cli/bin.ts', import.meta.url));
const KEY = 'github.com/o/app';
const THREAD = 'a-request';
const CHECKPOINT = '20261201T100000Z-auto.md';

const record = (id: string, header: Partial<TaskHeader> = {}): Omit<TaskRecord, 'path'> => ({
	id,
	header: { schema: 1, goal: `The goal of ${id}`, branch: id.replace('-', '/'), status: 'open', started: '2026-12-01', ...header },
	sections: [{ title: 'One', closedAt: '2026-12-01T09:00:00.000Z', parts: new Map([['Done', 'x'], ['Next', 'go on']]) }],
});
const CLOSED = { status: 'closed', closed: '2026-12-02' } as const;

/** A machine and a repository from before the move: open and closed records, the copies of closed ones in the layer, Checkpoints, Active days and a request thread. */
function world() {
	const env = machineNamed('desk');
	const { main: root } = cloned();
	git(root, 'remote', 'set-url', 'origin', `git@github.com:o/app.git`);
	const lib = gitRepo({ 'kalfa.yaml': 'schema: 1\n' });
	git(lib, 'remote', 'add', 'origin', 'git@github.com:o/lib.git');
	putOldRecord(lib, record('feat-lib', CLOSED));
	const home = memoryHome(env);
	const layer = projectLayerOfKey(home, KEY);

	const at = (path: string, time: string) => utimesSync(path, new Date(time), new Date(time));
	const session = (id: string) => ({ host: 'booster' as const, id });
	at(putOldRecord(root, record('feat-open', { starter: session('s1') })), '2026-12-03T10:00:00.123Z');
	at(putOldRecord(root, record('whole', { branch: undefined, session: session('s2'), starter: { ...session('s1'), machine: 'lap' }, parts: [{ task: 'feat-open', repo: root }, { task: 'feat-lib', repo: lib }, { task: 'feat-gone', repo: '/gone/repo' }, { thread: THREAD }] })), '2026-12-03T11:00:00.456Z');
	at(putOldRecord(root, record('feat-closed', { ...CLOSED, goal: 'The goal, put right', reconciled: '2026-12-03' })), '2026-12-03T12:00:00.789Z');
	at(putOldRecord(root, record('feat-same', { ...CLOSED, reconciled: '2026-12-02' })), '2026-12-02T12:00:00.000Z');
	const private_ = (file: string, text: string, time: string) => {
		const path = oldPlace(root, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
		at(path, time);
	};
	private_(`checkpoints/feat-open/${CHECKPOINT}`, `---\ntask: feat-open\ntrigger: auto\nat: 2026-12-01T10:00:00.000Z\n---\n\nWhere it stood.\n`, '2026-12-01T10:00:00.000Z');
	private_('active-days', '2026-12-02\n2026-12-01\n2026-12-01\n', '2026-12-02T08:00:00.000Z');
	private_('tasks/notes.txt', 'no record\n', '2026-12-02T08:00:00.000Z');
	for (const picture of ['1.png', '2.png']) private_(`tasks/pictures/${picture}`, 'a picture', '2026-12-02T08:00:00.000Z');
	private_('events', 'session.start\n', '2026-12-02T08:00:00.000Z');

	commitHome(home, {
		write: [
			{ path: registryPath(home), text: `schema: 1\nagents:\n  app:\n    store: ${KEY}\n  lib:\n    store: github.com/o/lib\n  other:\n    store: github.com/o/other\n` },
			{ path: join(layer.dir, 'tasks/feat-closed.md'), text: renderRecord(record('feat-closed', CLOSED)) },
			{ path: join(layer.dir, 'tasks/feat-same.md'), text: renderRecord(record('feat-same', CLOSED)) },
			{ path: join(layer.dir, 'tasks/feat-left.md'), text: renderRecord(record('feat-left', { ...CLOSED, reconciled: '2026-12-02' })) },
			{ path: join(layer.dir, `checkpoints/feat-left/${CHECKPOINT}`), text: 'where it stood\n' },
			{ path: join(layer.dir, 'a-fact.md'), text: '---\nschema: 1\ntype: fact\nstatus: active\nsummary: A fact.\ncreated: 2026-12-01\nconfirmed: 2026-12-01\n---\n' },
		],
	}, 'before the move');
	for (const [id, from, to] of [[THREAD, 'app', 'lib'], ['of-others', 'lib', 'other']] as const) {
		writeThread({ id, home, summary: 'A request', from: { agent: from, session: session('s1') }, to, status: 'taken', hops: 1, taker: session('s3'), sessions: { receiver: session('s3') }, created: '2026-12-01T10:00:00.000Z', messages: [{ verb: 'request', by: from, at: '2026-12-01T10:00:00.000Z', text: 'Please.' }] }, `thread ${id}`);
	}
	return { env, root, lib, home, layer };
}

/** What is not of the records stays in the old place. */
const OTHERS = ['events', 'tasks/notes.txt', 'tasks/pictures/1.png', 'tasks/pictures/2.png'];

type World = ReturnType<typeof world>;

async function kalfa({ root, env }: Pick<World, 'root' | 'env'>, args: string[], stdin = '') {
	const io = captureIo(root, env, stdin);
	const code = await main(args, io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}
async function ok(on: Pick<World, 'root' | 'env'>, args: string[], stdin?: string): Promise<string> {
	const { code, out, err } = await kalfa(on, args, stdin);
	assert.equal(code, 0, `${args.join(' ')}: ${out}\n${err}`);
	return out;
}
const migrate = (on: Pick<World, 'root' | 'env'>, ...flags: string[]) => ok(on, ['task', 'migrate', ...flags]);

/** Every file below a folder with its text, and with its time where that counts. */
const filesOf = (dir: string, times = false) => Object.fromEntries(filesBelow(dir).filter((file) => !file.startsWith('.git/')).map((file) => [file, `${times ? `${statSync(join(dir, file)).mtimeMs}\n` : ''}${readFileSync(join(dir, file), 'utf8')}`]));
const stateOf = ({ root, home }: World) => ({ checkout: filesOf(oldPlace(root), true), home: filesOf(home) });
const clean = (home: string) => execFileSync('git', ['-C', home, 'status', '--porcelain'], { encoding: 'utf8' });

/** What the commands say of the records, without the places and the new fields. */
async function outputs(on: World): Promise<unknown> {
	const { tasks } = JSON.parse(await ok(on, ['task', 'list', '--json']));
	const said = [];
	for (const id of ['feat-open', 'whole', 'feat-closed']) said.push(await ok(on, ['task', 'show', '--handoff', '--task', id]));
	said.push(await ok(on, ['task', 'list']), await ok(on, ['recap']));
	const places = [oldPlace(on.root), on.layer.dir];
	const plain = (text: string) => places.reduce((all, place) => all.replaceAll(place, '<place>'), text).replaceAll(' on desk', '').replaceAll(on.lib, 'github.com/o/lib');
	return { tasks: tasks.map(({ record: _, ...task }: { record: string }) => JSON.parse(JSON.stringify(task).replaceAll(',"machine":"desk"', ''))), said: said.map(plain) };
}

test('the dry run shows each file with its changes and writes nothing', async () => {
	const on = world();
	const before = stateOf(on);
	const out = await migrate(on, '--dry-run');
	assert.deepEqual(out.split('\n'), [
		`4 Task Records and 1 Checkpoint of ${on.root} go to ${on.layer.dir}:`,
		'  tasks/feat-closed.md: closed; its copy in the Memory home has another text, and this one is taken',
		'  tasks/feat-open.md: open; its starter s1 is on desk',
		'  tasks/feat-same.md: closed',
		'  tasks/whole.md: open; its session s2 is on desk; part feat-open is in this repository; part feat-lib is in github.com/o/lib; part feat-gone keeps its folder /gone/repo, where no repository is',
		`  checkpoints/feat-open/${CHECKPOINT}`,
		'  active-days: 2 days, to active-days/desk',
		'  tasks/notes.txt stays: it is no Task Record and no Checkpoint',
		'  tasks/pictures/ keeps 2 other files, from 1.png: they are no Task Records and no Checkpoints',
		'  in the Memory home, tasks/feat-left.md: the copy of a closed Task that left this repository, to archive/tasks/',
		`  in the Memory home, request thread ${THREAD}: 3 sessions are on desk`,
		'Nothing is changed yet. To move them, with a backup that stays: kalfa planner task migrate',
	]);
	assert.deepEqual(stateOf(on), before);
	assert.equal(readPlace(on.env, on.root), undefined);
});

test('the move: every file in the layer, the new fields, the old place empty, and the same outputs as before', async () => {
	const on = world();
	const { env, root, lib, home, layer } = on;
	const before = await outputs(on);
	const out = await migrate(on);
	assert.match(out, /^Moved 4 Task Records and 1 Checkpoint of /);
	assert.deepEqual(filesBelow(oldPlace(root)), OTHERS);
	assert.deepEqual(filesBelow(layer.dir), [
		'a-fact.md',
		'active-days/desk',
		`archive/checkpoints/feat-left/${CHECKPOINT}`,
		'archive/tasks/feat-left.md',
		`checkpoints/feat-open/${CHECKPOINT}`,
		'tasks/feat-closed.md',
		'tasks/feat-open.md',
		'tasks/feat-same.md',
		'tasks/whole.md',
	]);
	assert.equal(readFileSync(join(layer.dir, 'active-days/desk'), 'utf8'), '2026-12-01\n2026-12-02\n');
	const header = (id: string) => readRecord(root, id, env)!.header;
	assert.deepEqual([header('feat-open').updated, header('feat-open').starter], ['2026-12-03T10:00:00.123Z', { host: 'booster', id: 's1', machine: 'desk' }]);
	assert.equal(header('feat-closed').goal, 'The goal, put right', 'the one of the repository is taken');
	const whole = header('whole');
	assert.deepEqual(whole.parts, [{ task: 'feat-open' }, { task: 'feat-lib', project: 'github.com/o/lib', repo: lib }, { task: 'feat-gone', repo: '/gone/repo' }, { thread: THREAD }]);
	assert.deepEqual([whole.session?.machine, whole.starter?.machine], ['desk', 'lap'], 'a name with a machine keeps it');
	const thread = readThread([home], THREAD);
	assert.deepEqual([thread.from.session?.machine, thread.taker?.machine, thread.sessions?.receiver?.machine], ['desk', 'desk', 'desk']);
	assert.equal(readThread([home], 'of-others').taker?.machine, undefined, "another repository's thread waits for its move");
	assert.equal(clean(home), '');
	assert.deepEqual(await outputs(on), before);
	await migrate({ root: lib, env });
	assert.deepEqual(await outputs(on), before, 'the part is found in the layer of its project once that has moved');

	const again = stateOf(on);
	assert.match(await migrate(on), /^The Task Records of github\.com\/o\/app are in the Memory home since /);
	assert.deepEqual(stateOf(on), again, 'a second run changes nothing');
});

test('the way back gives every file as it was, byte for byte, with its time', async () => {
	const on = world();
	const before = stateOf(on);
	await migrate(on);
	assert.match(await migrate(on, '--back', '--dry-run'), /\n6 files, each as before the move\nNothing is changed yet/);
	assert.ok(readPlace(on.env, on.root));
	assert.match(await migrate(on, '--back'), /^Back in .*:\n6 files, each as before the move\nThe backup stays: /);
	assert.deepEqual(stateOf(on), before);
	assert.equal(readPlace(on.env, on.root), undefined);
	assert.equal(clean(on.home), '');
	assert.match((await kalfa(on, ['task', 'migrate', '--back'])).err, /no move of the Task Records of .* to take back/);

	await migrate(on);
	await migrate(on, '--back');
	assert.deepEqual(stateOf(on), before, 'and once more, with a backup of its own');
	const backups = join(on.env.HOME, '.local/share/kalfa/task-backups');
	assert.equal(readdirSync(join(backups, readdirSync(backups)[0]!)).length, 2);
});

test('the way back takes along what was written since the move', async () => {
	const on = world();
	const { root, env, layer } = on;
	const before = stateOf(on);
	await migrate(on);
	await ok(on, ['section', 'close', 'Two', '--task', 'feat-open'], '**Done:** more\n**Decisions:** none\n');
	await ok(on, ['task', 'start', 'A new goal', '--done-when', 'it works', '--task', 'feat-new']);
	// feat-closed leaves the Short-term window, as the memory Module moves it.
	const { archiveChange } = await import('../src/core/task-store.ts');
	commitHome(layer.home, archiveChange(layer, ['feat-closed']), 'archive feat-closed');
	writeFileSync(join(layer.dir, 'active-days/desk'), '2026-12-01\n2026-12-02\n2026-12-05\n');

	const out = await migrate(on, '--back');
	assert.match(out, /:\n3 files as before the move; written since, so as it is now:\n {2}tasks\/feat-new\.md\n {2}tasks\/feat-open\.md\n {2}active-days\nThe backup/);
	const after = stateOf(on);
	assert.deepEqual(Object.keys(after.checkout).sort(), [...Object.keys(before.checkout).filter((file) => file !== 'tasks/feat-closed.md'), 'tasks/feat-new.md'].sort());
	for (const file of ['tasks/whole.md', 'tasks/feat-same.md', `checkpoints/feat-open/${CHECKPOINT}`]) assert.equal(after.checkout[file], before.checkout[file], file);
	const open = readRecord(root, 'feat-open', env)!;
	assert.equal(open.path, oldPlace(root, 'tasks/feat-open.md'));
	assert.deepEqual([open.sections.map((s) => s.title), open.header.updated], [['One', 'Two'], undefined]);
	assert.equal(readFileSync(oldPlace(root, 'active-days'), 'utf8'), '2026-12-02\n2026-12-01\n2026-12-01\n2026-12-05\n');
	assert.deepEqual(filesBelow(layer.dir), ['a-fact.md', `checkpoints/feat-left/${CHECKPOINT}`, 'tasks/feat-closed.md', 'tasks/feat-left.md', 'tasks/feat-same.md']);
	const copy = readFileSync(join(layer.dir, 'tasks/feat-closed.md'), 'utf8');
	assert.match(copy, /\nreconciled: 2026-12-03\n---\n/, 'the copy of the archive is the record as it left');
	assert.deepEqual(JSON.parse(await ok(on, ['task', 'list', '--json'])).tasks.map((t: { id: string }) => t.id), ['feat-new', 'feat-open', 'feat-same', 'whole']);
});

/** A copy whose files have the times of the first ones, to the microsecond, which `preserveTimestamps` alone does not give on each Node. */
function copyWithTimes(from: string, to: string): void {
	cpSync(from, to, { recursive: true });
	for (const file of filesBelow(from)) setTime(join(to, file), timeOf(join(from, file)));
}

/** The states a run leaves when it stops, made from a whole run: `until` says what it had done. */
async function stoppedAfter(on: World, until: 'backup' | 'commit' | 'place'): Promise<string> {
	const old = join(dirname(oldPlace(on.root)), 'before');
	copyWithTimes(oldPlace(on.root), old);
	await migrate(on);
	const backup = readPlace(on.env, on.root)!.backup!;
	rmSync(oldPlace(on.root), { recursive: true });
	copyWithTimes(old, oldPlace(on.root));
	rmSync(old, { recursive: true });
	if (until !== 'place') removePlace(on.env, on.root);
	if (until === 'backup') execFileSync('git', ['-C', on.home, 'reset', '-q', '--hard', 'HEAD~1']);
	return backup;
}

for (const until of ['backup', 'commit', 'place'] as const) {
	test(`a run that stopped after the ${until} is finished by the next one, and can be taken back`, async () => {
		const on = world();
		const before = stateOf(on);
		const whole = world();
		await migrate(whole);
		/** The time of a copy is that of its file, and the folder of the other repository is this test's. */
		const layerFiles = ({ layer, lib }: World) => Object.fromEntries(Object.entries(filesOf(layer.dir)).map(([file, text]) => [file, (file.startsWith('archive/') ? text.replace(/\nupdated: .*/, '') : text).replace(lib, '<lib>')]));
		const result = layerFiles(whole);

		const first = await stoppedAfter(on, until);
		assert.equal((JSON.parse(await ok(on, ['task', 'list', '--json'])).tasks as unknown[]).length, 4, 'every command works in between');
		const out = await migrate(on);
		if (until !== 'place') assert.match(out, /^An earlier run stopped half-way \(.*\); it was taken back first\.\nMoved 4 Task Records/);
		assert.deepEqual(layerFiles(on), result);
		assert.deepEqual(filesBelow(oldPlace(on.root)), OTHERS);
		if (until !== 'place') assert.ok(parse(readFileSync(join(first, 'backup.yaml'), 'utf8')).undone);
		await migrate(on, '--back');
		assert.deepEqual(stateOf(on), before);

		await stoppedAfter(on, until);
		await migrate(on, '--back');
		assert.deepEqual(stateOf(on), before, 'a way back without a whole run');
	});
}

test('a way back that stopped before the home was done ends with the next run', async () => {
	const on = world();
	const before = stateOf(on);
	// The files are back and the place is gone, as after its first two steps; the repository goes on there.
	await stoppedAfter(on, 'commit');
	await ok(on, ['section', 'close', 'Two', '--task', 'feat-open'], '**Done:** more\n**Decisions:** none\n');
	assert.match(await migrate(on, '--back'), /^The move that stopped half-way is taken back/);
	const after = stateOf(on);
	assert.deepEqual(after.home, before.home);
	assert.deepEqual(readRecord(on.root, 'feat-open', on.env)!.sections.map((s) => s.title), ['One', 'Two']);
});

test('a way back that stopped between two of its files ends with the next run, whatever it left of the one it was at', async () => {
	const on = world();
	const before = stateOf(on);
	await migrate(on);
	const { backup } = readPlace(on.env, on.root)!;
	mkdirSync(oldPlace(on.root, 'tasks'), { recursive: true });
	cpSync(join(backup!, 'checkout/tasks/feat-closed.md'), oldPlace(on.root, 'tasks/feat-closed.md'));
	writeFileSync(oldPlace(on.root, 'tasks/feat-open.md.new'), '---\nsche');
	assert.equal(readRecord(on.root, 'feat-open', on.env)!.path, join(on.layer.dir, 'tasks/feat-open.md'), 'the home still holds');
	await migrate(on, '--back');
	assert.deepEqual(stateOf(on), before);
});

test('Sections that close while the move runs are all in the records', async () => {
	const on = world();
	const child = (args: string[], stdin = '') => {
		const run = spawn(process.execPath, [BIN, ...args], { cwd: on.root, env: { PATH: process.env.PATH, ...on.env }, stdio: ['pipe', 'pipe', 'pipe'] });
		run.stdin.end(stdin);
		let said = '';
		for (const stream of [run.stdout, run.stderr]) stream.on('data', (data) => (said += data));
		return once(run, 'close').then(([code]) => assert.equal(code, 0, said));
	};
	const close = (n: number) => child(['section', 'close', `s${n}`, '--task', n % 2 ? 'feat-open' : 'whole'], '**Done:** x\n**Decisions:** none\n');
	await Promise.all([close(1), close(2), child(['task', 'migrate']), close(3), close(4), close(5), close(6)]);
	const titles = ['feat-open', 'whole'].flatMap((id) => readRecord(on.root, id, on.env)!.sections.map((s) => s.title));
	assert.deepEqual(titles.sort(), ['One', 'One', 's1', 's2', 's3', 's4', 's5', 's6']);
	assert.ok(readRecord(on.root, 'whole', on.env)!.path.startsWith(on.layer.dir));
	assert.deepEqual(filesBelow(oldPlace(on.root)).filter((file) => file.endsWith('.md')), [], 'none was written to the place that was left');
});

const refused = async (on: Pick<World, 'root' | 'env'>, args: string[], says: RegExp) => {
	const { code, err } = await kalfa(on, args);
	assert.equal(code, 1, err);
	assert.match(err, says);
};

test('what stops the move stops it before anything is written', async () => {
	const on = world();
	const { root, env, home, layer } = on;
	const bad = oldPlace(root, 'tasks/bad.md');
	writeFileSync(bad, 'no header\n');
	const refusedAndUntouched = async (says: RegExp) => {
		const before = stateOf(on);
		for (const flags of [['--dry-run'], []]) await refused(on, ['task', 'migrate', ...flags], says);
		assert.deepEqual(stateOf(on), before);
		assert.equal(readPlace(env, root), undefined);
	};
	await refusedAndUntouched(/bad\.md: a Task Record starts with/);
	rmSync(bad);

	const live = record('feat-open');
	commitHome(home, { write: [{ path: join(layer.dir, 'tasks/feat-open.md'), text: renderRecord({ ...live, header: { ...live.header, updated: '2026-12-04T10:00:00.000Z' } }) }] }, 'of another checkout');
	await refusedAndUntouched(/Task 'feat-open' is in the Memory home already, from another checkout of github\.com\/o\/app/);
});

test('the way back is refused where it would lose or mix records', async () => {
	const on = world();
	const { root, env } = on;
	await migrate(on);
	putOldRecord(root, record('feat-open', { goal: 'Not the one that moved' }));
	await refused(on, ['task', 'migrate', '--back'], /a file is in the way, with another text than the one that goes back there: .*\/\.kalfa\/tasks\/feat-open\.md; move it away first/);
	rmSync(oldPlace(root, 'tasks/feat-open.md'));

	const config = join(env.XDG_CONFIG_HOME!, 'kalfa/config.yaml');
	const settings = readFileSync(config, 'utf8');
	const twin = cloned({}, 'twin').main;
	git(twin, 'remote', 'set-url', 'origin', 'git@github.com:o/app.git');
	await ok({ root: twin, env }, ['task', 'start', 'Of the twin', '--done-when', 'x', '--task', 'feat-twin']);
	await refused(on, ['task', 'migrate', '--back'], /twin has its Task Records in the layer of github\.com\/o\/app too, so they stay there/);
	await refused({ root: twin, env }, ['task', 'migrate', '--back'], /no backup belongs to the Task Records of github\.com\/o\/app: they started in the Memory home/);
	rmSync(join(env.HOME, '.local/share/kalfa/task-places', readdirSync(join(env.HOME, '.local/share/kalfa/task-places')).find((name) => name.startsWith('twin'))!));

	writeFileSync(config, `${settings}sync-list: [github.com/o/app]\n`);
	await refused(on, ['task', 'migrate', '--back'], /is a Shared project now, so its Task Records stay in the Shared home/);
});

test('a repository that got another origin has its records moved to the layer of its new key', async () => {
	const on = world();
	const { root, env, home, layer } = on;
	await migrate(on);
	const records = Object.fromEntries(Object.entries(filesOf(layer.dir)).filter(([file]) => file !== 'a-fact.md'));
	git(root, 'remote', 'set-url', 'origin', 'git@github.com:o/renamed.git');
	const doctor = factLines(await ok(on, ['doctor']));
	assert.match(doctor, /^ {2}problem: those of \S+ are under its old project key github\.com\/o\/app; there: kalfa planner task migrate --dry-run, then kalfa planner task migrate$/m);
	assert.match(await migrate(on, '--dry-run'), /^Nothing is changed yet: 8 files of the Task Records go from github\.com\/o\/app to github\.com\/o\/renamed/);
	assert.match(await migrate(on), /^8 files of the Task Records went from github\.com\/o\/app to github\.com\/o\/renamed/);
	assert.deepEqual(filesOf(projectLayerOfKey(home, 'github.com/o/renamed').dir), records);
	assert.deepEqual(filesBelow(layer.dir), ['a-fact.md']);
	assert.equal(readPlace(env, root)!.key, projectKey(root));
	await refused(on, ['task', 'migrate', '--back'], /or went to another project key since, so there is no way back/);
});

test('doctor names the repositories that are not migrated and the stray files; a project that is not migrated is not shared', async () => {
	const on = world();
	const { root, env } = on;
	const doctor = doctorCommand(adapters, moduleDirs, () => root, new Map(), () => [{ name: 'app', dir: root }, { name: 'lib', dir: on.lib }]);
	const report = async () => {
		const io = captureIo(root, env);
		assert.equal(await doctor.run([], io), 0);
		return factLines(io.stdout.join('\n'));
	};
	const lines = async () => (await report()).split('\n').filter((line, i, all) => line.startsWith('Task Records:') || (line.startsWith('  ') && all.slice(0, i).findLast((l) => !l.startsWith(' '))?.startsWith('Task Records:')));
	const notMigrated = (dir: string, records: string) => `  not in the Memory home yet: ${dir} (${records}); there: kalfa planner task migrate --dry-run, then kalfa planner task migrate`;
	assert.deepEqual((await lines()).sort(), [`Task Records: in ${oldPlace(root)}`, notMigrated(root, '4 records'), notMigrated(on.lib, '1 record')].sort());

	const config = join(env.XDG_CONFIG_HOME!, 'kalfa/config.yaml');
	writeFileSync(config, `${readFileSync(config, 'utf8')}sync-list: [github.com/o/other]\n`);
	for (const flags of [[], ['--yes']]) await refused(on, ['sync', 'add', ...flags], /the Task Records of github\.com\/o\/app are still in .*\.kalfa, so they would not go along; move them first: kalfa planner task migrate --dry-run, then kalfa planner task migrate/);

	await migrate(on);
	rmSync(oldPlace(root, 'tasks/notes.txt'));
	await migrate({ root: on.lib, env });
	assert.deepEqual(await lines(), [`Task Records: in ${on.layer.dir}`]);
	const stray = putOldRecord(root, record('stray'));
	assert.deepEqual(await lines(), [`Task Records: in ${on.layer.dir}`, `  problem: 1 file in the old place, which no command reads: ${stray}`]);
	assert.match(await migrate(on), new RegExp(`In the old place, which no command reads:\\n  ${stray}$`));
	assert.ok(existsSync(stray), 'a file kalfa did not move is not its to remove');
});
