// Where the Task Records of a repository are (src/core/task-store.ts): written
// down, in the Memory home from the first record on, and in `.kalfa/` while a
// repository has its records there.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commitHome, projectKey, projectLayerOfKey } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { renderRecord, type TaskRecord } from '../src/core/task-record.ts';
import { archiveOf, changeRecord, copiesIn, listRecords, readPlace, readRecord, scanRecords, taskStore } from '../src/core/task-store.ts';
import { machineNamed } from './helpers.ts';
import { cloned, git } from './space-fixtures.ts';
import { oldPlace, putOldRecord, putRecord } from './task-fixtures.ts';

const BIN = fileURLToPath(new URL('../src/cli/bin.ts', import.meta.url));

const record = (id: string, goal = 'A goal'): Omit<TaskRecord, 'path'> => ({ id, header: { schema: 1, goal, status: 'open', started: '2026-12-01' }, sections: [] });

let env = machineNamed('desk');
beforeEach(() => {
	env = machineNamed('desk');
});

const repo = () => cloned().main;
const layerOf = (root: string) => projectLayerOfKey(memoryHome(env), projectKey(root));
const log = (home: string) => readFileSync(join(home, '.git/logs/HEAD'), 'utf8').trim().split('\n').map((line) => line.slice(line.indexOf('\t') + 1));

test('a repository with no Task Record starts in the Memory home, and that is written down', () => {
	const root = repo();
	assert.equal(taskStore(root, env).layer?.label, 'local/proj');
	assert.equal(readPlace(env, root), undefined, 'a read writes nothing down');
	const path = putRecord(root, record('feat-x'), env);
	assert.equal(path, join(layerOf(root).dir, 'tasks/feat-x.md'));
	const { checkout, key, backup } = readPlace(env, root)!;
	assert.deepEqual({ checkout, key, backup }, { checkout: root, key: 'local/proj', backup: undefined });
	assert.ok(!existsSync(oldPlace(root)));
	assert.match(log(memoryHome(env)).at(-1)!, /task feat-x: a record of a test \(local\/proj\)$/);
	assert.match(readRecord(root, 'feat-x', env)!.header.updated!, /^\d{4}-.*Z$/);
});

test('a stray file in the old place turns no repository back, and a repository with its own records writes nothing in the home', () => {
	const root = repo();
	putRecord(root, record('feat-x'), env);
	putOldRecord(root, record('stray'));
	assert.deepEqual(listRecords(root, env).map((r) => r.id), ['feat-x']);
	assert.equal(readRecord(root, 'stray', env), undefined);

	const old = cloned({}, 'old').main;
	putOldRecord(old, record('feat-old'));
	const before = log(memoryHome(env)).length;
	const path = putRecord(old, record('feat-new'), env);
	assert.equal(path, oldPlace(old, 'tasks', 'feat-new.md'));
	assert.doesNotMatch(readFileSync(path, 'utf8'), /updated/, 'the file is as every kalfa writes it there');
	assert.deepEqual(listRecords(old, env).map((r) => r.id), ['feat-new', 'feat-old']);
	assert.deepEqual([readPlace(env, old), log(memoryHome(env)).length], [undefined, before]);
});

test('a repository whose records all left for the archive starts in the home with their copies in the archive', () => {
	const root = repo();
	const layer = layerOf(root);
	const closed = record('feat-done');
	const copy = renderRecord({ ...closed, header: { ...closed.header, status: 'closed', closed: '2026-12-02' } });
	commitHome(layer.home, {
		write: [
			{ path: join(layer.dir, 'tasks/feat-done.md'), text: copy },
			{ path: join(layer.dir, 'checkpoints/feat-done/20261201T100000Z-auto.md'), text: 'where it stood\n' },
		],
	}, 'an archived record');
	assert.deepEqual([copiesIn(layer), listRecords(root, env)], [['feat-done'], []], 'a copy is no record of the repository');
	putRecord(root, record('feat-x'), env);
	assert.deepEqual(readdirSync(join(layer.dir, 'tasks')), ['feat-x.md']);
	const { tasks, checkpoints } = archiveOf(layer);
	assert.match(readFileSync(join(tasks, 'feat-done.md'), 'utf8'), /\nupdated: .*Z\n---\n/);
	assert.equal(readFileSync(join(checkpoints, 'feat-done/20261201T100000Z-auto.md'), 'utf8'), 'where it stood\n');
	assert.deepEqual(readdirSync(layer.dir).sort(), ['archive', 'tasks'], 'no empty folder stays');
});

test('Sections that close at the same moment are all in the record', async () => {
	const root = repo();
	putRecord(root, record('feat-x'), env);
	const closes = Array.from({ length: 6 }, async (_, n) => {
		const child = spawn(process.execPath, [BIN, 'section', 'close', `s${n}`, '--task', 'feat-x'], { cwd: root, env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'ignore', 'pipe'] });
		child.stdin.end('**Done:** x\n**Decisions:** none\n');
		let said = '';
		child.stderr.on('data', (data) => (said += data));
		const [code] = await once(child, 'close');
		assert.equal(code, 0, said);
	});
	await Promise.all(closes);
	assert.deepEqual(readRecord(root, 'feat-x', env)!.sections.map((s) => s.title).sort(), ['s0', 's1', 's2', 's3', 's4', 's5']);
});

test('a record of the home that cannot be read is left out and named; one in .kalfa/ stops the list, as before', () => {
	const root = repo();
	putRecord(root, record('feat-x'), env);
	const bad = join(layerOf(root).dir, 'tasks/bad.md');
	writeFileSync(bad, '---\nschema: 1\nlater: field\n---\n');
	const { records, problems } = scanRecords(root, env);
	assert.deepEqual(records.map((r) => r.id), ['feat-x']);
	assert.equal(problems.length, 1);
	assert.ok(problems[0]!.startsWith(`${bad}: Task Record is not valid`), problems[0]);

	const old = cloned({}, 'old').main;
	putOldRecord(old, record('feat-old'));
	writeFileSync(oldPlace(old, 'tasks', 'bad.md'), 'no header');
	assert.throws(() => listRecords(old, env), /a Task Record starts with/);
});

test('a repository that gets an origin keeps its records where they are; two of one folder name and no origin cannot share a layer', () => {
	const root = repo();
	putRecord(root, record('feat-x'), env);
	git(root, 'remote', 'set-url', 'origin', 'git@github.com:o/app.git');
	assert.equal(projectKey(root), 'github.com/o/app');
	assert.equal(changeRecord(root, 'feat-x', env, 'go on', (r) => r && { ...r, header: { ...r.header, goal: 'Another' } })!.path, join(memoryHome(env), 'projects/local/proj/tasks/feat-x.md'));

	const twin = repo();
	assert.throws(() => putRecord(twin, record('feat-y'), env), /two repositories without a remote and with one folder name, so both are local\/proj in the Memory home/);
	assert.equal(readPlace(env, twin), undefined);
	git(twin, 'remote', 'set-url', 'origin', 'git@github.com:o/twin.git');
	assert.ok(putRecord(twin, record('feat-y'), env).includes('/github.com/o/twin/'));
});

test('a record in the checkout is put in place whole: who reads it without the lock has the old text or the new one, and never an empty file', () => {
	const root = repo();
	const path = putOldRecord(root, record('here', 'The old goal'));
	const reader = openSync(path, 'r');
	try {
		changeRecord(root, 'here', env, 'a new goal', (before) => ({ ...before!, header: { ...before!.header, goal: 'The new goal' } }));
		assert.equal(readFileSync(reader, 'utf8'), renderRecord(record('here', 'The old goal')));
	} finally {
		closeSync(reader);
	}
	assert.equal(readRecord(root, 'here', env)!.header.goal, 'The new goal');
	assert.deepEqual(readdirSync(oldPlace(root, 'tasks')), ['here.md'], 'nothing is left beside it');
});
