// A Task that a command names and that is not here (src/core/task-arrival.ts):
// when the sync is asked for it, and when it cannot bring it, so that nothing
// waits. modules/sync/task-arrival.slow.test.ts has the same with two machines.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HomeSync } from '../src/core/home-sync.ts';
import { commitHome } from '../src/core/memory/home.ts';
import { findTask } from '../src/core/task-arrival.ts';
import type { TaskRecord } from '../src/core/task-record.ts';
import { archiveChange, taskStore } from '../src/core/task-store.ts';
import { gitRepo, tempDir } from './helpers.ts';
import { git } from './space-fixtures.ts';
import { putOldRecord, putRecord } from './task-fixtures.ts';

const record = (id: string): Omit<TaskRecord, 'path'> => ({ id, header: { schema: 1, goal: 'A goal', status: 'open', started: '2026-12-01' }, sections: [] });

/** A machine that shares the projects of `o`, or one with a single Memory home. */
function machine(list = 'sync-list: [github.com/o/*]\n'): NodeJS.ProcessEnv {
	const HOME = tempDir();
	mkdirSync(join(HOME, '.config', 'kalfa'), { recursive: true });
	writeFileSync(join(HOME, '.config', 'kalfa', 'config.yaml'), `schema: 1\nmachine: desk\n${list}`);
	return { HOME, PATH: process.env.PATH };
}

function repoOf(owner: string): string {
	const repo = gitRepo();
	git(repo, 'remote', 'add', 'origin', `git@github.com:${owner}/app.git`);
	return repo;
}

/** A sync that does `work` when a command asks for it, and how often one did. */
function syncThat(work: () => string | undefined) {
	const sync = { asked: 0, of: async () => ({ receive: async () => (sync.asked++, work()) }) as unknown as HomeSync };
	return sync;
}

test('a Task that is not here is looked for once more after a sync, and what stood in the way of that is in the answer', async () => {
	const [env, root] = [machine(), repoOf('o')];
	const brings = syncThat(() => void putRecord(root, record('feat-x'), env));
	assert.equal((await findTask(root, 'feat-x', env, brings.of)).record?.header.goal, 'A goal');
	assert.equal((await findTask(root, 'feat-x', env, brings.of)).record?.id, 'feat-x');
	assert.equal(brings.asked, 1, 'one that is here asks for no sync');

	assert.deepEqual(await findTask(root, 'feat-y', env, syncThat(() => undefined).of), { record: undefined });
	const { record: none, missing } = await findTask(root, 'feat-y', env, syncThat(() => 'Shared home: the reason.').of);
	assert.equal(none, undefined);
	assert.equal(missing, "no Task Record 'feat-y' on this machine, and another one can have it, since not all that the others sent is here. Shared home: the reason.");
});

test('no sync is asked for where it can bring no Task', async () => {
	const shared = machine();
	const [app, archived, inCheckout] = [repoOf('o'), repoOf('o'), repoOf('o')];
	putRecord(archived, record('feat-x'), shared);
	const { layer } = taskStore(archived, shared);
	commitHome(layer!.home, archiveChange(layer!, ['feat-x']), 'archive');
	const old = machine();
	putOldRecord(inCheckout, record('feat-old'));
	const sync = syncThat(() => 'it was asked');
	for (const [where, root, env] of [
		['a Local project', repoOf('someone'), shared],
		['a Task in the archive', archived, shared],
		['records that are still in the checkout', inCheckout, old],
		['a machine with one Memory home', app, machine('')],
	] as const) assert.deepEqual([await findTask(root, 'feat-x', env, sync.of), sync.asked], [{ record: undefined }, 0], where);
	assert.deepEqual(await findTask(app, 'feat-z', shared, async () => undefined), {}, 'a machine whose sync is not on');
	assert.deepEqual(await findTask(app, 'feat-z', shared, undefined), { record: undefined });
});
