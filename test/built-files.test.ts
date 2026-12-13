// A build that goes live under the processes that run the one before.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type BuiltFile, ENTRY, putBuild } from '../src/core/built-files.ts';
import { tempDir } from './helpers.ts';

const build = (version: string): BuiltFile[] => [
	{ path: ENTRY, content: `entry ${version}`, program: true },
	{ path: 'chunks/same-1.mjs', content: 'same' },
	{ path: `chunks/part-${version}.mjs`, content: `part ${version}` },
	{ path: 'adapters/claude/probe', content: 'probe', program: true },
];
const at = (hours: number) => new Date(Date.UTC(2026, 0, 1, hours));
const chunks = (dist: string) => readdirSync(join(dist, 'chunks')).sort();

test('a build puts its files in place whole, the programs to be run, and leaves nothing else', () => {
	const dist = join(tempDir(), 'dist');
	putBuild(dist, build('a'), at(0));
	assert.deepEqual(readdirSync(dist).sort(), ['adapters', 'chunks', ENTRY]);
	assert.equal(readFileSync(join(dist, ENTRY), 'utf8'), 'entry a');
	const mode = (path: string) => statSync(join(dist, path)).mode & 0o777;
	assert.deepEqual([ENTRY, 'adapters/claude/probe', 'chunks/same-1.mjs'].map(mode), [0o755, 0o755, 0o644]);
});

test('a process of the build before still finds its chunks; those of older builds go, unless builds follow each other within the hour', () => {
	const dist = join(tempDir(), 'dist');
	putBuild(dist, build('a'), at(0));
	putBuild(dist, build('b'), at(10));
	assert.deepEqual(chunks(dist), ['part-a.mjs', 'part-b.mjs', 'same-1.mjs']);
	putBuild(dist, build('c'), at(20));
	assert.deepEqual(chunks(dist), ['part-b.mjs', 'part-c.mjs', 'same-1.mjs'], 'a is two builds old');
	putBuild(dist, build('d'), new Date(at(20).getTime() + 60_000));
	assert.deepEqual(chunks(dist), ['part-b.mjs', 'part-c.mjs', 'part-d.mjs', 'same-1.mjs'], 'a process of b can have started a minute ago');
	putBuild(dist, build('e'), at(30));
	assert.deepEqual(chunks(dist), ['part-d.mjs', 'part-e.mjs', 'same-1.mjs']);
});

test('a build that stops half-way leaves the entry of the one before, with its chunks', () => {
	const dist = join(tempDir(), 'dist');
	putBuild(dist, build('a'), at(0));
	// A folder where a chunk should go stops the build after some of its files.
	mkdirSync(join(dist, 'chunks', 'part-b.mjs', 'in-the-way'), { recursive: true });
	assert.throws(() => putBuild(dist, build('b'), at(10)));
	assert.equal(readFileSync(join(dist, ENTRY), 'utf8'), 'entry a');
	assert.ok(existsSync(join(dist, 'chunks', 'part-a.mjs')));
});

test('a dist/ with one file, from before the chunks, takes a build with chunks', () => {
	const dist = tempDir();
	writeFileSync(join(dist, ENTRY), 'one file');
	putBuild(dist, build('a'));
	assert.deepEqual(chunks(dist), ['part-a.mjs', 'same-1.mjs']);
});
