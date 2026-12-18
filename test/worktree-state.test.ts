import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { taskCommand } from '../src/cli/commands/task.ts';
import { writeCheckpoint } from '../src/core/checkpoint.ts';
import { activeDays, daysIn, layerDaysDir, localDay, markActiveDay } from '../src/core/active-days.ts';
import { thisMachine } from '../src/core/machine-name.ts';
import { mainCheckout } from '../src/core/private-dir.ts';
import { lastActivity, markSession } from '../src/core/recap.ts';
import { projectKey, projectLayerOfKey } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { listRecords, readRecord } from '../src/core/task-store.ts';
import { setWake, wakePath } from '../src/core/wake.ts';
import { coreModule } from '../src/modules/core.ts';
import { plannerModule } from '../modules/planner/handlers.ts';
import { fakeAdapter, registry } from './fakes.ts';
import { captureIo, gitRepo, otherNames, tempDir } from './helpers.ts';
import { putOldRecord } from './task-fixtures.ts';

/** A repository with one commit and a worktree on `feat/side` next to it. */
function repoWithWorktree() {
	const main = realpathSync(gitRepo({ 'kalfa.yaml': 'schema: 1\n', '.gitignore': '.kalfa/\n' }));
	const git = (...args: string[]) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });
	git('add', 'kalfa.yaml', '.gitignore');
	git('commit', '-q', '-m', 'init');
	const worktree = join(realpathSync(tempDir()), 'side');
	git('worktree', 'add', '-q', '-b', 'feat/side', worktree);
	return { main, worktree };
}

const env = { HOME: tempDir() };
const task = taskCommand(new Map([['fake', fakeAdapter]]), registry(coreModule, plannerModule));
const CHECKPOINT = { task: 'feat-side', trigger: 'manual', at: '2026-11-13T10:00:00.000Z', summary: 'Where it stood.' };

test('a worktree and its main checkout have the same Task Records, Checkpoints and Active days, in their layer, and the same session stamp', async () => {
	const { main, worktree } = repoWithWorktree();
	assert.equal(mainCheckout(worktree), main);
	assert.equal(mainCheckout(main), main);
	const layer = projectLayerOfKey(memoryHome(env), projectKey(main));

	await task.run(['start', '--done-when', 'it works', 'Side work'], captureIo(worktree, env));
	assert.equal(readRecord(main, 'feat-side', env)?.path, join(layer.dir, 'tasks/feat-side.md'));
	assert.deepEqual(listRecords(worktree, env).map((r) => r.id), ['feat-side'], 'the worktree reads the same records');

	const checkpoint = writeCheckpoint(worktree, CHECKPOINT, env);
	assert.ok(checkpoint.startsWith(join(layer.dir, 'checkpoints/feat-side/')), checkpoint);

	markActiveDay(worktree, env);
	assert.deepEqual(daysIn(join(layerDaysDir(layer), thisMachine(env)!)), [localDay(new Date())]);
	assert.ok(activeDays(main, env).includes(localDay(new Date())), 'the main checkout sees the worktree session day');

	markSession(worktree);
	assert.ok(existsSync(join(main, '.kalfa/last-session')));
	assert.ok(lastActivity(main, env), 'the main checkout sees the worktree session');
	assert.ok(!existsSync(join(worktree, '.kalfa')));
});

test('a worktree of a repository that still has its Task Records writes them to the main checkout', async () => {
	const { main, worktree } = repoWithWorktree();
	putOldRecord(main, { id: 'old', header: { schema: 1, goal: 'old', status: 'open', started: '2026-10-01' }, sections: [] });
	await task.run(['start', '--done-when', 'it works', 'Side work'], captureIo(worktree, env));
	assert.equal(readRecord(main, 'feat-side', env)?.path, join(main, '.kalfa/tasks/feat-side.md'));
	assert.deepEqual(listRecords(worktree, env).map((r) => r.id), ['feat-side', 'old']);
	const checkpoint = writeCheckpoint(worktree, CHECKPOINT, env);
	assert.ok(checkpoint.startsWith(join(main, '.kalfa/checkpoints/feat-side/')), checkpoint);
	markActiveDay(worktree, env);
	assert.deepEqual(daysIn(join(main, '.kalfa/active-days')), [localDay(new Date())]);
	assert.ok(!existsSync(join(worktree, '.kalfa')));
});

test('the main checkout has the name it has on disk, whatever name it was asked by', () => {
	const { main } = repoWithWorktree();
	for (const nameOf of otherNames) assert.equal(mainCheckout(nameOf(main)), main);
});

test('the wake markers stay in each checkout, where the hook shim looks', () => {
	const { main, worktree } = repoWithWorktree();
	setWake(worktree, 'session.start', 's1', 'core', {});
	assert.equal(wakePath(worktree, 'session.start', 's1'), join(worktree, '.kalfa/wake/session.start.s1'));
	assert.ok(existsSync(wakePath(worktree, 'session.start', 's1')));
	assert.ok(!existsSync(join(main, '.kalfa/wake')));
});
