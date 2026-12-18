// Where a hook gets Node from when its PATH has none: the harness was started by
// an app and not by a shell (macOS: /usr/bin:/bin:/usr/sbin:/sbin).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { forgetHookNode, hookNodeLine, hookNodePath, recordHookNode } from '../src/core/hook-node.ts';
import { pathOf, tempDir } from './helpers.ts';

const STARTER = 'src/cli/kalfa-node.sh';
const start = (env: NodeJS.ProcessEnv) => spawnSync('/bin/sh', [STARTER, '-p', '"node ran"'], { env, encoding: 'utf8' });

/** A Node that only says its name. */
function fakeNode(dir: string, name: string): string {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'node'), `#!/bin/sh\necho "${name}"\n`);
	chmodSync(join(dir, 'node'), 0o755);
	return join(dir, 'node');
}

test('install records the Node as PATH names it, and only once; uninstall removes the record', () => {
	const home = tempDir();
	const bin = join(home, 'bin');
	mkdirSync(bin);
	symlinkSync(process.execPath, join(bin, 'node'));
	const env = { HOME: home, PATH: `/nowhere:${bin}` };
	assert.match(recordHookNode(env, true)[0]!, /^the hooks' Node: /);
	assert.equal(existsSync(hookNodePath(env)), false, 'a dry run writes nothing');
	recordHookNode(env, false);
	assert.equal(readFileSync(hookNodePath(env), 'utf8'), `${join(bin, 'node')}\n${process.execPath}\n`, 'the link, which outlives an update of the file behind it, then the file');
	assert.deepEqual(recordHookNode(env, false), []);

	fakeNode(join(home, 'other'), 'another Node');
	recordHookNode({ ...env, PATH: join(home, 'other') }, false);
	assert.equal(readFileSync(hookNodePath(env), 'utf8'), `${process.execPath}\n`, 'a Node on PATH that is not this one does not count');

	assert.equal(forgetHookNode(env, false).length, 1);
	assert.equal(existsSync(hookNodePath(env)), false);
	assert.deepEqual(forgetHookNode(env, false), []);
});

test("doctor's line: recorded, not recorded, gone", () => {
	const env = { HOME: tempDir(), PATH: dirname(process.execPath) };
	assert.match(hookNodeLine(env), /problem: not recorded.*run kalfa setup install/);
	recordHookNode(env, false);
	assert.match(hookNodeLine(env), /\(used when the PATH of a hook has none\)$/);
	writeFileSync(hookNodePath(env), '/nowhere/node\n');
	assert.equal(hookNodeLine(env), 'problem: the recorded Node is gone (/nowhere/node); run kalfa setup install');
});

test('a hook runs KALFA_NODE, else the Node on PATH, else the recorded one; with none it says what to do', () => {
	const home = tempDir();
	const bare = { HOME: home, PATH: pathOf() };
	const none = start(bare);
	assert.equal(none.status, 127);
	assert.match(none.stderr, /^kalfa: no Node for this hook: PATH has none .* Run kalfa setup install in a shell that finds node\.\n$/);

	recordHookNode({ HOME: home, PATH: dirname(process.execPath) }, false);
	assert.equal(start(bare).stdout, 'node ran\n', 'the recorded one');
	const path = dirname(fakeNode(join(home, 'on-path'), 'the Node on PATH'));
	assert.equal(start({ ...bare, PATH: path }).stdout, 'the Node on PATH\n');
	const named = fakeNode(join(home, 'named'), 'KALFA_NODE');
	assert.equal(start({ ...bare, PATH: path, KALFA_NODE: named }).stdout, 'KALFA_NODE\n');
	// sh says 127 on Linux and 126 on macOS.
	assert.match(String(start({ ...bare, KALFA_NODE: '/nowhere/node' }).status), /^12[67]$/, 'a KALFA_NODE that is gone does not fall back');

	writeFileSync(hookNodePath(bare), `/nowhere/node\n${process.execPath}\n`);
	assert.equal(start(bare).stdout, 'node ran\n', 'the first recorded one that is there');
	writeFileSync(hookNodePath(bare), '/nowhere/node\n');
	assert.match(start(bare).stderr, /names none that is there/);
});
