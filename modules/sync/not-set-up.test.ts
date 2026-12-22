// The sync is on by default, so on most machines it is on before it has a
// remote and a key: each of its events is quiet there, and nothing is sent.
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { dispatch } from '../../src/core/dispatcher.ts';
import { main } from '../../src/cli/main.ts';
import { eventTable } from '../../src/core/fast-path.ts';
import { DEFAULT_SETTINGS, loadSettings, type Settings } from '../../src/core/settings.ts';
import { editSettings, turnOff, turnOn } from '../../src/core/settings-edit.ts';
import { loadHomeSync, modules } from '../../src/modules/index.ts';
import { captureIo, gitRepo, tempDir } from '../../test/helpers.ts';
import { runApart } from './background.ts';
import { connect } from './init.ts';
import { isSyncOn, syncTarget } from './settings.ts';
import { syncModule } from './handlers.ts';

const READY: Settings = { schema: 1, modules: [], 'sync-list': ['github.com/o/*'], settings: { sync: { remote: '/nowhere/home.git' } } };

test('each event of the sync is quiet before its setup, and makes no file', async () => {
	const env = { HOME: tempDir(), PATH: process.env.PATH };
	const root = gitRepo();
	const context = { project: { root, file: undefined }, settings: DEFAULT_SETTINGS, env, capabilities: new Set<never>(), homeSync: () => loadHomeSync(env, DEFAULT_SETTINGS) };
	const base = { harness: 'fake', cwd: root, sessionId: 's' };
	const events = [
		{ ...base, name: 'turn.end' as const },
		{ ...base, name: 'section.close' as const, task: 't', section: { title: 'One', parts: new Map() } },
		{ ...base, name: 'task.close' as const, task: 't', record: 'r' },
	];
	const only = new Map([['sync', syncModule]]);
	for (const event of events) {
		const { context: said, notice, block } = await dispatch(event as never, only, context);
		assert.deepEqual([said, notice, block], [[], [], []], event.name);
	}
	assert.deepEqual(eventTable(only.values(), context), [], 'the shim starts no Node for it');
	assert.equal(await loadHomeSync(env, DEFAULT_SETTINGS), undefined, 'a session start asks no remote');
	for (const when of ['now', 'idle'] as const) await runApart(env, when, { after: () => assert.fail('a sync ran') });
	assert.deepEqual(readdirSync(env.HOME), []);
	assert.ok(modules.has('sync'));
});

test('it syncs once it is set up, and not where a person took its name out of the list or turned it off', () => {
	assert.equal(isSyncOn(DEFAULT_SETTINGS), false);
	assert.equal(isSyncOn(READY), false, 'settings from before the defaults that say off');
	assert.equal(isSyncOn({ ...READY, modules: ['sync'] }), true);
	assert.equal(isSyncOn({ ...READY, 'modules-off': ['sync'] }), false);
	assert.equal(isSyncOn({ ...READY, modules: ['sync'], settings: {} }), false);
});

test('the setup works with the Module on by default, and turns on one that was off', async () => {
	const env = { HOME: tempDir(), PATH: process.env.PATH };
	const io = captureIo(tempDir(), env);
	assert.equal(await main(['sync', 'init'], io), 0);
	assert.match(io.stdout.join('\n'), /Still missing:\n--remote/);
	editSettings(env, (settings) => turnOff(settings, 'sync'));
	connect(env, ['github.com/o/*'], { remote: { url: '/nowhere/home.git' } as never });
	const settings = loadSettings(env);
	assert.deepEqual([settings.modules, settings['modules-off'], isSyncOn(settings), syncTarget(env)?.remote.url], [['sync'], undefined, true, '/nowhere/home.git']);
	editSettings(env, (file) => turnOff(file, 'sync'));
	assert.equal(isSyncOn(loadSettings(env)), false);
	editSettings(env, (file) => turnOn(file, 'sync'));
	assert.equal(isSyncOn(loadSettings(env)), true);
	assert.equal(existsSync(join(env.HOME, '.local', 'share', 'kalfa', 'memory-shared')), false);
});
