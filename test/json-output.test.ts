// The `--json` output is a contract with other programs (src/cli/json.ts), so
// each test pins the whole document: a field that changes or appears fails here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../src/cli/main.ts';
import { captureIo, gitRepo, tempDir, tempRepo } from './helpers.ts';
import { putRecord, setWritten } from './task-fixtures.ts';

/** The machine of these tests. */
const env = { HOME: tempDir() };

async function run(root: string, ...argv: string[]) {
	const io = captureIo(root, env);
	const code = await main(argv, io);
	return { code, stdout: io.stdout, stderr: io.stderr.join('\n') };
}

/** The one JSON document the command printed, with nothing beside it. */
async function json(root: string, ...argv: string[]): Promise<unknown> {
	const { code, stdout, stderr } = await run(root, ...argv, '--json');
	assert.deepEqual({ code, lines: stdout.length, stderr }, { code: 0, lines: 1, stderr: '' });
	assert.equal(stdout[0]!.includes('\n'), false, 'one line');
	return JSON.parse(stdout[0]!);
}

const WRITTEN = new Date('2026-11-22T10:00:00.000Z');

function taskRepo() {
	const root = gitRepo({ '.gitignore': '.kalfa/\n' });
	const write = (record: Parameters<typeof putRecord>[1]) => {
		const path = putRecord(root, record, env);
		setWritten(root, record.id, env, WRITTEN);
		return path;
	};
	const closed = write({
		id: 'a-closed',
		header: { schema: 1, goal: 'Build it', branch: 'a/closed', plan: 'docs/plan.md', 'done-when': 'it works', status: 'closed', started: '2026-11-20', 'started-at': '2026-11-20T08:00:00.000Z', closed: '2026-11-21', 'closed-at': '2026-11-21T18:30:00.500Z', reconciled: '2026-11-22' },
		sections: [
			{ title: 'One', closedAt: '2026-11-20T12:00:00.000Z', parts: new Map([['Done', 'x'], ['Next', 'old next']]) },
			{ title: 'Two', closedAt: '2026-11-21T18:00:00.000Z', parts: new Map([['Next', 'two\nlines'], ['Done', 'y']]) },
		],
		close: new Map([['Done when', 'holds — tested'], ['Next', 'the step after\nmore']]),
	});
	const open = write({ id: 'b-open', header: { schema: 1, goal: 'Start it', status: 'open', started: '2026-11-22' }, sections: [] });
	// A Task from before the times were kept, which closed one Section before them and one after.
	const going = write({
		id: 'c-going',
		header: { schema: 1, goal: 'Go on', status: 'open', started: '2026-11-22' },
		sections: [
			{ title: 'Old', parts: new Map([['Done', 'x']]) },
			{ title: 'New', closedAt: '2026-11-22T09:00:00.000Z', parts: new Map([['Done', 'x'], ['Next', 'the next\nand more']]) },
		],
	});
	return { root, closed, open, going };
}

const closedTask = (record: string) => ({
	id: 'a-closed',
	goal: 'Build it',
	status: 'closed',
	branch: 'a/closed',
	plan: 'docs/plan.md',
	doneWhen: 'it works',
	started: '2026-11-20',
	startedAt: '2026-11-20T08:00:00.000Z',
	closed: '2026-11-21',
	closedAt: '2026-11-21T18:30:00.500Z',
	reconciled: '2026-11-22',
	record,
	updated: '2026-11-22T10:00:00.000Z',
	sectionTitles: ['One', 'Two'],
	sectionTimes: ['2026-11-20T12:00:00.000Z', '2026-11-21T18:00:00.000Z'],
	next: 'the step after',
});

test('task list --json: every Task; the close\'s Next before the last Section\'s, absent values without a key, null for a Section without a time', async () => {
	const { root, closed, open, going } = taskRepo();
	const updated = '2026-11-22T10:00:00.000Z';
	assert.deepEqual(await json(root, 'task', 'list'), {
		schema: 2,
		tasks: [
			closedTask(closed),
			{ id: 'b-open', goal: 'Start it', status: 'open', started: '2026-11-22', record: open, updated, sectionTitles: [], sectionTimes: [] },
			{ id: 'c-going', goal: 'Go on', status: 'open', started: '2026-11-22', record: going, updated, sectionTitles: ['Old', 'New'], sectionTimes: [null, '2026-11-22T09:00:00.000Z'], next: 'the next' },
		],
	});
});

test('task list --json without Task Records is an empty list', async () => {
	assert.deepEqual(await json(gitRepo(), 'task', 'list'), { schema: 2, tasks: [] });
});

test('task list --json in a worktree reads the main checkout\'s Tasks', async () => {
	const { root, closed } = taskRepo();
	const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args]);
	git('commit', '-q', '--allow-empty', '-m', 'x');
	const tree = join(tempRepo(), 'tree');
	git('worktree', 'add', '-q', tree, '-b', 'side');
	const { tasks } = (await json(tree, 'task', 'list')) as { tasks: { record: string }[] };
	assert.equal(tasks[0]!.record, closed);
});

test('task show --json: the Sections\' and the close\'s parts in their written order', async () => {
	const { root, closed, open } = taskRepo();
	assert.deepEqual(await json(root, 'task', 'show', '--task', 'a/closed'), {
		schema: 2,
		task: {
			...closedTask(closed),
			sections: [
				{ title: 'One', parts: [{ name: 'Done', text: 'x' }, { name: 'Next', text: 'old next' }] },
				{ title: 'Two', parts: [{ name: 'Next', text: 'two\nlines' }, { name: 'Done', text: 'y' }] },
			],
			close: [{ name: 'Done when', text: 'holds — tested' }, { name: 'Next', text: 'the step after\nmore' }],
		},
	});
	assert.deepEqual(await json(root, 'task', 'show', '--task', 'b-open'), {
		schema: 2,
		task: { id: 'b-open', goal: 'Start it', status: 'open', started: '2026-11-22', record: open, updated: '2026-11-22T10:00:00.000Z', sectionTitles: [], sectionTimes: [], sections: [] },
	});
});

const plan = (title: string, status: string, body: string) => `---\ntitle: ${title}\ntype: plan\nstatus: ${status}\n---\n${body}`;

const PLANS = {
	'kalfa.yaml': "schema: 1\nplans: ['docs/**/*.md']\n",
	'docs/done.md': plan('Old', 'done', '- [x] all\n'),
	'docs/live.md': plan('Live', 'active', '- [x] **Prove** it.\n\n## Build\n\n**Done when:** it runs.\n\n- [x] **Rotate** keys.\n  - [ ] check the old key\n- [ ] **Monitor** it.\n  - [ ] dashboards\n- [ ] ~~dropped~~ step\n- [ ] ~~gone~~\n'),
};

const progress = (done: number, open: number, dropped: number) => ({ done, open, dropped, total: done + open });

const livePlan = {
	path: 'docs/live.md',
	title: 'Live',
	status: 'active',
	progress: progress(2, 1, 2),
	next: { label: 'check the old key', line: 13 },
	parts: [
		{ line: 6, progress: progress(1, 0, 0) },
		{ group: 'Build', line: 8, doneWhen: 'it runs.', progress: progress(1, 1, 2), next: { label: 'check the old key', line: 13 } },
	],
};

test('plan list --json: the open Plans with their parts; --all every Plan', async () => {
	const root = tempRepo(PLANS);
	assert.deepEqual(await json(root, 'plan', 'list'), { schema: 2, plans: [livePlan], problems: [] });
	const all = (await json(root, 'plan', 'list', '--all')) as { plans: { path: string }[] };
	assert.deepEqual(all.plans.map((p) => p.path), ['docs/done.md', 'docs/live.md']);
	assert.deepEqual(all.plans[0], { path: 'docs/done.md', title: 'Old', status: 'done', progress: progress(1, 0, 0), parts: [{ line: 6, progress: progress(1, 0, 0) }] });
});

test('plan list --json: the next step names its first open sub-item', async () => {
	const root = tempRepo({ 'kalfa.yaml': "schema: 1\nplans: ['p.md']\n", 'p.md': plan('P', 'proposed', '- [ ] **Monitor** it.\n  - [ ] dashboards\n') });
	const next = { label: 'Monitor', line: 6, subItem: { label: 'dashboards', line: 7 } };
	assert.deepEqual(await json(root, 'plan', 'list'), {
		schema: 2,
		plans: [{ path: 'p.md', title: 'P', status: 'proposed', progress: progress(0, 1, 0), next, parts: [{ line: 6, progress: progress(0, 1, 0), next }] }],
		problems: [],
	});
});

test('plan list --json: a broken page is a problem in the document, and a repository without Plans an empty list', async () => {
	const root = tempRepo({ 'kalfa.yaml': "schema: 1\nplans: ['*.md', 'none/*.md']\n", 'p.md': plan('P', 'nope', '') });
	const { plans, problems } = (await json(root, 'plan', 'list')) as { plans: unknown[]; problems: string[] };
	assert.deepEqual(plans, []);
	assert.equal(problems.length, 2);
	assert.match(problems[0]!, /plans glob 'none\/\*\.md' matches no file/);
	assert.match(problems[1]!, /^p\.md: the Plan frontmatter is not valid/);
	for (const root of [tempRepo({ 'kalfa.yaml': 'schema: 1\n' }), tempRepo()]) assert.deepEqual(await json(root, 'plan', 'list'), { schema: 2, plans: [], problems: [] });
});

test('plan show --json: every step of every part, with its sub-items', async () => {
	const [above, build] = livePlan.parts;
	assert.deepEqual(await json(tempRepo(PLANS), 'plan', 'show', 'docs/live.md'), {
		schema: 2,
		plan: {
			...livePlan,
			parts: [
				{ ...above, steps: [{ state: 'done', text: 'Prove it.', label: 'Prove', line: 6, subItems: [] }] },
				{
					...build,
					steps: [
						{ state: 'done', text: 'Rotate keys.', label: 'Rotate', line: 12, subItems: [{ state: 'open', text: 'check the old key', label: 'check the old key', line: 13, subItems: [] }] },
						{ state: 'open', text: 'Monitor it.', label: 'Monitor', line: 14, subItems: [{ state: 'open', text: 'dashboards', label: 'dashboards', line: 15, subItems: [] }] },
						{ state: 'dropped', text: 'dropped step', label: 'dropped step', line: 16, subItems: [] },
						{ state: 'dropped', text: 'gone', label: 'gone', line: 17, subItems: [] },
					],
				},
			],
		},
	});
});

test('with --json an error stays on stderr, with the exit code of the text output and no document', async () => {
	const { root } = taskRepo();
	const plans = tempRepo(PLANS);
	for (const [at, code, stderr, ...argv] of [
		[tempRepo(), 1, /no Task Record 'nope'/, 'task', 'show', '--task', 'nope'],
		[root, 2, /--handoff is text/, 'task', 'show', '--task', 'b-open', '--handoff'],
		[plans, 1, /no Plan 'nope\.md'/, 'plan', 'show', 'nope.md'],
		[plans, 2, /give one Plan path/, 'plan', 'show'],
		[plans, 2, /Unknown option '--json'/, 'plan', 'check'],
	] as const) {
		const out = await run(at, ...argv, '--json');
		assert.deepEqual({ argv, code: out.code, stdout: out.stdout }, { argv, code, stdout: [] });
		assert.match(out.stderr, stderr);
	}
});
