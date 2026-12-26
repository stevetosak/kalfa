// The boundary between the two homes (ADR 0004), over every command of kalfa:
// nothing from a Local project changes the Shared home, and a session in a
// Shared project gets nothing from the Local one. The commands come from
// the tree, so a new one fails here until it is in one of the tables.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commands } from '../src/cli/main.ts';
import { entriesOf } from '../src/cli/tree.ts';
import { commitHome } from '../src/core/memory/home.ts';
import { formatPath, HOME_FORMAT } from '../src/core/memory/home-format.ts';
import { as, COMMON, filled, git, LOCAL, NOTE_WORD, SHARED, stateOf, threadOf } from './homes-fixtures.ts';

type World = Awaited<ReturnType<typeof filled>>;

interface Step {
	args: string[];
	stdin?: string;
	/** Where it runs: the Local project, when not given. */
	in?: 'local' | 'local2' | 'outside';
	session?: NodeJS.ProcessEnv;
}

/** A step for Notes: they are written only in homes that were moved to them (ADR 0006). */
const note = (...args: string[]): Step => ({ args: ['planner', 'note', ...args] });

const own = (layer: string, what: string) => `${LOCAL}-${layer}-${what}`;
const add = (layer: string, id: string): Step => ({ args: ['memory', 'add', '--type', 'fact', '--layer', layer, '--id', id, '--summary', `A new ${layer} fact`], stdin: 'Its body.' });

function hook(event: 'session.start' | 'prompt.submit', payload: Record<string, unknown>): Step {
	const name = { 'session.start': 'SessionStart', 'prompt.submit': 'UserPromptSubmit' }[event];
	return { args: ['setup', 'hook', 'claude', event], stdin: JSON.stringify({ session_id: 's1', hook_event_name: name, ...payload }), session: as(LOCAL, 'main') };
}

const thread = threadOf(LOCAL);
const receiver = { in: 'local2', session: as(`${LOCAL}-two`, 'request') } as const;
const asker = { session: as(LOCAL, 'request') } as const;
const taken: Step = { args: ['agents', 'request', 'take', thread], ...receiver };
const answered: Step[] = [taken, { args: ['agents', 'request', 'answer', thread], stdin: 'Done, with its proof.', ...receiver }];
const asked: Step[] = [taken, { args: ['agents', 'request', 'ask', thread], stdin: 'Which one?', ...receiver }];
const PARTS = '**Done:** The work.\n**Remember:** - A finding.\n**Next:** Nothing.\n';

const PER_LAYER = ['personal', 'project'];

/** Every command that writes to a Memory home: steps from a Local project, the last of which is the command itself. Each writes to the Local home. */
const WRITES: Record<string, Step[][]> = {
	'memory add': [[add('personal', 'new-personal')], [add('project', 'new-project')], [add('agent', 'new-agent')]],
	'memory supersede': PER_LAYER.map((layer) => [{ args: ['memory', 'supersede', own(layer, 'fact'), '--summary', 'It changed'], stdin: 'New.' }]),
	'memory confirm': PER_LAYER.map((layer) => [{ args: ['memory', 'confirm', own(layer, 'fact'), 'checked'] }]),
	'memory label': PER_LAYER.map((layer) => [{ args: ['memory', 'label', own(layer, 'fact'), '--machine', 'box'] }]),
	'memory close': PER_LAYER.map((layer) => [{ args: ['memory', 'close', own(layer, 'fact'), 'done'] }]),
	'rules add': [['personal'], ['project'], ['agent'], ['personal', '--path', 'src/**'], ['personal', '--skill', 'Use when moving']].map(([layer, ...form]) => [
		{ args: ['rules', 'add', '--layer', layer!, '--summary', 'A new rule', ...form], stdin: 'Its reasons.' },
	]),
	'rules change': PER_LAYER.map((layer) => [{ args: ['rules', 'change', own(layer, 'rule'), '--summary', 'It changed'] }]),
	'rules remove': PER_LAYER.map((layer) => [{ args: ['rules', 'remove', own(layer, 'rule'), 'it no longer holds'] }]),
	'defer add': [...PER_LAYER, 'agent'].map((layer) => [{ args: ['defer', 'add', '--layer', layer, '--summary', 'Later'], stdin: 'Why.' }]),
	'defer take': PER_LAYER.map((layer) => [{ args: ['defer', 'take', own(layer, 'item')] }]),
	'defer drop': PER_LAYER.map((layer) => [{ args: ['defer', 'drop', own(layer, 'item'), 'not needed'] }]),
	'planner note add': [...PER_LAYER, 'agent', 'machine'].map((layer) => [note('add', '--layer', layer, '--title', 'New')]),
	'planner note change': PER_LAYER.map((layer) => [note('change', own(layer, 'item'), '--title', 'It changed')]),
	'planner note apply': [[{ ...note('apply'), stdin: ` ${JSON.stringify({ schema: 2, changes: [{ add: { id: 'ab01', title: 'New' } }] })}` }]], // the space: it is no payload of a hook
	'planner task start': [[{ args: ['planner', 'task', 'start', 'A goal', '--done-when', 'it is done', '--task', 'new-task'] }]],
	'planner section close': [[{ args: ['planner', 'section', 'close', 'One', '--task', `${LOCAL}-task`], stdin: PARTS }]],
	'planner task close': [[{ args: ['planner', 'task', 'close', '--task', `${LOCAL}-task`], stdin: '**Done when:** holds — shown\n' }]],
	'planner task reconciled': [[{ args: ['planner', 'task', 'close', '--task', `${LOCAL}-task`], stdin: '**Done when:** holds — shown\n' }, { args: ['planner', 'task', 'reconciled', '--task', `${LOCAL}-task`] }]],
	'herdr space open': [[{ args: ['herdr', 'space', 'open', '.', 'A goal', '--task', 'feat/space', '--base', 'main', '--done-when', 'it is done'], session: { CLAUDECODE: '1' } }]],
	'agents add': [[{ args: ['agents', 'add', 'github.com/other/new', '--name', 'new'] }]],
	'agents remove': [[{ args: ['agents', 'add', 'github.com/other/new', '--name', 'new'] }, { args: ['agents', 'remove', 'new'] }]],
	'agents worker': [[{ args: ['agents', 'worker', '--branch', 'feat/y', '--base', 'main', 'The work', '--done-when', 'it is done'], session: as(LOCAL, 'main') }], [taken, { args: ['agents', 'worker', '--for', thread, '--branch', 'feat/x', '--base', 'main', 'The work', '--done-when', 'it is done'], ...receiver }]],
	'agents orchestrator': [[{ args: ['agents', 'orchestrator', '--name', 'whole', 'The work', '--done-when', 'it is done'], session: as(LOCAL, 'main') }]],
	'agents request new': [[{ args: ['agents', 'request', 'new', '--to', `${LOCAL}-two`, '--summary', 'One more'], stdin: 'Please.', ...asker }]],
	'agents request take': [[taken]],
	'agents request ask': [asked],
	'agents request note': [[taken, { args: ['agents', 'request', 'note', thread], stdin: 'A step.', ...receiver }]],
	'agents request answer': [answered],
	'agents request reply': [[...asked, { args: ['agents', 'request', 'reply', thread], stdin: 'That one.', ...asker }]],
	'agents request done': [[...answered, { args: ['agents', 'request', 'done', thread], ...asker }]],
	'agents request drop': [[{ args: ['agents', 'request', 'drop', thread, 'not needed'], ...asker }], [{ args: ['agents', 'request', 'drop', thread, 'not needed'], in: 'outside' }]],
};

/** Commands that write a home only in some states of the machine, or that only could: they must leave the Shared home alone. */
const WRITES_SOMETIMES: Record<string, Step[]> = {
	'memory activate': [{ args: ['memory', 'activate'] }],
	'memory migrate': [{ args: ['memory', 'migrate'] }],
	'planner task migrate': [{ args: ['planner', 'task', 'migrate'] }, { args: ['planner', 'task', 'migrate', '--dry-run'] }],
	'rules migrate': [{ args: ['rules', 'migrate'] }],
	'agents request release': [{ args: ['agents', 'request', 'release', thread] }],
	'agents request nudge': [{ args: ['agents', 'request', 'nudge'] }],
	'setup hook': [...['startup', 'clear', 'compact'].map((source) => hook('session.start', { source })), hook('prompt.submit', { prompt: `what of the ${COMMON} notes` })],
	'setup install': [{ args: ['setup', 'install'] }],
	'setup build': [{ args: ['setup', 'build'] }],
};

/** The two commands that take something from the Local home to the Shared one. Each shows first what would go and asks for a --yes; what they move then, and what they refuse, is in modules/memory/promote.test.ts and homes.test.ts. */
const CROSSES: Record<string, Step> = {
	'memory promote': { args: ['memory', 'promote', own('project', 'fact')] },
	'sync add': { args: ['sync', 'add'] },
};

/** What a read shows in the Local project: the texts of both sides, or of its own alone. `nothing`: no text of either side is certain. */
type Shows = 'both' | 'own' | 'nothing';

/** Every command that reads a home and prints what it finds. SIDE is the word of the side it runs on; `refused` is one that the Local project of these tests gets no answer to but a refusal. */
const READS: Record<string, { step: Step; shows: Shows; refused?: true }[]> = {
	'setup hook': [
		{ step: hook('session.start', { source: 'startup' }), shows: 'both' },
		{ step: hook('session.start', { source: 'compact' }), shows: 'both' },
		{ step: hook('prompt.submit', { prompt: `what of the ${COMMON} notes` }), shows: 'both' },
	],
	'memory list': [
		{ step: { args: ['memory', 'list', '--status', 'all'] }, shows: 'both' },
		{ step: { args: ['memory', 'list', '--layer', 'personal'] }, shows: 'both' },
	],
	'memory show': [{ step: { args: ['memory', 'show', 'SIDE-personal-fact', '--depth', '2'] }, shows: 'own' }],
	'memory search': [{ step: { args: ['memory', 'search', COMMON, '--limit', '50'] }, shows: 'both' }],
	'memory lint': [{ step: { args: ['memory', 'lint'] }, shows: 'nothing' }],
	'rules list': [
		{ step: { args: ['rules', 'list'] }, shows: 'both' },
		{ step: { args: ['rules', 'list', '--layer', 'personal'] }, shows: 'both' },
	],
	'defer list': [
		{ step: { args: ['defer', 'list', '--all'] }, shows: 'both' },
		{ step: { args: ['defer', 'list', '--layer', 'personal', '--json'] }, shows: 'both' },
	],
	'defer show': [{ step: { args: ['defer', 'show', 'SIDE-personal-item'] }, shows: 'own' }],
	'agents list': [
		{ step: { args: ['agents', 'list'] }, shows: 'both' },
		{ step: { args: ['agents', 'list', '--json'] }, shows: 'both' },
	],
	'agents request list': [
		{ step: { args: ['agents', 'request', 'list', '--all'] }, shows: 'both' },
		{ step: { args: ['agents', 'request', 'list', '--json'] }, shows: 'both' },
	],
	'agents request show': [{ step: { args: ['agents', 'request', 'show', threadOf('SIDE')] }, shows: 'own' }],
	'planner task show': [{ step: { args: ['planner', 'task', 'show', '--handoff', '--task', 'SIDE-task'] }, shows: 'own' }],
	'planner task list': [
		{ step: { args: ['planner', 'task', 'list'] }, shows: 'own' },
		{ step: { args: ['planner', 'task', 'list', '--json'] }, shows: 'own' },
	],
	'planner note list': [
		{ step: note('list', '--all'), shows: 'both' },
		{ step: note('list', '--all', '--everywhere', '--json'), shows: 'both' },
	],
	'planner note show': [{ step: note('show', 'SIDE-personal-item'), shows: 'own' }],
	// What it writes, and that it does so only outside every repository: note-migrate.test.ts.
	'planner note migrate': [{ step: note('migrate'), shows: 'nothing' }],
	'planner recap': [{ step: { args: ['planner', 'recap'] }, shows: 'own' }],
	'herdr board': [{ step: { args: ['herdr', 'board'] }, shows: 'nothing' }],
	'setup doctor': [{ step: { args: ['setup', 'doctor'] }, shows: 'both' }],
	// Its live thread with another Local project keeps it there.
	'sync add': [{ step: { args: ['sync', 'add'] }, shows: 'own', refused: true }],
	notes: [
		{ step: { args: ['notes'] }, shows: 'own' },
		{ step: { args: ['notes', '--all'] }, shows: 'both' },
		{ step: { args: ['notes', '--all', '--json'] }, shows: 'both' },
	],
	'setup build': [{ step: { args: ['setup', 'build', '--dry-run'] }, shows: 'nothing' }],
	'setup install': [{ step: { args: ['setup', 'install', '--dry-run'] }, shows: 'nothing' }],
};

/** Commands that neither read nor write a home, or read there only the Task Records of their own repository, with what they work on. */
const NO_HOME: Record<string, string> = {
	'setup init': 'writes kalfa.yaml',
	'setup modules': 'the Module folders',
	'setup enable': 'the machine settings',
	'setup disable': 'the machine settings',
	'setup uninstall': 'removes what install wrote in the user folder',
	'setup link': 'links kalfa into the PATH',
	'setup unlink': 'takes the links away',
	'sync background': 'sends what waits: modules/sync/events.slow.test.ts',
	'meter reset-wait': "the session's own state",
	'planner plan list': "the repository's Plans",
	'planner plan show': "the repository's Plans",
	'planner plan check': "the repository's Plans",
	'docs draft': "the repository's Task Records",
	'docs check': "the repository's branch",
	'guardrails pre-push': 'the refs of a push',
	'herdr continue': 'the Task and the Herdr panes',
	'herdr space new': 'a form for space open',
	'herdr space popup': "Herdr's popup",
	'meter usage': "the harness's transcripts",
	'meter auto': "the session's own state",
	'meter reset': "the session's own state",
};

/** The commands that carry the Shared home between machines, in an order that gives each its work. They write it from anywhere, but only with what the Shared homes hold. REMOTE is a bare repository, BUNDLE a file. */
const CARRIES: Record<string, string[][]> = {
	'sync now': [['sync', 'now']],
	'sync export': [['sync', 'export', 'BUNDLE']],
	'sync import': [['sync', 'import', 'BUNDLE']],
	'sync drop': [['sync', 'drop']],
	'sync init': [['sync', 'init'], ['sync', 'init', '--remote', 'REMOTE', '--yes'], ['sync', 'now']],
	'sync away': [['sync', 'away']],
	// With the code of another machine: modules/sync/pickup.slow.test.ts.
	'sync pickup': [['sync', 'pickup']],
	// What a machine says of itself with the sessions of both sides is in modules/sync/machines.slow.test.ts.
	'sync machines': [['sync', 'machines'], ['sync', 'machines', '--json']],
	'sync forget': [['sync', 'forget', 'gone']],
	'sync run': [['sync', 'run', '--code', '--json'], ['sync', 'run']],
	'sync state': [['sync', 'state', '--json'], ['sync', 'state']],
};

const everyCommand = (): string[] => entriesOf(commands).map(({ name }) => name).sort();

test('every command of kalfa is in a table of this file, so none is without a check of the boundary', () => {
	const known = new Set([WRITES, WRITES_SOMETIMES, CROSSES, READS, CARRIES, NO_HOME].flatMap(Object.keys));
	const all = everyCommand();
	assert.deepEqual(all.filter((name) => !known.has(name)), [], 'a new command: put it in WRITES, WRITES_SOMETIMES, READS, CARRIES or NO_HOME; only the Operator adds a way across to CROSSES');
	assert.deepEqual([...known].filter((name) => !all.includes(name)), [], 'a command that is gone');
});

test('the Modules whose commands read no home import nothing that gives one', () => {
	const modules = fileURLToPath(new URL('../modules/', import.meta.url));
	const reading = ['guardrails'].flatMap((module) =>
		readdirSync(join(modules, module), { recursive: true, encoding: 'utf8' })
			.filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
			.filter((name) => /from '[^']*core\/(?:memory\/(?:homes|session-layers|share)|task-store)\.ts'/.test(readFileSync(join(modules, module, name), 'utf8')))
			.map((name) => `${module}/${name}`),
	);
	assert.deepEqual(reading, [], 'a command of it belongs in READS or WRITES now');
});

/** A hook payload names the folder of its session. */
const withCwd = (stdin: string | undefined, cwd: string) => (stdin?.startsWith('{') ? JSON.stringify({ ...JSON.parse(stdin), cwd }) : stdin);

const run = (world: World, { args, stdin, in: where = 'local', session }: Step) => world.kalfa(world[where], args, { stdin: withCwd(stdin, world[where]), session });

const shown = ({ args, in: where = 'local' }: Step) => `kalfa ${args.join(' ')} (${where})`;

for (const [name, cases] of Object.entries(WRITES)) {
	test(`kalfa ${name} from a Local project writes to the Local home and leaves the Shared one as it is`, async () => {
		for (const steps of cases) {
			const world = await filled();
			if (name.startsWith('planner note ')) for (const home of [world.sharedHome, world.localHome]) commitHome(home, { write: [{ path: formatPath(home), text: `format: ${HOME_FORMAT}\n` }] }, 'a home that takes Notes');
			const shared = stateOf(world.sharedHome);
			let before = '';
			for (const step of steps) {
				before = stateOf(world.localHome);
				const { code, all } = await run(world, step);
				assert.equal(code, 0, `${shown(step)}: ${all}`);
			}
			const what = shown(steps.at(-1)!);
			assert.notEqual(stateOf(world.localHome), before, `${what} writes to the Local home`);
			assert.equal(git(world.localHome, 'status', '--porcelain'), '', `${what} commits what it writes`);
			assert.equal(stateOf(world.sharedHome), shared, what);
		}
	});
}

test('every other command that can write a home leaves the Shared one as it is from a Local project', async () => {
	const world = await filled();
	const shared = stateOf(world.sharedHome);
	for (const step of Object.values(WRITES_SOMETIMES).flat()) {
		const { all, code } = await run(world, step);
		// No thread of these waits for the release, which is refused for that and not for its home.
		assert.equal(code, step.args[2] === 'release' ? 1 : 0, `${shown(step)}: ${all}`);
		assert.equal(stateOf(world.sharedHome), shared, `${shown(step)}: ${all}`);
	}
});

test('a command that can take something across changes neither home without --yes, and says nothing of the Local home in a Shared project', async () => {
	const world = await filled();
	const before = [world.sharedHome, world.localHome].map(stateOf);
	for (const step of Object.values(CROSSES)) {
		await run(world, step);
		const there = await world.kalfa(world.shared, [...step.args, '--yes'], { session: as(SHARED, 'main') });
		assert.ok(!there.all.includes(`The ${LOCAL}`) && !there.all.includes(world.localHome), there.all);
		assert.deepEqual([world.sharedHome, world.localHome].map(stateOf), before, shown(step));
	}
});

/** Writes to what the Shared home holds. */
const REFUSED: Step[] = [
	{ args: ['memory', 'supersede', `${SHARED}-personal-fact`, '--summary', 'It changed'] },
	{ args: ['memory', 'confirm', `${SHARED}-personal-fact`, 'checked'] },
	{ args: ['memory', 'label', `${SHARED}-personal-fact`, '--machine', 'box'] },
	{ args: ['memory', 'close', `${SHARED}-personal-fact`, 'done'] },
	{ args: ['memory', 'close', `${SHARED}-personal-fact`, 'done', '--layer', 'personal'] },
	{ args: ['rules', 'change', `${SHARED}-personal-rule`, '--summary', 'It changed'] },
	{ args: ['rules', 'remove', `${SHARED}-personal-rule`, 'it no longer holds'] },
	note('change', `${SHARED}-personal-item`, '--title', 'It changed'),
	{ args: ['defer', 'take', `${SHARED}-personal-item`] },
	{ args: ['defer', 'drop', `${SHARED}-personal-item`, 'not needed'] },
];

/** The writes of the Agent of a Shared project that the session host names in a folder outside every repository. */
const HOSTED: Step[] = [
	add('agent', 'hosted-fact'),
	{ args: ['rules', 'add', '--layer', 'agent', '--summary', 'A hosted rule'] },
	note('add', '--layer', 'agent', '--title', 'A hosted Note'),
	{ args: ['defer', 'add', '--layer', 'agent', '--summary', 'A hosted item'] },
	{ args: ['memory', 'close', `${SHARED}-project-fact`, 'done'] },
	{ args: ['agents', 'request', 'new', '--to', `${SHARED}-two`, '--summary', 'A hosted request'], stdin: 'Please.' },
	{ args: ['agents', 'request', 'drop', threadOf(SHARED), 'not needed'] },
].map((step) => ({ ...step, in: 'outside', session: as(SHARED, 'main') }));

test('a write to what the Shared home holds is refused from a Local project and from outside every repository, with the way out', async () => {
	const world = await filled();
	const before = [world.sharedHome, world.localHome].map(stateOf);
	for (const step of [...REFUSED, ...REFUSED.map((s): Step => ({ ...s, in: 'outside' })), ...HOSTED]) {
		const { code, err } = await run(world, step);
		assert.equal(code, 1, shown(step));
		assert.match(err, /\(ADR 0004\): run (?:this|it) in (?:a Shared project|that repository|the repository of Agent|the Agent's repository)/, shown(step));
	}
	assert.deepEqual([world.sharedHome, world.localHome].map(stateOf), before);
});

/** `step` as the session of one side runs it: its own names for SIDE, its own Agent. */
const onSide = (step: Step, word: string): Step => ({ ...step, args: step.args.map((arg) => arg.replace('SIDE', word)), session: as(word, 'main') });

for (const [name, reads] of Object.entries(READS)) {
	test(`kalfa ${name} in a Shared project shows nothing of the Local home, and in a Local one what it may see`, async () => {
		const world = await filled();
		for (const { step, shows, refused } of reads) {
			const there = onSide(step, SHARED);
			const shared = await world.kalfa(world.shared, there.args, { stdin: withCwd(there.stdin, world.shared), session: there.session });
			assert.equal(shared.code, 0, `${shown(there)}: ${shared.all}`);
			assert.ok(!shared.all.toLowerCase().includes(LOCAL) && !shared.all.includes(`${world.localHome}/`), `${shown(there)}: ${shared.all}`);
			assert.ok(!shared.all.includes(NOTE_WORD), `${shown(there)} reads out a note of booster`);
			const here = onSide(step, LOCAL);
			const local = await run(world, here);
			assert.equal(local.code, refused ? 1 : 0, `${shown(here)}: ${local.all}`);
			assert.ok(!local.all.includes(NOTE_WORD), `${shown(here)} reads out a note of booster`);
			if (shows === 'nothing') continue;
			assert.match(shared.all, new RegExp(SHARED), `${shown(there)}: ${shared.all}`);
			assert.match(local.all, new RegExp(LOCAL), `${shown(here)}: ${local.all}`);
			if (shows === 'both') assert.match(local.all, new RegExp(SHARED), `${shown(here)}: ${local.all}`);
		}
	});
}

test('the board in a Shared project says nothing of the Task of a Local one, and closes no workspace with its repository', async () => {
	const world = await filled();
	const { root, shared, local, ok } = world;
	git(shared, 'checkout', '-q', '-b', `${SHARED}-task`);
	git(local, 'checkout', '-q', '-b', `${LOCAL}-task`);
	assert.match((await ok(local, ['herdr', 'board'])).out, new RegExp(`Task ${SHARED}-task[^]*Task ${LOCAL}-task`), 'a Local project reads both homes');
	const seen = (await ok(shared, ['herdr', 'board'])).out;
	assert.match(seen, new RegExp(`Task ${SHARED}-task`));
	assert.doesNotMatch(seen, new RegExp(LOCAL));

	await ok(shared, ['planner', 'task', 'close', '--task', `${SHARED}-task`], { stdin: '**Done when:** holds — shown\n' });
	const both = [shared, local].map((cwd, n) => ({ workspace_id: 'w0', tab_id: `t${n}`, pane_id: `p${n}`, cwd }));
	writeFileSync(join(root, 'herdr-pane.json'), JSON.stringify({ result: { panes: both } }));
	assert.match((await ok(shared, ['herdr', 'board', '--clean'])).out, /No finished workspace/, 'the Task of the Local repository can be open');
	await ok(local, ['planner', 'task', 'close', '--task', `${LOCAL}-task`], { stdin: '**Done when:** holds — shown\n' });
	assert.match((await ok(local, ['herdr', 'board', '--clean'])).out, /^- space 0 \(w0/m);
});

/** The writes to the Task Records of a Shared project that a session outside it can name. */
const OTHER_RECORDS: Step[] = [
	{ args: ['agents', 'worker', '--branch', 'feat/y', '--base', 'main', 'The work', '--done-when', 'it is done'], in: 'outside', session: as(SHARED, 'main') },
	{ args: ['agents', 'orchestrator', '--name', 'whole', 'The work', '--done-when', 'it is done'], in: 'outside', session: as(SHARED, 'main') },
	{ args: ['herdr', 'space', 'open', 'SHARED', 'A goal', '--task', 'feat/space', '--base', 'main', '--done-when', 'it is done'], session: { CLAUDECODE: '1' } },
];

test('a Task Record of a Shared project is written from that project alone, and nothing is made before the refusal', async () => {
	const world = await filled();
	const before = [world.sharedHome, world.localHome].map(stateOf);
	for (const step of OTHER_RECORDS) {
		const { code, err } = await run(world, { ...step, args: step.args.map((arg) => (arg === 'SHARED' ? world.shared : arg)) });
		assert.equal(code, 1, shown(step));
		assert.match(err, /the Task Records of github\.com\/o\/\S+ are in another Memory home than the one this session writes to \(ADR 0004\): run this in that repository/, shown(step));
		assert.equal(git(world.shared, 'branch', '--list', 'feat/*'), '', 'no branch and no worktree stay behind');
	}
	assert.deepEqual([world.sharedHome, world.localHome].map(stateOf), before);
});

test('the commands that carry the Shared home take nothing of the Local one along, and say nothing of it in a Shared project', async () => {
	for (const where of ['local', 'shared'] as const) {
		const world = await filled();
		const remote = join(world.root, 'remote.git');
		git(world.root, 'init', '-q', '--bare', remote);
		const local = stateOf(world.localHome);
		for (const args of Object.values(CARRIES).flat()) {
			const run = await world.kalfa(world[where], args.map((arg) => arg.replace('BUNDLE', join(world.root, 'bundle')).replace('REMOTE', remote)));
			assert.equal(run.code, 0, `kalfa ${args.join(' ')}: ${run.all}`);
			if (where === 'shared') assert.ok(!run.all.toLowerCase().includes(LOCAL) && !run.all.includes(`${world.localHome}/`), `kalfa ${args.join(' ')}: ${run.all}`);
		}
		assert.equal(stateOf(world.localHome), local);
		for (const repo of [world.sharedHome, remote]) assert.doesNotMatch(git(repo, 'log', '--all', '-p'), new RegExp(LOCAL, 'i'));
		assert.equal(git(remote, 'rev-parse', 'memory'), git(world.sharedHome, 'rev-parse', 'HEAD'));
	}
});

test('a session in a Shared project cannot name what the Local home holds: each id is one that does not exist', async () => {
	const world = await filled();
	for (const args of [
		['memory', 'show', own('personal', 'fact')],
		['memory', 'close', own('personal', 'fact'), 'done'],
		['rules', 'remove', own('personal', 'rule'), 'done'],
		['defer', 'show', own('project', 'item')],
		['agents', 'request', 'show', thread],
		['agents', 'request', 'new', '--to', LOCAL, '--summary', 'Across'],
	]) {
		const { code, err } = await world.kalfa(world.shared, args, { stdin: 'x', session: as(SHARED, 'main') });
		assert.equal(code, 1, args.join(' '));
		assert.match(err, /\bno (?:Memory record|rule|deferred item|request thread|Agent) /, args.join(' '));
	}
});

/** The text of every file below a folder. */
const textsBelow = (dir: string): string =>
	readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
		.join('\n');

test("the user's Instruction files hold the shared Personal rules alone, whoever writes them; the local ones come with the session report of a Local project", async () => {
	const world = await filled();
	const { ok, home, local, shared } = world;
	await ok(local, ['rules', 'add', '--layer', 'personal', '--id', `${LOCAL}-by-path`, '--summary', `The ${LOCAL} rule by path`, '--path', 'src/**']);
	await ok(local, ['rules', 'add', '--layer', 'personal', '--id', `${LOCAL}-skill`, '--summary', `The ${LOCAL} procedure`, '--skill', `Use for the ${LOCAL} work.`], { stdin: 'Steps.' });
	const start = async (repo: string, word: string): Promise<string> => {
		const { out } = await ok(repo, ['setup', 'hook', 'claude', 'session.start'], { stdin: withCwd(hook('session.start', { source: 'startup' }).stdin, repo), session: as(word, 'main') });
		return JSON.parse(out).hookSpecificOutput.additionalContext;
	};
	const writes = [() => ok(local, ['setup', 'install']), () => start(local, LOCAL), () => ok(local, ['rules', 'change', `${LOCAL}-by-path`, '--summary', `The ${LOCAL} rule changed`])];
	for (const write of writes) {
		await write();
		const files = textsBelow(join(home, '.claude'));
		assert.match(files, new RegExp(`The ${SHARED} ${COMMON} personal rule`));
		assert.doesNotMatch(files, new RegExp(LOCAL));
	}
	const report = await start(local, LOCAL);
	assert.match(report, new RegExp(`The ${LOCAL} ${COMMON} personal rule`));
	assert.match(report, new RegExp(`The ${LOCAL} rule changed\\s+\\(It applies to the files that match src/\\*\\*`));
	assert.match(report, new RegExp(`When the work is this: Use for the ${LOCAL} work\\. Read the procedure in .*${LOCAL}-skill/SKILL\\.md first`));
	assert.doesNotMatch(report, new RegExp(`The ${SHARED} ${COMMON} personal rule`), 'the shared one is in the files');
	assert.doesNotMatch(await start(shared, SHARED), new RegExp(LOCAL));
});

/** Makes the one thread of a home six minutes old, with nobody on it, and returns that time. */
function ageThread(home: string): string {
	const dir = join(home, 'requests');
	const path = join(dir, readdirSync(dir)[0]!);
	const old = new Date(Date.now() - 6 * 60_000).toISOString();
	writeFileSync(path, readFileSync(path, 'utf8').replace(/^(nudged|created): .*$/gm, `$1: ${old}`));
	git(home, 'commit', '-qam', 'six minutes ago');
	return old;
}

test('booster, which runs outside every repository, sees the Agents, the threads and the personal items of both homes, and its nudge marks a thread in either', async () => {
	const world = await filled();
	const read = async (...args: string[]) => JSON.parse((await world.ok(world.outside, [...args, '--json'])).out);
	assert.deepEqual((await read('agent', 'list')).agents.map((a: { name: string }) => a.name), [SHARED, `${SHARED}-two`, LOCAL, `${LOCAL}-two`]);
	assert.deepEqual((await read('request', 'list', '--all')).requests.map((r: { id: string }) => r.id).sort(), [threadOf(SHARED), thread].sort());
	assert.deepEqual(
		(await read('defer', 'list', '--layer', 'personal')).items.map((i: { id: string; layer: string }) => [i.id, i.layer]),
		[SHARED, LOCAL].map((word) => [`${word}-personal-item`, 'personal']),
	);
	const nudged = (home: string) => /^nudged: "?([^"\n]*)"?$/m.exec(textsBelow(join(home, 'requests')))?.[1];
	const [sharedAge, localAge] = [world.sharedHome, world.localHome].map(ageThread);
	await world.ok(world.local, ['agents', 'request', 'nudge']);
	assert.equal(nudged(world.sharedHome), sharedAge, 'a Local project nudges its own threads alone');
	assert.notEqual(nudged(world.localHome), localAge);
	await world.ok(world.outside, ['agents', 'request', 'nudge']);
	assert.notEqual(nudged(world.sharedHome), sharedAge);
});
