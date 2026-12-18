// Each old name of a command gives what its new one gives (ADR 0007). The names
// come from the tree, so a new old name fails here until it has a step. Machines
// that are filled alike take the same steps, one by the new names and the
// others by the old ones.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commands } from '../src/cli/main.ts';
import { entriesOf, find, onceAlone } from '../src/cli/tree.ts';
import { as, filled, LOCAL, threadOf } from './homes-fixtures.ts';

type World = Awaited<ReturnType<typeof filled>>;

interface Step {
	args?: string[];
	/** The whole calls by old names, where the arguments were others or not every old name could do this. */
	once?: string[][];
	stdin?: string;
	in?: 'local' | 'local2';
	session?: NodeJS.ProcessEnv;
	/** The exit code; a command that needs more than these machines have is refused alike by both names. */
	code?: number;
}

const thread = threadOf(LOCAL);
const receiver = { in: 'local2', session: as(`${LOCAL}-two`, 'request') } as const;
const asker = { session: as(LOCAL, 'request') } as const;
const main = { session: as(LOCAL, 'main') } as const;
const order = (branch: string) => ['--branch', branch, '--base', 'main', 'The work', '--done-when', 'it is done'];
const ownTask = ['--task', `${LOCAL}-task`];

/** In this order: what a later step reads, an earlier one wrote. */
const STEPS: [string, Step][] = [
	['setup init', { code: 1 }],
	['setup modules', {}],
	['setup modules', { args: ['--json'] }],
	['setup build', { args: ['--dry-run'] }],
	['setup doctor', { args: ['--bogus'], code: 2 }],
	['setup uninstall', { args: ['--dry-run'] }],
	['setup link', { args: ['--bogus'], code: 2 }],
	['setup unlink', {}],
	['setup hook', { args: ['claude', 'prompt.submit'], stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', cwd: '/', prompt: 'hello there you' }), ...main }],
	['planner task list', {}],
	['planner task list', { args: ['--json'] }],
	['planner task show', { args: ['--handoff', ...ownTask] }],
	['planner task show', { args: ['--json', ...ownTask] }],
	['planner task start', { args: ['A goal', '--done-when', 'it is done', '--task', 'new-task'] }],
	['planner task start', { args: ['A goal'], code: 2 }],
	['planner section close', { args: ['One', ...ownTask], stdin: '**Done:** The work.\n**Decisions:** None.\n**Next:** Nothing.\n' }],
	['planner plan list', { code: 1 }],
	['planner plan list', { args: ['--json'] }],
	['planner plan show', { args: ['docs/plan.md'], code: 1 }],
	['planner plan check', { code: 1 }],
	['planner recap', { args: ownTask }],
	['rules list', {}],
	['rules add', { args: ['--layer', 'project', '--id', 'a-rule', '--summary', 'A new rule'] }],
	['rules change', { args: ['a-rule', '--summary', 'It changed'] }],
	['rules remove', { args: ['a-rule', 'it no longer holds'] }],
	['rules migrate', {}],
	['agents list', {}],
	['agents list', { args: ['--json'] }],
	['agents request list', { args: ['--all'] }],
	['agents request list', { args: ['--all', '--json'] }],
	['agents request show', { args: [thread] }],
	['agents request show', { args: [thread, '--json'] }],
	// No thread waits for it here.
	['agents request release', { args: [thread], code: 1 }],
	['agents request nudge', {}],
	['agents request take', { args: [thread], ...receiver }],
	['agents request ask', { args: [thread], stdin: 'Which one?', ...receiver }],
	['agents request reply', { args: [thread], stdin: 'That one.', ...asker }],
	['agents request note', { args: [thread], stdin: 'A step.', ...receiver }],
	['agents worker', { args: ['--for', thread, ...order('feat/x')], once: [['request', 'worker', thread, ...order('feat/x')], ['worker', '--for', thread, ...order('feat/x')]], ...receiver }],
	['agents worker', { args: order('feat/y'), once: [['worker', ...order('feat/y')]], ...main }],
	['agents request answer', { args: [thread], stdin: 'Done, with its proof.', ...receiver }],
	['agents request done', { args: [thread], ...asker }],
	['agents request new', { args: ['--to', `${LOCAL}-two`, '--summary', 'One more'], stdin: 'Please.', ...asker }],
	['agents request drop', { args: ['one-more', 'not needed'], ...asker }],
	['agents orchestrator', { args: ['--name', 'whole', 'The work', '--done-when', 'it is done'], ...main }],
	['planner task close', { args: ownTask, stdin: '**Done when:** holds — shown\n' }],
	['planner task reconciled', { args: ownTask }],
	['planner task migrate', { args: ['--dry-run'] }],
	// The Module is off here: refused, but for the one that also finishes a merge from a file.
	['sync now', {}],
	['sync away', { code: 1 }],
	['sync pickup', { code: 1 }],
	['herdr board', {}],
	['herdr space open', { args: ['.', 'A goal', '--task', 'feat/space', '--base', 'main', '--done-when', 'it is done'], session: { CLAUDECODE: '1' } }],
	['herdr space new', { args: ['--mode', 'bogus'], code: 2 }],
	['herdr space popup', { args: ['one', 'two'], code: 2 }],
];

const entries = new Map(entriesOf(commands).map((entry) => [entry.name, entry]));

/** What a run says, without its place on the disk, its times and its commits. */
const plain = ({ root }: World, text: string) =>
	text
		.replaceAll(root, 'ROOT')
		.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME')
		.replace(/\b[0-9a-f]{7,40}\b/g, 'COMMIT');

/** An error starts with the name that was called. */
const unnamed = (text: string) => text.replace(/^kalfa [a-z][a-z -]*: /, '');

/** It needs a built kalfa, and the tests run before the build: the smoke runs it. */
const NEEDS_BUILD = 'setup install';

test('every old name leads to the command of the new one, and has a step here', () => {
	for (const entry of entries.values()) {
		for (const { name } of entry.old) {
			// `kalfa sync` is the one that is a Module now too.
			const found = name === 'sync' ? onceAlone(commands, [name]) : find(commands, name.split(' '));
			assert.equal(found?.kind === 'command' && found.entry.command, entry.command, name);
		}
	}
	const inSteps = new Set([NEEDS_BUILD, ...STEPS.map(([name]) => name)]);
	assert.deepEqual([...entries.values()].filter(({ name, old }) => old.length && !inSteps.has(name)).map(({ name }) => name), []);
	assert.deepEqual([...inSteps].filter((name) => !entries.get(name)?.old.length), [], 'a step without an old name');
});

test('an old name gives the output, the exit code and the JSON of the new one, and says the new one last', async () => {
	const byNew = await filled();
	// One machine for each old name that a command can have; where it has fewer, they call it alike, so that all go on alike.
	const byOld = [await filled(), await filled()];
	for (const [name, { args = [], once, code = 0, in: where = 'local', ...how }] of STEPS) {
		const { command, old } = entries.get(name)!;
		const said = await byNew.kalfa(byNew[where], [...name.split(' '), ...args], how);
		assert.equal(said.code, code, `kalfa ${name}: ${said.all}`);
		const calls = once ?? old.map((one) => [...one.name.split(' '), ...args]);
		assert.ok(calls.length <= byOld.length, `${name} has more old names than machines here`);
		for (const [i, world] of byOld.entries()) {
			const call = calls[i] ?? calls[0]!;
			const what = `kalfa ${call.join(' ')}`;
			const was = await world.kalfa(world[where], call, how);
			assert.equal(was.code, said.code, `${what}: ${was.all}`);
			assert.equal(plain(world, was.out), plain(byNew, said.out), what);
			const lines = was.err.split('\n');
			if (command.audience === 'program' || call.includes('--json')) assert.doesNotMatch(was.err, /is now kalfa/, what);
			else assert.ok(old.some((one) => `kalfa ${one.name} is now kalfa ${name}` === lines.at(-1)) && lines.pop(), `${what}: ${was.err}`);
			assert.equal(unnamed(plain(world, lines.join('\n'))), unnamed(plain(byNew, said.err)), `${what}: the rest of stderr`);
		}
	}
});
