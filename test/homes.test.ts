// The two Memory homes of a machine: which one a project's memory is in, and
// that nothing but homes.ts decides it.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HOMES = join('src', 'core', 'memory', 'homes.ts');

/** The files of kalfa's program, without its tests. */
const sources = (): string[] =>
	['src', 'modules'].flatMap((dir) => (readdirSync(join(ROOT, dir), { recursive: true }) as string[]).map((name) => join(dir, name))).filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'));

test('only homes.ts names a Memory home from the environment; all other code takes it from a layer or from a place', () => {
	const named = sources().filter((path) => path !== HOMES && /\bmemoryHome\b/.test(readFileSync(join(ROOT, path), 'utf8')));
	assert.deepEqual(named, [], 'ask for the home of a layer (layer.home) or of the session (placeOf) instead');
	assert.match(readFileSync(join(ROOT, HOMES), 'utf8'), /export function memoryHome\(/, 'the name this test looks for is still the one in use');
});
