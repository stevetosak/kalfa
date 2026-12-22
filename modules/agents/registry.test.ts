// kalfa agents add and remove: the registry of the right home, with its
// comments, and what each refuses.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { registryPath } from '../../src/core/agents.ts';
import { commitHome } from '../../src/core/memory/home.ts';
import { memoryHome } from '../../src/core/memory/homes.ts';
import { settingsPath } from '../../src/core/settings.ts';
import { captureIo, gitRepo, tempDir } from '../../test/helpers.ts';
import { openThread, writeThread } from './threads.ts';

const KEY = 'github.com/someone/web-app';

function repoOf(remote?: string): string {
	const root = gitRepo();
	if (remote) execFileSync('git', ['-C', root, 'remote', 'add', 'origin', remote]);
	return root;
}

function machine(registry?: string, settings?: string) {
	const env = { HOME: tempDir() };
	const home = memoryHome(env);
	const path = registryPath(home);
	if (registry) commitHome(home, { write: [{ path, text: registry }] }, 'a registry');
	if (settings) {
		mkdirSync(dirname(settingsPath(env)), { recursive: true });
		writeFileSync(settingsPath(env), settings);
	}
	const kalfa = async (cwd: string, ...args: string[]) => {
		const io = captureIo(cwd, env);
		const code = await main(['agents', ...args], io);
		return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n'), json: () => JSON.parse(io.stdout.join('\n')) };
	};
	return { env, home, path, kalfa, text: () => readFileSync(path, 'utf8') };
}

test('an Agent is added for the repository of a folder, shown by the list, refused a second time, and removed', async () => {
	const { kalfa, path, text } = machine();
	const root = repoOf('git@github.com:Someone/Web-App.git');
	mkdirSync(join(root, 'src'));
	const dry = (await kalfa(tempDir(), 'add', join(root, 'src'), '--dry-run', '--json')).json();
	assert.equal(existsSync(path), false);
	const done = (await kalfa(tempDir(), 'add', join(root, 'src'), '--json')).json();
	assert.deepEqual(done, { schema: 2, action: 'add', written: true, agent: { name: 'web-app', store: KEY, systems: [] }, registry: path, shared: false, notes: [] });
	assert.deepEqual({ ...dry, written: true }, done);
	assert.equal(text(), `schema: 1\nagents:\n  web-app:\n    store: ${KEY}\n`);
	assert.deepEqual((await kalfa(root, 'list', '--json')).json().agents, [done.agent]);

	for (const again of [[root], [KEY], ['.', '--name', 'other']]) {
		const { code, json } = await kalfa(root, 'add', ...again, '--json');
		assert.deepEqual([code, json().written, json().refused.reason], [1, false, 'owned']);
	}
	const gone = (await kalfa(root, 'remove', 'web-app', '--json')).json();
	assert.deepEqual([gone.action, gone.written, gone.agent], ['remove', true, done.agent]);
	assert.deepEqual((await kalfa(root, 'list', '--json')).json().agents, []);
	assert.equal((await kalfa(root, 'add')).code, 0, 'the repository here, without an argument');
});

test('the comments and the order of the registry stay', async () => {
	const before = `# who owns what\nschema: 1\nagents:\n  # the first\n  one:\n    store: github.com/a/one # its repository\n    systems: [dns]\n  two:\n    store: github.com/a/two\n`;
	const { kalfa, text } = machine(before);
	await kalfa(tempDir(), 'add', KEY);
	assert.equal(text(), `${before}  web-app:\n    store: ${KEY}\n`);
	await kalfa(tempDir(), 'remove', 'web-app');
	assert.equal(text(), before);
});

test('what cannot be an Agent is refused with its reason', async () => {
	const { kalfa } = machine(`schema: 1\nagents:\n  web-app:\n    store: github.com/a/one\n`);
	const plain = tempDir();
	const refused = async (reason: string, ...args: string[]) => {
		const { code, err, json } = await kalfa(plain, ...args, '--json');
		assert.deepEqual([code, json().refused.reason], [1, reason], args.join(' '));
		assert.ok(err.includes(json().refused.message));
	};
	await refused('name-taken', 'add', KEY);
	await refused('no-repository', 'add', plain);
	await refused('no-repository', 'add', join(plain, 'nothing'));
	await refused('no-repository', 'add', 'src/web');
	await refused('no-repository', 'add', 'github.com/../x');
	await refused('no-repository', 'add', 'x'.repeat(5000));
	await refused('no-name', 'add', 'github.com/a/123');
	await refused('unknown-agent', 'remove', 'nobody');
	for (const args of [['add', KEY, '--name', 'Not One'], ['add', 'a', 'b'], ['add', ''], ['remove'], ['remove', '../x'], ['add', KEY, '--other']]) assert.equal((await kalfa(plain, ...args)).code, 2, args.join(' '));
	assert.equal((await kalfa(plain, 'add', KEY, '--name', 'web')).code, 0);
});

test('a repository without a remote has its folder as the key, and a worktree the key of its main checkout', async () => {
	const { kalfa } = machine();
	const root = repoOf();
	execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init']);
	const tree = join(tempDir(), 'tree');
	execFileSync('git', ['-C', root, 'worktree', 'add', '-q', tree]);
	const { agent, notes } = (await kalfa(tree, 'add', '--json')).json();
	assert.equal(agent.store, `local/${basename(root).toLowerCase()}`);
	assert.match(notes.join(), /no origin remote/);
});

test('an Agent with a live request thread stays, on either side of it, and the refusal names the thread', async () => {
	const { kalfa, home, text } = machine('schema: 1\nagents:\n  one:\n    store: github.com/a/one\n  two:\n    store: github.com/a/two\n  three:\n    store: github.com/a/three\n');
	const thread = openThread({ id: 'please', home, summary: 'Please', from: { agent: 'one' }, to: 'two', text: 'Do it.', at: new Date().toISOString() });
	writeThread(thread, 'a request');
	const before = text();
	for (const name of ['one', 'two']) {
		const { code, json } = await kalfa(tempDir(), 'remove', name, '--json');
		assert.deepEqual([code, json().refused.reason, json().refused.threads], [1, 'live-threads', ['please']]);
	}
	assert.equal(text(), before);
	assert.equal((await kalfa(tempDir(), 'remove', 'three')).code, 0);
	writeThread({ ...thread, status: 'dropped' }, 'dropped');
	assert.equal((await kalfa(tempDir(), 'remove', 'two')).code, 0);
	assert.ok(existsSync(join(home, 'requests', 'please.yaml')), 'the thread stays');
});

test('with two homes the Agent goes where its repository belongs, and a name is free only when neither home has it', async () => {
	const { env, kalfa, path } = machine(undefined, 'schema: 1\nmodules-off: [agents]\nsync-list: [github.com/someone/*]\n');
	const shared = (await kalfa(tempDir(), 'add', KEY, '--json')).json();
	const local = (await kalfa(tempDir(), 'add', 'github.com/client/shop', '--json')).json();
	assert.deepEqual([shared.shared, local.shared, local.registry], [true, false, path]);
	assert.notEqual(shared.registry, path);
	assert.ok(shared.registry.startsWith(env.HOME));
	const { json, err } = await kalfa(tempDir(), 'add', 'github.com/someone/shop', '--json');
	assert.equal(json().refused.reason, 'name-taken');
	assert.doesNotMatch(err, /client/, 'the repository of the other home is not named');
	assert.equal((await kalfa(tempDir(), 'remove', 'shop', '--json')).json().registry, path);
});
