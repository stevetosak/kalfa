// A Section says where it was made (ADR 0004): its machine, the commit and the
// commits that were not pushed; the Handoff says so on another machine.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sectionCommand, taskCommand } from '../src/cli/commands/task.ts';
import { readRecord } from '../src/core/task-record.ts';
import { gitRun } from '../src/core/worktree.ts';
import { coreModule } from '../src/modules/core.ts';
import { fakeAdapter, registry } from './fakes.ts';
import { captureIo, gitRepo, tempDir } from './helpers.ts';
import { cloned, git } from './space-fixtures.ts';

const adapters = new Map([['fake', fakeAdapter]]);
const task = taskCommand(adapters, registry(coreModule));
const section = sectionCommand(adapters, registry(coreModule));

/** The environment of a machine with this name. */
function on(machine: string): NodeJS.ProcessEnv {
	const HOME = tempDir();
	mkdirSync(join(HOME, '.config', 'kalfa'), { recursive: true });
	writeFileSync(join(HOME, '.config', 'kalfa', 'config.yaml'), `schema: 1\nmachine: ${machine}\n`);
	return { HOME };
}

const DESK = on('desk');
const MAC = on('mac');

async function run(command: typeof task, root: string, env: NodeJS.ProcessEnv, args: string[], stdin = ''): Promise<string> {
	const io = captureIo(root, env, stdin);
	assert.equal(await command.run(args, io), 0);
	return io.stdout.join('\n');
}

const start = (root: string) => run(task, root, DESK, ['start', '--task', 't', '--done-when', 'it works', 'goal']);
const close = (root: string, title = 'one', env = DESK) => run(section, root, env, ['close', title, '--task', 't'], '**Done:** x\n');
const handoff = (root: string, env: NodeJS.ProcessEnv) => run(task, root, env, ['show', '--handoff', '--task', 't']);
const head = (root: string) => gitRun(root, ['rev-parse', 'HEAD']);
const commit = (root: string) => git(root, 'commit', '-q', '--allow-empty', '-m', 'x');

test('a Section keeps its machine, its commit and how many commits were not pushed, in each state of a checkout', async () => {
	const { main } = cloned();
	await start(main);
	const pushed = head(main);
	await close(main, 'pushed');
	git(main, 'checkout', '-q', '-b', 'feat/new');
	commit(main);
	commit(main);
	const unpushed = head(main);
	await close(main, 'a branch with no remote branch');
	git(main, 'checkout', '-q', '--detach', 'HEAD~1');
	await close(main, 'detached');
	const origins = readRecord(main, 't')!.sections.map(({ machine, commit, unpushed }) => [machine, commit, unpushed]);
	assert.deepEqual(origins, [['desk', pushed, 0], ['desk', unpushed, 2], ['desk', head(main), 1]]);
	const text = readFileSync(readRecord(main, 't')!.path, 'utf8');
	for (const [commit, n] of [[pushed, '0 commits'], [unpushed, '2 commits'], [head(main), '1 commit']]) assert.match(text, new RegExp(`\\n\\*Closed \\S+Z on desk at ${commit}, ${n} not pushed\\*\\n`));

	const { sections } = JSON.parse(await run(task, main, DESK, ['show', '--json', '--task', 't'])).task;
	assert.deepEqual([sections[1].machine, sections[1].commit, sections[1].unpushed], ['desk', unpushed, 2]);
});

test('a checkout without a commit has none to name, and one without a remote has pushed nothing', async () => {
	const root = gitRepo({ '.gitignore': '.kalfa/\n' });
	await start(root);
	await close(root, 'no commit yet');
	commit(root);
	await close(root, 'no remote');
	assert.deepEqual(readRecord(root, 't')!.sections.map(({ machine, commit, unpushed }) => [machine, commit, unpushed]), [['desk', undefined, undefined], ['desk', head(root), 1]]);
});

test('the Handoff says where the last Section was made when that was on another machine, and when its commit is not here', async () => {
	const { main } = cloned();
	await start(main);
	await close(main);
	assert.doesNotMatch(await handoff(main, DESK), /another machine/, 'nothing new on the same machine');
	const here = head(main).slice(0, 12);
	assert.match(await handoff(main, MAC), new RegExp(`^The last Section closed on desk, another machine, at commit ${here}; that commit is here\\.$`, 'm'));

	const path = readRecord(main, 't')!.path;
	const away = 'f'.repeat(40);
	const from = readFileSync(path, 'utf8');
	writeFileSync(path, from.replace(/ at \w{40}, 0 commits/, ` at ${away}, 0 commits`));
	assert.match(await handoff(main, MAC), /at commit f{12}\. That commit is NOT in this repository: run git fetch before you go on, or the work continues without its code\.$/m);
	writeFileSync(path, from.replace(/ at \w{40}, 0 commits/, ` at ${away}, 3 commits`));
	assert.match(await handoff(main, MAC), /at commit f{12} with 3 commits not pushed\. That commit is NOT in this repository: push it on desk, or bring it here, then git fetch before you go on/);
	writeFileSync(path, from.replace(/ at \w{40}, 0 commits not pushed/, ''));
	assert.match(await handoff(main, MAC), /^The last Section closed on desk, another machine, in a checkout without a commit\.$/m);
	writeFileSync(path, from.replace(/Z on desk[^*]*\*/, 'Z*'));
	assert.doesNotMatch(await handoff(main, MAC), /another machine/, 'a Section from before says nothing of its machine');

	await close(main, 'two', MAC);
	assert.doesNotMatch(await handoff(main, MAC), /another machine/, 'only the last Section counts');
});
