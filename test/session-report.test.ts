// The whole context of a session start, part by part, against what kalfa gave
// before the parts on the work went to the core Module planner: their order, and
// what gives way to the harness's cap. UPDATE_REPORTS=1 writes the files again.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { sectionCommand, taskCommand } from '../src/cli/commands/task.ts';
import { dispatch } from '../src/core/dispatcher.ts';
import type { SessionStartSource } from '../src/core/events.ts';
import { personalLayer, projectLayerOfKey } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import type { ModuleDefinition } from '../src/core/modules.ts';
import { loadProject } from '../src/core/project.ts';
import { loadSettings } from '../src/core/settings.ts';
import { modules } from '../src/modules/index.ts';
import { fakeAdapter } from './fakes.ts';
import { captureIo, gitRepo, legacyRecord, seedRecord, tempRepo } from './helpers.ts';
import { setWritten } from './task-fixtures.ts';

const FIXTURES = join('test', 'fixtures', 'session-report');
const DAY = 24 * 60 * 60 * 1000;
const PLAN = (title: string) => `---\ntype: plan\ntitle: ${title}\nstatus: active\n---\n\n- [x] Draw it.\n- [ ] Build the ${title.toLowerCase()} and everything that goes with it, up to the last detail.\n`;
const adapters = new Map([['fake', fakeAdapter]]);
const git = (root: string, ...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });

/** A repository with a part of every kind in its session report: rules, memory, Plans, its own Task and others. */
async function world() {
	const home = tempRepo({ '.config/kalfa/config.yaml': 'schema: 1\nmachine: box\nmodules: []\n' });
	const env = { HOME: home };
	const root = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\nplans: [docs/*.md]\n', '.gitignore': '.kalfa/\n', 'docs/a.md': PLAN('Harbour'), 'docs/b.md': PLAN('Lighthouse') });
	git(root, 'remote', 'add', 'origin', 'git@github.com:o/coast.git');
	git(root, 'checkout', '-q', '-b', 'feat/harbour');
	git(root, 'add', '.');
	git(root, 'commit', '-q', '-m', 'first');
	const project = projectLayerOfKey(memoryHome(env), 'github.com/o/coast');
	legacyRecord(personalLayer(memoryHome(env)), 'tide', { type: 'rule', summary: 'Look at the tide first.' });
	seedRecord(project, 'depth', { type: 'fact', summary: 'The harbour is nine metres deep.' });
	const run = async (command: ReturnType<typeof taskCommand>, args: string[], stdin = '') => assert.equal(await command.run(args, captureIo(root, env, stdin)), 0);
	const task = taskCommand(adapters, modules);
	for (const id of ['buoys', 'cranes', 'ferries', 'nets']) await run(task, ['start', '--task', id, '--done-when', 'it floats', `Paint the ${id} in the colours of the coast`]);
	await run(task, ['start', '--done-when', 'a ship docks', 'Build the harbour']);
	await run(sectionCommand(adapters, modules), ['close', 'the wall'], '**Done:** built.\n**Decisions:** stone, not wood.\n**Next:** the gate.\n');
	const written = (daysAgo: number) => ['nets', 'ferries', 'cranes', 'buoys', 'feat-harbour'].forEach((id, n) => setWritten(root, id, env, new Date(Date.now() - daysAgo * DAY - n * 1000)));
	written(0);
	return { root, home, env, written };
}

type World = Awaited<ReturnType<typeof world>>;

async function report({ root, home, env }: World, source: SessionStartSource, contextCap?: number): Promise<string> {
	const context = { project: loadProject(root), settings: loadSettings(env), env, capabilities: fakeAdapter.capabilities, contextCap };
	const result = await dispatch({ harness: 'fake', cwd: root, name: 'session.start', source, sessionId: 's' }, modules as ReadonlyMap<string, ModuleDefinition>, context);
	if (contextCap) assert.ok(result.context.join('\n\n').length <= contextCap, 'under the cap');
	return `${[...result.context, '== the Operator sees', ...result.notice].join('\n\n')}\n`
		.replaceAll(root, '<repo>')
		.replaceAll(basename(root), '<repo name>')
		.replaceAll(home, '<home>')
		.replace(/\b\d{4}-\d\d-\d\d(T[\d:.]+Z)?( \d\d:\d\d)?/g, '<time>');
}

/** The report is the one in the fixture of this name. */
function same(name: string, text: string): void {
	const path = join(FIXTURES, `${name}.txt`);
	if (process.env.UPDATE_REPORTS) writeFileSync(path, text);
	assert.equal(text, readFileSync(path, 'utf8'));
}

test('the session report has its parts in the order they always had, and they give way to the cap in the same one', async () => {
	const coast = await world();
	const whole = await report(coast, 'startup');
	same('startup', whole);
	same('startup-cut', await report(coast, 'startup', 1800));
	same('startup-cut-hard', await report(coast, 'startup', 1100));
	same('clear', await report(coast, 'clear'));
	same('compact', await report(coast, 'compact'));
});

test('after days away the Recap leads the report', async () => {
	const coast = await world();
	coast.written(4);
	execFileSync('git', ['-C', coast.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--amend', '--no-edit', '--date', '2026-01-01T00:00:00Z'], { env: { ...process.env, GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } });
	same('recap', await report(coast, 'startup'));
});
