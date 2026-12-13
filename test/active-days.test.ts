import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { activeDays, daysIn, layerDaysDir, localDay, markActiveDay } from '../src/core/active-days.ts';
import type { SessionStartSource } from '../src/core/events.ts';
import { commitHome, projectKey, projectLayerOfKey } from '../src/core/memory/home.ts';
import { homeLockPath } from '../src/core/memory/home-lock.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { renderRecord } from '../src/core/task-record.ts';
import { readPlace } from '../src/core/task-store.ts';
import { coreModule } from '../src/modules/core.ts';
import { gitRepo, machineNamed } from './helpers.ts';
import { putOldRecord, putRecord } from './task-fixtures.ts';

// A zone east of UTC, so that near midnight the local day and the UTC day differ (CI runs in UTC).
process.env.TZ = 'Europe/Skopje';

function git(root: string, args: string[], committed?: string, authored = committed): void {
	const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
	if (committed) Object.assign(env, { GIT_COMMITTER_DATE: committed, GIT_AUTHOR_DATE: authored });
	execFileSync('git', ['-C', root, ...args], { env, stdio: 'ignore' });
}

/** A repository with a first commit at `committed`; it ignores `.kalfa/` unless told not to. */
function repo(committed: string, ignoresKalfa = true): string {
	const root = realpathSync(gitRepo({ 'kalfa.yaml': 'schema: 1\n', ...(ignoresKalfa && { '.gitignore': '.kalfa/\n' }) }));
	git(root, ['add', '.']);
	git(root, ['commit', '-q', '-m', 'first'], committed);
	return root;
}

const commit = (root: string, committed: string, authored = committed) => git(root, ['commit', '-q', '--allow-empty', '-m', committed], committed, authored);
const recorded = (root: string) => readFileSync(join(root, '.kalfa/active-days'), 'utf8');

const env = machineNamed('desk');
const layerOf = (root: string) => projectLayerOfKey(memoryHome(env), projectKey(root));
const TASK = { id: 'feat-x', header: { schema: 1 as const, goal: 'g', status: 'open' as const, started: '2026-11-01' }, sections: [] };
/** `repo`, with a Task Record in the Memory home. */
function homeRepo(committed: string, ignoresKalfa?: boolean): string {
	const root = repo(committed, ignoresKalfa);
	putRecord(root, TASK, env);
	return root;
}
/** `repo`, with a Task Record that is still in the checkout. */
function oldRepo(committed: string): string {
	const root = repo(committed);
	putOldRecord(root, TASK);
	return root;
}

const start = (root: string, source: SessionStartSource) =>
	coreModule.handlers['session.start']!(
		{ harness: 'fake', cwd: root, name: 'session.start', source },
		{ project: { root, file: { schema: 1, modules: [], plans: [], settings: {} } }, settings: { schema: 1, modules: [] }, env, capabilities: new Set() },
	);

test('a day is the local date, not the UTC one', () => {
	assert.equal(localDay(new Date('2026-11-21T23:30:00Z')), '2026-11-22');
});

const NIGHT = new Date('2026-11-21T23:30:00Z');
const MORNING = new Date('2026-11-22T10:00:00Z');
const NEXT = new Date('2026-11-23T10:00:00Z');

test('a session start records its local day once, in the layer file of its machine', () => {
	const root = homeRepo('2026-11-01T10:00:00Z');
	for (const at of [NIGHT, MORNING, NEXT]) markActiveDay(root, env, at);
	assert.equal(readFileSync(join(layerDaysDir(layerOf(root)), 'desk'), 'utf8'), '2026-11-22\n2026-11-23\n');
	assert.ok(!existsSync(join(root, '.kalfa')));
});

test('each machine writes its own file, and the days of all are read', () => {
	const root = homeRepo('2026-11-01T10:00:00Z');
	const other = machineNamed('lap', env.HOME);
	markActiveDay(root, env, MORNING);
	markActiveDay(root, other, MORNING);
	markActiveDay(root, other, NEXT);
	assert.deepEqual(readdirSync(layerDaysDir(layerOf(root))), ['desk', 'lap'], 'a day that one machine has is not written again by another');
	assert.deepEqual(daysIn(join(layerDaysDir(layerOf(root)), 'lap')), ['2026-11-23']);
	assert.deepEqual(activeDays(root, env), ['2026-11-01', '2026-11-22', '2026-11-23']);
});

test('a repository that still has its Task Records has its days there too', () => {
	const root = oldRepo('2026-11-01T10:00:00Z');
	for (const at of [NIGHT, MORNING, NEXT]) markActiveDay(root, env, at);
	assert.equal(recorded(root), '2026-11-22\n2026-11-23\n');
	assert.ok(!existsSync(layerDaysDir(layerOf(root))));
});

test('a repository with no Task Record records no day in the home', () => {
	const root = repo('2026-11-01T10:00:00Z');
	markActiveDay(root, env, NIGHT);
	assert.ok(!existsSync(layerOf(root).dir) && !existsSync(join(root, '.kalfa')));
	assert.deepEqual(activeDays(root, env), ['2026-11-01']);
});

test('a session start does not wait for a home that another process holds, and loses that day alone', () => {
	const root = homeRepo('2026-11-01T10:00:00Z');
	const lock = new DatabaseSync(homeLockPath(memoryHome(env)));
	lock.exec('BEGIN EXCLUSIVE');
	const before = Date.now();
	markActiveDay(root, env, NIGHT);
	assert.ok(Date.now() - before < 2000, 'it waits a moment, not the whole lock wait');
	lock.close();
	assert.deepEqual(activeDays(root, env), ['2026-11-01']);
	markActiveDay(root, env, NEXT);
	assert.deepEqual(activeDays(root, env), ['2026-11-01', '2026-11-23']);
});

test('a repository with no record of its own records no day, also when the home has copies of closed ones from another clone, which stay where they are', () => {
	const root = repo('2026-11-01T10:00:00Z');
	const layer = layerOf(root);
	const copy = join(layer.dir, 'tasks', 'feat-done.md');
	commitHome(layer.home, { write: [{ path: copy, text: renderRecord({ ...TASK, header: { ...TASK.header, status: 'closed', closed: '2026-11-02' } }) }] }, 'the copy of a closed record');
	markActiveDay(root, env, NIGHT);
	assert.deepEqual(readdirSync(layer.dir, { recursive: true }).sort(), ['tasks', join('tasks', 'feat-done.md')]);
	assert.equal(readPlace(env, root), undefined);
});

test('every session start records the day, whatever started it', async () => {
	for (const source of ['startup', 'clear', 'resume', 'compact', 'fork'] as const) {
		const root = homeRepo('2026-11-01T10:00:00Z');
		await start(root, source);
		assert.deepEqual(daysIn(join(layerDaysDir(layerOf(root)), 'desk')), [localDay(new Date())], source);
	}
});

test('a checkout where git does not ignore .kalfa/ gets nothing written, and the session start goes on', async () => {
	const root = repo('2026-11-01T10:00:00Z', false);
	const path = putOldRecord(root, TASK);
	assert.doesNotThrow(() => markActiveDay(root, env));
	await assert.doesNotReject(async () => start(root, 'startup'));
	assert.deepEqual(readdirSync(join(root, '.kalfa'), { recursive: true }).sort(), ['tasks', join('tasks', basename(path))]);
	assert.deepEqual(activeDays(root, env), ['2026-11-01'], 'the commit days still count');
});

/**
 * Commits on 11-02 (two), on 11-04, on 11-05 on a branch that is not checked
 * out, and on 11-07 local time (23:30 UTC on 11-06), authored on 10-01;
 * sessions on 11-03 and 11-04.
 */
function busyRepo(): string {
	const root = homeRepo('2026-11-02T09:00:00Z');
	commit(root, '2026-11-02T15:00:00Z');
	git(root, ['checkout', '-q', '-b', 'side']);
	commit(root, '2026-11-05T09:00:00Z');
	git(root, ['checkout', '-q', '-']);
	commit(root, '2026-11-04T09:00:00Z');
	commit(root, '2026-11-06T23:30:00Z', '2026-10-01T09:00:00Z');
	markActiveDay(root, env, new Date('2026-11-03T10:00:00Z'));
	markActiveDay(root, env, new Date('2026-11-04T10:00:00Z'));
	return root;
}

test('the Active days join the session days and the commit days of every branch, sorted, each once', () => {
	assert.deepEqual(activeDays(busyRepo(), env), ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-07']);
});

test('since keeps that local day and the later ones', () => {
	const root = busyRepo();
	assert.deepEqual(activeDays(root, env, '2026-11-04'), ['2026-11-04', '2026-11-05', '2026-11-07']);
	assert.deepEqual(activeDays(root, env, '2026-11-07'), ['2026-11-07'], 'a commit at 00:30 local time is on its local day');
	assert.deepEqual(activeDays(root, env, '2026-11-08'), []);
});
