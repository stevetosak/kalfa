// A file that several processes write at one moment, as two sessions do that
// start together.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from './helpers.ts';

const MODULE = new URL('../src/core/whole-file.ts', import.meta.url).href;
const TIMES = 300;

/** A process that writes the file many times, once it is told to; gives its exit code and what it said. */
function writer(path: string, word: string) {
	const text = `import { writeWhole } from ${JSON.stringify(MODULE)}; process.stdin.once('data', () => { for (let i = 0; i < ${TIMES}; i++) writeWhole(${JSON.stringify(path)}, ${JSON.stringify(word)}.repeat(1000)); process.exit(); }); console.log('ready');`;
	const child = spawn(process.execPath, ['--input-type=module', '-e', text], { stdio: ['pipe', 'pipe', 'pipe'] });
	let err = '';
	child.stderr.on('data', (data) => (err += data));
	return {
		ready: new Promise((resolve) => child.stdout.once('data', resolve)),
		begin: () => child.stdin.write('go'),
		end: new Promise<{ code: number | null; err: string }>((resolve) => child.once('close', (code) => resolve({ code, err }))),
	};
}

test('two processes that write one file at the same moment both succeed, and leave the whole text of one and nothing beside it', async () => {
	const dir = tempDir();
	const path = join(dir, 'folder', 'file');
	const writers = ['a', 'b'].map((word) => writer(path, word));
	await Promise.all(writers.map(({ ready }) => ready));
	for (const { begin } of writers) begin();
	for (const { code, err } of await Promise.all(writers.map(({ end }) => end))) assert.deepEqual([code, err], [0, '']);
	assert.match(readFileSync(path, 'utf8'), /^(?:a{1000}|b{1000})$/);
	assert.deepEqual(readdirSync(join(dir, 'folder')), ['file']);
});
