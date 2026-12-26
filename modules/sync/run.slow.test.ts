// `kalfa sync run` and `kalfa sync state` on two machines (ADR 0004): a run
// receives and sends, leaves what waits for a person, and both say in one
// document how the sync stands. The code that goes along is in
// run-code.slow.test.ts.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { SyncStateJson } from '../../src/cli/json.ts';
import { main } from '../../src/cli/main.ts';
import { HOME_FORMAT } from '../../src/core/memory/home-format.ts';
import { tryFileLock } from '../../src/core/memory/home-lock.ts';
import { captureIo, tempDir } from '../../test/helpers.ts';
import type { SyncDeps } from './command.ts';
import { sendMachine } from './machine-ref.ts';
import { githubToken } from './made-up-secrets.ts';
import { MACHINES, machinesOf } from './machines.ts';
import { REMOTE_REF } from './remote-home.ts';
import { run } from './run-command.ts';
import { syncLock } from './sync.ts';
import { git, inProject, type Machine, overSsh, recordText, refusedRead, twoMachines } from './sync-fixtures.ts';
import { machineLockPath, mergeDir, noteState, readState } from './sync-folder.ts';
import { homeSync, syncView } from './view.ts';

const BIN = fileURLToPath(new URL('../../src/cli/bin.ts', import.meta.url));

// The session host of the machine that runs the tests is not asked.
const bin = tempDir();
writeFileSync(join(bin, 'booster'), "#!/bin/sh\ncase \"$*\" in *project*) echo '{\"projects\":[]}' ;; *) echo '[]' ;; esac\n", { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const deps = (more: Partial<SyncDeps> = {}): SyncDeps => ({ threadsOf: () => [], outsideOf: () => [], sharedCheckouts: () => [], writeRules: () => [], hostOf: () => undefined, ask: refusedRead, ...more });

/** The document of a command that ended well, without its number. */
function documentOf(code: number, out: string[], err: string[]): SyncStateJson {
	assert.deepEqual([code, out.length, err], [0, 1, []]);
	const { schema, ...document } = JSON.parse(out[0]!);
	assert.equal(schema, 2);
	return document;
}

async function kalfa({ env }: Machine, ...args: string[]): Promise<SyncStateJson> {
	const io = captureIo(tempDir(), env);
	return documentOf(await main(['sync', ...args, '--json'], io), io.stdout, io.stderr);
}

const stateOf = (machine: Machine) => kalfa(machine, 'state');

/** A run, by default as the command line makes it but for the question whether the remote is private. */
async function runs({ env }: Machine, args: string[] = [], more?: Partial<SyncDeps>): Promise<SyncStateJson> {
	const io = captureIo(tempDir(), env);
	return documentOf(await run([...args, '--json'], io, deps(more)), io.stdout, io.stderr);
}

const now = (machine: Machine) => main(['sync', 'now'], captureIo(tempDir(), machine.env));

/** The files of a machine's home by their text, without its commits. */
const files = (machine: Machine) => machine.state().files;

test('a machine where nothing waits receives what another one sent, and the document says what came', async () => {
	const { one, two } = await twoMachines();
	one.write({ [one.path('new')]: recordText('From one') });
	const sent = await runs(one);
	assert.deepEqual([sent.state, sent.changed, sent.sent, sent.waiting], ['in-step', [], 1, 0]);

	const got = await runs(two);
	assert.deepEqual([got.state, got.changed, got.sent], ['in-step', [two.path('new')], 0]);
	assert.deepEqual(files(two), files(one));
	const { synced, tried, taken, ...rest } = got;
	for (const time of [synced, tried, taken]) assert.match(time!, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
	assert.deepEqual(rest, { syncs: true, state: 'in-step', busy: false, waiting: 0, 'code-held': [], 'old-kalfa-on': [], changed: [two.path('new')], sent: 0 });

	const { changed: _, sent: __, ...state } = got;
	assert.deepEqual(await stateOf(two), state, 'state says the same without a sync');
});

test('what waits, a remote that is gone and one that is back; state asks no remote', async () => {
	const { one, mode, calls } = await overSsh();
	await runs(one);
	one.write({ [one.path('one')]: recordText('From one') });
	const asked = calls();
	const waits = await stateOf(one);
	assert.deepEqual([waits.state, waits.waiting, waits.reason, waits.block], ['waiting', 1, undefined, undefined]);
	assert.equal(calls(), asked);

	mode('gone');
	const offline = await runs(one);
	assert.deepEqual([offline.state, offline.waiting, offline.synced, offline.block], ['offline', 1, waits.synced, undefined]);
	assert.match(offline.reason!, /Network is unreachable/);
	const { changed: _, sent: __, ...rest } = offline;
	assert.deepEqual(await stateOf(one), rest);
	mode('');
	const back = await runs(one);
	assert.deepEqual([back.state, back.reason, back.sent], ['in-step', undefined, 1]);
});

test('a remote that does not say whether it is private is offline, and one that everybody can read blocks', async () => {
	const { one } = await overSsh();
	one.write({ [one.path('one')]: recordText('From one') });
	assert.equal((await runs(one, [], { ask: async () => 'none' })).state, 'offline');
	const { state, block } = await runs(one, [], { ask: async () => 'open' });
	assert.deepEqual([state, block!.kind], ['blocked', 'remote']);
	assert.match(block!.reason, /make it private/);
	assert.equal((await runs(one)).state, 'in-step');
});

test('a refused key and a repository that is gone block; a run without a network proves nothing about it, so the block and its time stay', async () => {
	const { one, two, bare, mode } = await overSsh();
	mode('refused');
	const first = (await runs(one)).block!;
	assert.equal(first.kind, 'remote');
	assert.match(first.reason, /the remote refused the key/);
	mode('gone');
	const still = await runs(one);
	assert.deepEqual([still.state, still.block, still.reason], ['blocked', first, undefined]);
	assert.deepEqual((await stateOf(one)).block, first);
	mode('refused');
	assert.equal((await runs(one)).block!.since, first.since, 'the same thing blocks');
	mode('');
	assert.equal((await runs(one)).state, 'in-step');
	mode('refused');
	assert.notEqual((await runs(one)).block!.since, first.since, 'it began again');
	mode('');

	const settings = join(two.env.HOME!, '.config', 'kalfa', 'config.yaml');
	writeFileSync(settings, readFileSync(settings, 'utf8').replace('git@git.test:remote.git', `${bare}-gone`));
	assert.equal((await runs(two)).block!.kind, 'remote');
});

const PATH = inProject('same.md');

test('a merge blocks with its files, a run leaves its repair alone also when that is ready, and kalfa sync now finishes it', async () => {
	const { one, two } = await twoMachines();
	one.write({ [PATH]: recordText('The text of one') });
	await runs(one);
	two.write({ [PATH]: recordText('The text of two') });
	const before = files(two);
	const { state, block, waiting } = await runs(two);
	assert.deepEqual([state, block!.kind, block!.files, waiting], ['blocked', 'merge', [PATH], 1]);
	assert.match(block!['way-out']!, /kalfa sync now/);
	assert.deepEqual(files(two), before);

	writeFileSync(join(mergeDir(two.home), PATH), recordText('Both texts'));
	git(mergeDir(two.home), 'add', PATH);
	assert.deepEqual((await runs(two)).block, block);
	assert.deepEqual([files(two), existsSync(mergeDir(two.home))], [before, true]);
	assert.equal(await now(two), 0);
	assert.deepEqual([(await stateOf(two)).state, two.read(PATH)], ['in-step', recordText('Both texts')]);
	assert.deepEqual((await runs(one)).changed, [PATH]);
});

test('a secret blocks with its file; out of the file the run still joins no commits, and kalfa sync now does', async () => {
	const { one, two, tip } = await twoMachines();
	const remote = tip();
	one.write({ [one.path('key')]: recordText('A key', githubToken()) });
	const { state, block } = await runs(one);
	assert.deepEqual([state, block!.kind, block!.files], ['blocked', 'secret', [one.path('key')]]);
	assert.match(block!['way-out']!, /secretlint-disable-line/);
	one.write({ [one.path('key')]: recordText('No key') });
	const clean = await runs(one);
	assert.deepEqual([clean.block!.kind, clean.block!.since, clean.block!.files, clean.waiting], ['secret', block!.since, [one.path('key')], 2]);
	assert.match(clean.block!['way-out']!, /kalfa sync now makes the commits/);
	assert.equal(tip(), remote);

	two.write({ [two.path('two')]: recordText('From two') });
	await runs(two);
	assert.deepEqual((await runs(one)).changed, [two.path('two')], 'what the others send still comes in');
	one.write({ [one.path('another')]: recordText('One more', githubToken()) });
	const other = await runs(one);
	assert.deepEqual(other.block!.files, [one.path('another')], 'the one that is in a file comes first');
	assert.notEqual(other.block!.since, block!.since, 'other files are another block');
	one.write({ [one.path('another')]: recordText('One more') });
	assert.equal(await now(one), 0);
	assert.equal((await stateOf(one)).state, 'in-step');
});

test('a file here that cannot be read, a merge that a person began in the home and a home that is not there each block with their kind', async () => {
	const { one, two } = await twoMachines();
	await runs(one);
	const path = join(one.home, one.path('broken'));
	writeFileSync(path, 'no record');
	const file = (await runs(one)).block!;
	assert.deepEqual([file.kind, file.files], ['file', [one.path('broken')]]);
	writeFileSync(path, recordText('A record'));
	assert.equal((await runs(one)).state, 'in-step');

	writeFileSync(join(two.home, PATH), '<<<<<<< ours\none\n=======\ntwo\n>>>>>>> theirs\n');
	const conflict = (await runs(two)).block!;
	assert.deepEqual([conflict.kind, conflict.files], ['merge', [PATH]]);
	writeFileSync(join(two.home, PATH), recordText('Joined'));
	assert.equal((await runs(two)).state, 'in-step');

	const three = (await twoMachines()).joins('three');
	git(three.home, 'update-ref', '-d', 'HEAD');
	const { state, block } = await stateOf(three);
	assert.deepEqual([state, block!.kind], ['blocked', 'settings']);
	assert.deepEqual((await runs(three)).block!.kind, 'settings');
});

test('settings that are wrong block; a machine that does not sync says only that', async () => {
	const { one } = await twoMachines();
	const settings = join(one.env.HOME!, '.config', 'kalfa', 'config.yaml');
	const text = readFileSync(settings, 'utf8');
	writeFileSync(settings, text.replace(/remote: .*/, 'remote: https://git.test/o/r'));
	for (const document of [await stateOf(one), await kalfa(one, 'run')]) {
		assert.deepEqual([document.syncs, document.state, document.block!.kind], [true, 'blocked', 'settings']);
		assert.match(document.block!.reason, /is not a remote for the Shared home/);
	}
	writeFileSync(settings, text.replace(/remote: .*/, 'nothing: true'));
	assert.ok(!(await stateOf(one)).block!.reason.includes('\n'), 'one line, whatever the check of the settings says');
	writeFileSync(settings, text.replace('modules: [sync]', 'modules: []').replace('schema: 1', 'schema: 1\nmodules-off: [sync]'));
	for (const document of [await stateOf(one), await kalfa(one, 'run'), await kalfa(one, 'run', '--code', '--limit', '4')]) assert.deepEqual(document, { syncs: false });
});

test('two machines with one name block the second one, with the way out', async () => {
	const { one, two } = await twoMachines();
	await runs(one);
	const settings = join(two.env.HOME!, '.config', 'kalfa', 'config.yaml');
	const text = readFileSync(settings, 'utf8');
	writeFileSync(settings, text.replace('machine: two', 'machine: one'));
	const { state, block } = await runs(two);
	assert.deepEqual([state, block!.kind], ['blocked', 'name']);
	assert.match(block!['way-out']!, /machine: in the settings of one of them/);
	assert.equal((await runs(two)).block!.since, block!.since);
	writeFileSync(settings, text);
	assert.equal((await runs(two)).state, 'in-step');
});

const gitWith = (env: NodeJS.ProcessEnv, dir: string, ...args: string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env }).trim();

/** What a person hears of the block of the document: the line of a session start, and the error of a command whose Task is not here. */
async function assertToldAlike(machine: Machine): Promise<void> {
	const { block } = await stateOf(machine);
	noteState(machine.home, { tried: new Date(Date.now() - 60_000).toISOString() });
	const inError = await homeSync(machine.env).receive();
	for (const line of [syncView(machine.env).line, ...(inError === undefined ? [] : [inError])]) {
		for (const text of [block!.reason, block!['way-out']]) if (text) assert.ok(line.includes(text.replace(/\.$/, '')), `${line}\n${text}`);
		assert.equal(line.split(block!.reason).length, 2, 'told once');
	}
	assert.deepEqual((await stateOf(machine)).block, block, 'the same block after the try');
}

/** What a newer kalfa does to the home of `machine`: a commit with a higher number. */
function raise(machine: Machine): string {
	const before = git(machine.home, 'rev-parse', 'HEAD');
	writeFileSync(join(machine.home, 'format.yaml'), `format: ${HOME_FORMAT + 1}\n`);
	git(machine.home, 'commit', '-qam', 'a newer format');
	return before;
}

test('a home in a newer format blocks as an old kalfa, over runs without a network, and ends with a kalfa that knows the format, without a sync', async () => {
	const { one, two, bare, mode } = await overSsh();
	await runs(two);
	const before = raise(one);
	git(one.home, 'push', '-q', bare, 'HEAD:memory');
	const live = files(two);
	const { state, block } = await runs(two);
	assert.deepEqual([state, block!.kind], ['blocked', 'old-kalfa']);
	assert.match(block!.reason, /upgrade kalfa/);
	assert.deepEqual(files(two), live);
	mode('gone');
	assert.deepEqual((await runs(two)).block, block);
	// To this kalfa the remote is then in a format that it knows, as after an update.
	git(two.home, 'update-ref', REMOTE_REF, before);
	const updated = await stateOf(two);
	assert.deepEqual([updated.block, updated.state], [undefined, 'offline']);
});

test('a block has one reason and one way out, in the words of the document, at a session start and in the error of a missing Task', async () => {
	const { one, mode } = await overSsh();
	await runs(one);
	mode('refused');
	await runs(one);
	await assertToldAlike(one);
	mode('gone');
	await assertToldAlike(one);
	assert.match(syncView(one.env).line, /the last try did not come to its end: .*Network is unreachable.* A person has to act, since .*: the remote refused the key/);
	assert.equal(syncView(one.env).short, undefined);
	mode('');
	await runs(one);
	one.write({ [one.path('key')]: recordText('A key', githubToken()) });
	await runs(one);
	await assertToldAlike(one);
	mode('gone');
	await assertToldAlike(one);
	mode('');

	const { one: newer, two, bare } = await overSsh();
	await runs(two);
	const before = raise(newer);
	git(newer.home, 'push', '-q', bare, 'HEAD:memory');
	await runs(two);
	await assertToldAlike(two);
	git(two.home, 'update-ref', REMOTE_REF, before);
	assert.deepEqual([(await stateOf(two)).state, /upgrade kalfa/.test(syncView(two.env).line)], ['waiting', false], 'after the update neither asks for one');
});

test('the document and kalfa sync machines name the machines whose kalfa is too old for the home', async () => {
	const { one, two, bare } = await twoMachines();
	await sendMachine(one.env, { hostOf: () => undefined });
	const says = (name: string, format: string) => {
		const io = join(tempDir(), 'format.yaml');
		writeFileSync(io, format);
		const [blob, state] = [git(bare, 'hash-object', '-w', io), git(bare, 'rev-parse', `${MACHINES}one:machine.yaml`)];
		const index = { ...process.env, GIT_INDEX_FILE: join(tempDir(), 'index') };
		const inBare = (...args: string[]) => gitWith(index, bare, ...args);
		inBare('update-index', '--add', '--cacheinfo', `100644,${blob},format.yaml`);
		inBare('update-index', '--add', '--cacheinfo', `100644,${state},machine.yaml`);
		git(bare, 'update-ref', `${MACHINES}${name}`, git(bare, 'commit-tree', '-m', name, inBare('write-tree')));
	};
	says('older', `format: 6\nknows: ${HOME_FORMAT - 1}\n`);
	says('oldest', 'format: 6\n');
	says('same', `format: 6\nknows: ${HOME_FORMAT}\n`);
	writeFileSync(join(two.home, 'format.yaml'), `format: ${HOME_FORMAT}\n`);
	const { state, 'old-kalfa-on': old } = await runs(two);
	assert.deepEqual([state, old], ['in-step', ['older', 'oldest']]);
	assert.deepEqual((await stateOf(two))['old-kalfa-on'], old);
	const { machines } = (await kalfa(two, 'machines')) as unknown as { machines: Record<string, unknown>[] };
	assert.deepEqual(machines.map((machine) => [machine.name, machine['old-kalfa']]), [['two', undefined], ['older', true], ['oldest', true], ['one', undefined], ['same', undefined]]);
});

test('beside another sync a run without a limit leaves the work to it at once; one with a limit waits, does its own work, and says busy when the time ends first', async () => {
	const { one, two } = await twoMachines();
	const before = await runs(two);
	one.write({ [one.path('one')]: recordText('From one') });
	await runs(one);
	const other = (await syncLock(two.home))!;
	const [at, left] = [Date.now(), await runs(two)];
	assert.ok(Date.now() - at < 1_000);
	assert.deepEqual(left, { ...before, busy: true, changed: [], sent: 0 }, 'the last document');
	const late = await runs(two, ['--limit', '1']);
	assert.deepEqual(late, left);
	assert.equal(readState(two.home).fault, undefined, 'the wait is no fault of the remote');

	const waits = runs(two, ['--limit', '20']);
	setTimeout(() => other.release(), 600);
	const { busy, state, changed } = await waits;
	assert.deepEqual([busy, state, changed], [false, 'in-step', [two.path('one')]]);

	const sending = tryFileLock(machineLockPath(two.home))!;
	assert.deepEqual([(await runs(two)).busy, (await stateOf(two)).busy], [true, true], 'what a machine says of itself is a part of the sync');
	sending.release();
	assert.equal((await stateOf(two)).busy, false);
});

test('a run whose time went to the wait before it says busy, and notes nothing of the remote', async () => {
	const { one, mode } = await overSsh();
	const before = await runs(one);
	mode('hangs');
	const other = (await syncLock(one.home))!;
	const run = runs(one, ['--limit', '2']);
	setTimeout(() => other.release(), 900);
	const { state, busy, tried } = await run;
	assert.deepEqual([state, busy, tried], ['in-step', true, before.tried]);
	mode('');
});

test('runs and the background sync of a session at one moment all end well, and everything arrives', async () => {
	const { one, two } = await twoMachines();
	const apart = (...args: string[]) =>
		new Promise<string[]>((resolve) => {
			const child = spawn(process.execPath, [BIN, 'sync', ...args], { cwd: one.home, env: one.env, stdio: ['ignore', 'pipe', 'pipe'] });
			const said = ['', ''];
			child.stdout.on('data', (data) => (said[0] += data));
			child.stderr.on('data', (data) => (said[1] += data));
			child.once('close', (code) => resolve([String(code), ...said]));
		});
	one.write({ [one.path('one')]: recordText('From one') });
	const ended = await Promise.all([apart('background'), apart('run', '--json', '--limit', '30'), apart('run', '--json'), apart('background')]);
	for (const [code, out, err] of ended) {
		assert.deepEqual([code, err], ['0', '']);
		if (out) assert.ok(['in-step', 'waiting'].includes(JSON.parse(out).state), out);
	}
	assert.equal((await stateOf(one)).state, 'in-step');
	assert.deepEqual((await runs(two)).changed, [two.path('one')]);
});

test('a remote that hangs does not hold a run over its limit, from the start of the program to its end', async () => {
	const { one, mode } = await overSsh();
	await runs(one);
	mode('hangs');
	const at = Date.now();
	const child = spawn(process.execPath, [BIN, 'sync', 'run', '--code', '--limit', '4', '--json'], { cwd: one.home, env: one.env, stdio: ['ignore', 'pipe', 'inherit'] });
	let out = '';
	child.stdout.on('data', (data) => (out += data));
	const code = await new Promise((resolve) => child.once('close', resolve));
	const took = Date.now() - at;
	const { state, reason } = JSON.parse(out);
	assert.deepEqual([code, state], [0, 'offline']);
	assert.match(reason, /did not answer/);
	// The ssh hangs for good, so each bound proves the end; this one leaves room for a slow machine.
	assert.ok(took < 5_500, `it took ${took} ms`);
	mode('');
});

test('a run that was killed leaves no lie: what is not done waits, and the next one does it', async () => {
	const { one } = await twoMachines();
	await runs(one);
	noteState(one.home, { tried: new Date(Date.now() + 1).toISOString() });
	assert.deepEqual([(await stateOf(one)).state, (await runs(one)).state], ['waiting', 'in-step']);
});

test('the others hear of the last sync once in half an hour, though nothing else changed, and of no sync between', async () => {
	const { one, two } = await twoMachines();
	const HOUR = 60 * 60_000;
	const told = () => machinesOf(two.env)!.others[0]?.state?.synced;
	const syncedAt = (ago: number) => noteState(one.home, { synced: new Date(Date.now() - ago).toISOString() });
	const says = async () => (await sendMachine(one.env, { hostOf: () => undefined })).outcome;
	syncedAt(3 * HOUR);
	assert.equal(await says(), 'sent');
	syncedAt(3 * HOUR - 10 * 60_000);
	assert.equal(await says(), 'same');
	await runs(one);
	await runs(two);
	assert.ok(Date.now() - Date.parse(told()!) < HOUR / 60, 'a run says that it synced now');
	assert.equal(await says(), 'same');
});

test('a wrong limit is a wrong command line, without a document', async () => {
	const { one } = await twoMachines();
	for (const limit of ['0', 'soon', '-3']) {
		const io = captureIo(tempDir(), one.env);
		assert.equal(await main(['sync', 'run', '--json', `--limit=${limit}`], io), 2);
		assert.deepEqual(io.stdout, []);
	}
});
