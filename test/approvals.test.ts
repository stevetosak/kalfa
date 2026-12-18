// An approval in a `module.yaml` is a command line, so its name must be one that
// runs; and what is allowed by its old name is allowed by its new one too, else
// an agent gets a question for the same command (ADR 0007).
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { commands } from '../src/cli/main.ts';
import { find, onceAlone } from '../src/cli/tree.ts';

const folder = fileURLToPath(new URL('../modules/', import.meta.url));
const allowed = readdirSync(folder)
	.map((name) => join(folder, name, 'module.yaml'))
	.filter((path) => existsSync(path))
	.flatMap((path) => (parse(readFileSync(path, 'utf8')) as { commands?: { allow?: string[] } }).commands?.allow ?? [])
	.filter((line) => line.startsWith('kalfa '))
	.map((line) => line.slice('kalfa '.length));

/** The command that an approval is for, and whether the approval has an old name of it. */
function commandOf(line: string) {
	const words = line.replace(/\*$/, '').trim().split(/\s+/);
	const found = onceAlone(commands, words) ?? find(commands, words);
	return found.kind === 'command' ? { name: found.entry.name, isOld: found.old !== undefined } : undefined;
}

test('each approval is for a command of kalfa, and one of an old name has its new one beside it', () => {
	assert.ok(allowed.length > 20, 'the approvals are read');
	assert.deepEqual(allowed.filter((line) => !commandOf(line)), []);
	const found = allowed.map((line) => commandOf(line)!);
	const today = new Set(found.filter(({ isOld }) => !isOld).map(({ name }) => name));
	assert.deepEqual(found.filter(({ name, isOld }) => isOld && !today.has(name)), []);
});

test("no approval reaches the release of a request, which is the Operator's", () => {
	const patterns = allowed.map((line) => new RegExp(`^${line.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`));
	for (const command of ['agents request release x', 'request release x']) assert.ok(!patterns.some((pattern) => pattern.test(command)), command);
});
