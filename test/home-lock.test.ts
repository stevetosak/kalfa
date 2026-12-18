// The lock of the Memory home, with real processes that write at the same time.
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openThread, readThread, writeThread } from '../modules/agents/threads.ts';
import { commitHome, personalLayer } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { homeLockPath, LOCK_WAIT_MS, withHomeLock } from '../src/core/memory/home-lock.ts';
import { readPack } from '../src/core/rules/pack.ts';
import { sleepSync } from '../src/core/sleep.ts';
import { tempDir } from './helpers.ts';
import { runNote } from './note-fixtures.ts';
import { NOTES, SHARED_NOTE, SHARED_RULE, SHARED_THREAD } from './home-writer.ts';

const WRITER = fileURLToPath(new URL('home-writer.ts', import.meta.url));
const PROCESSES = 6;
const WRITES = 5;
/** What every process of a parallel test writes: `p1-1` to `p6-5`. */
const WRITTEN = Array.from({ length: PROCESSES }, (_, p) => Array.from({ length: WRITES }, (_, n) => `p${p + 1}-${n + 1}`)).flat();

/** A scratch machine whose Memory home has one commit. */
function machine() {
	const folder = tempDir();
	const home = memoryHome({ HOME: folder });
	commitHome(home, { write: [{ path: join(home, 'first.md'), text: 'first\n' }] }, 'first');
	return { folder, home, start: join(folder, 'start'), file: (name: string) => join(home, name) };
}

type Machine = ReturnType<typeof machine>;

const git = (home: string, ...args: string[]) => execFileSync('git', ['-C', home, ...args], { encoding: 'utf8' }).trim();
const subjects = (home: string) => git(home, 'log', '--format=%s').split('\n');
/** Nothing is uncommitted, and the lock never got into the history. */
function assertClean(home: string): void {
	assert.equal(git(home, 'status', '--porcelain'), '');
	assert.doesNotMatch(git(home, 'log', '--format=', '--name-only'), /lock|kalfa-write/);
}

function writer(job: string, { folder, start }: Machine, name: string, count: number): ChildProcess {
	return spawn(process.execPath, [WRITER, job, folder, start, name, String(count)], { stdio: ['ignore', 'ignore', 'pipe'] });
}

/** Runs `job` in several processes that start at once; each must succeed. */
async function inParallel(job: string, on: Machine): Promise<void> {
	const runs = Array.from({ length: PROCESSES }, async (_, p) => {
		const child = writer(job, on, `p${p + 1}`, WRITES);
		let said = '';
		child.stderr!.on('data', (data) => (said += data));
		const [code] = await once(child, 'close');
		return { code, said };
	});
	writeFileSync(on.start, '');
	for (const { code, said } of await Promise.all(runs)) assert.equal(code, 0, said);
}

/** A process that holds the lock in the middle of a change. */
async function holder(on: Machine): Promise<ChildProcess> {
	writeFileSync(on.start, '');
	const child = writer('hold', on, 'half', 1);
	while (!existsSync(`${on.start}.held`)) await new Promise((done) => setTimeout(done, 5));
	return child;
}

async function kill(child: ChildProcess): Promise<void> {
	child.kill('SIGKILL');
	await once(child, 'close');
}

test('processes that commit different files at the same time all succeed, each with its own file in its own commit', async () => {
	const on = machine();
	await inParallel('commit', on);
	const commits = git(on.home, 'log', '--format=%x00%s', '--name-only').split('\0').filter(Boolean).map((entry) => entry.split('\n').filter(Boolean));
	assert.deepEqual(commits.slice(0, -1).sort(), WRITTEN.map((id) => [`write ${id}`, `files/${id}.md`]), 'no write went into another commit, such as one of hand edits');
	assertClean(on.home);
});

test('processes that change one request thread at the same time lose no change', async () => {
	const on = machine();
	const open = openThread({ id: SHARED_THREAD, home: on.home, summary: 'One thread', from: { agent: 'work' }, to: 'infra', text: 'Work.', at: '2026-12-13T10:00:00Z' });
	writeThread({ ...open, status: 'taken' }, 'seed');
	await inParallel('note', on);
	const notes = readThread([on.home], SHARED_THREAD).messages.slice(1).map((m) => m.text);
	assert.deepEqual(notes.sort(), WRITTEN);
	assertClean(on.home);
});

test('processes that add a rule of the same id to one Rule pack at the same time lose no rule', async () => {
	const on = machine();
	await inParallel('rule', on);
	const rules = readPack(personalLayer(on.home));
	assert.deepEqual(rules.map((r) => r.text).sort(), WRITTEN.map((id) => `${SHARED_RULE}\n${id}`));
	assertClean(on.home);
});

const noteOf = async ({ folder }: Machine, id: string) => JSON.parse((await runNote(folder, { HOME: folder }, ['show', id, '--json'])).out).note;

test('processes that add Notes at the same time lose none', async () => {
	const on = machine();
	await inParallel('addNote', on);
	const { out } = await runNote(on.folder, { HOME: on.folder }, ['list', '--json']);
	assert.deepEqual(JSON.parse(out).notes.map((note: { id: string }) => note.id).sort(), WRITTEN);
	assertClean(on.home);
});

test('processes that change one Note at the same time lose no field, and with a base no change of one', async () => {
	const on = machine();
	await runNote(on.folder, { HOME: on.folder }, ['add', '--id', SHARED_NOTE, '--title', 'One', '--goal', 'All:']);
	await inParallel('shapeNote', on);
	const { title, goal, task } = await noteOf(on, SHARED_NOTE);
	assert.deepEqual([title, goal], ['p1-5', 'p2-5']);
	assert.match(task.id, /^p[3-6]-5$/);

	const based = machine();
	await runNote(based.folder, { HOME: based.folder }, ['add', '--id', SHARED_NOTE, '--title', 'One', '--goal', 'All:']);
	await inParallel('applyNote', based);
	assert.deepEqual((await noteOf(based, SHARED_NOTE)).goal.split(' ').slice(1).sort(), WRITTEN, 'each change was made on what the others wrote');
	assertClean(based.home);
});

test('a process that writes again and again does not pass one that waits', async () => {
	const on = machine();
	const ended = once(writer('busy', on, 'busy', 1_000_000), 'close');
	const count = () => statSync(`${on.start}.count`, { throwIfNoEntry: false })?.size ?? 0;
	writeFileSync(on.start, '');
	const passed: number[] = [];
	try {
		while (!count()) await new Promise((done) => setTimeout(done, 5));
		for (let n = 0; n < 15; n++) {
			// The other one has the lock again by then.
			await new Promise((done) => setTimeout(done, 10));
			const before = count();
			passed.push(withHomeLock(on.home, () => count() - before));
		}
	} finally {
		writeFileSync(`${on.start}.stop`, '');
	}
	assert.equal((await ended)[0], 0);
	// The middle one: a slow machine can stop this process for a while before it waits.
	assert.ok(passed.sort((a, b) => a - b)[7]! <= 1, `writes that passed each wait: ${passed.join(', ')}`);
});

test('a killed holder does not block the next writer, and what it left is committed on its own', async () => {
	const on = machine();
	await kill(await holder(on));
	const before = Date.now();
	commitHome(on.home, { write: [{ path: on.file('next.md'), text: 'next\n' }] }, 'next');
	assert.ok(Date.now() - before < LOCK_WAIT_MS / 2, 'it did not wait for the dead process');
	assert.deepEqual(subjects(on.home), ['next', 'hand edits', 'first']);
	assertClean(on.home);
});

test('a writer at its limit fails with the reason and writes nothing; the same write works once the lock is free', async () => {
	const on = machine();
	const child = await holder(on);
	const write = () => commitHome(on.home, { write: [{ path: on.file('late.md'), text: 'late\n' }] }, 'late');
	const status = git(on.home, 'status', '--porcelain');
	const before = Date.now();
	assert.throws(write, /this change was not written, because the lock .*memory\.lock cannot be taken: another kalfa process has held it for 5 s/);
	const waited = Date.now() - before;
	assert.ok(waited >= LOCK_WAIT_MS * 0.9 && waited < LOCK_WAIT_MS + 1_000, `waited ${waited} ms`);
	assert.equal(existsSync(on.file('late.md')), false);
	assert.equal(git(on.home, 'status', '--porcelain'), status);
	assert.deepEqual(subjects(on.home), ['first']);
	await kill(child);
	write();
	assert.equal(readFileSync(on.file('late.md'), 'utf8'), 'late\n');
});

test('a change inside a change runs under the one lock; a change that throws gives the lock back', async () => {
	const on = machine();
	const commit = (name: string) => commitHome(on.home, { write: [{ path: on.file(name), text: name }] }, name);
	withHomeLock(on.home, () => {
		commit('inner.md');
		withHomeLock(on.home, () => commit('innermost.md'));
	});
	const fault = (): void => assert.fail('a fault in the change');
	assert.throws(() => withHomeLock(on.home, fault), /a fault in the change/);
	assert.deepEqual(subjects(on.home), ['innermost.md', 'inner.md', 'first']);
	await inParallel('commit', on);
});

// Compiled, never run.
export const asyncChange = (home: string) =>
	// @ts-expect-error an async change would give the lock back at its first await
	withHomeLock(home, async () => {});

test('the lock file is beside the home and stays empty', () => {
	const on = machine();
	assert.equal(homeLockPath(on.home), `${on.home}.lock`);
	assert.equal(readFileSync(homeLockPath(on.home), 'utf8'), '');
});

test("a write waits for another git in the home, removes the index lock a killed git left, and writes nothing when the index stays locked", () => {
	const on = machine();
	const index = join(on.home, '.git', 'index.lock');
	const commit = (name: string) => commitHome(on.home, { write: [{ path: on.file(name), text: name }] }, name);

	writeFileSync(index, '');
	assert.throws(() => commit('blocked.md'), /another git command works in it \(.*index\.lock\), so this change was not written/);
	assert.equal(existsSync(on.file('blocked.md')), false);

	const release = spawn(process.execPath, ['-e', `setTimeout(() => require('node:fs').rmSync(${JSON.stringify(index)}), 300)`], { stdio: 'ignore' });
	commit('waited.md');
	release.unref();

	writeFileSync(index, '');
	const old = new Date(Date.now() - 5 * 60_000);
	utimesSync(index, old, old);
	commit('after-a-killed-git.md');
	assert.deepEqual(subjects(on.home), ['after-a-killed-git.md', 'waited.md', 'first']);
	assertClean(on.home);
});

test('booster, which changes its notes without the lock, stops no write, and no half or unfinished note gets into a commit', async () => {
	const on = machine();
	const written = Array.from({ length: 60 }, (_, n) => `write ${n}`);
	const ended = once(writer('booster', on, 'b', 1_000_000), 'close');
	writeFileSync(on.start, '');
	try {
		while (!existsSync(join(on.home, NOTES))) await new Promise((done) => setTimeout(done, 5));
		// One after the other: how long a queue waits for the lock is for the tests above.
		for (const message of written) commitHome(on.home, { write: [{ path: on.file(`${message}.md`), text: message }] }, message);
	} finally {
		writeFileSync(`${on.start}.stop`, '');
	}
	assert.equal((await ended)[0], 0);
	commitHome(on.home, {}, 'after it');
	assertClean(on.home);
	assert.deepEqual(subjects(on.home).filter((s) => s.startsWith('write ')).reverse(), written);
	const notes = git(on.home, 'log', '--format=', '--raw', '--no-abbrev', '--no-renames', '--', NOTES)
		.split('\n')
		.filter(Boolean)
		.map((line) => ({ blob: line.split(' ')[3]!, path: line.split('\t')[1]! }));
	assert.ok(notes.length > 0);
	for (const { blob, path } of notes) {
		assert.match(path, /\/notes\/\d\.json$/);
		if (!/^0+$/.test(blob)) JSON.parse(git(on.home, 'cat-file', 'blob', blob));
	}
});
