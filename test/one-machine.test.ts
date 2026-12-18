// What holds on one machine only (ADR 0004), over every reader of records and
// rules, on two machines with one Memory home, as after a sync: each has its own
// user folder, its own settings and its own clone of the project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { shadowDir } from '../modules/memory/shadow.ts';
import { adapters } from '../src/adapters/index.ts';
import { installCommand } from '../src/cli/commands/install.ts';
import { main } from '../src/cli/main.ts';
import { personalLayer, projectLayerOfKey, recordPath } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { moduleDirs } from '../src/core/module-dirs.ts';
import { captureIo, gitRepo, tempDir, tempRepo } from './helpers.ts';

const KEY = 'github.com/o/app';
const pkg = tempRepo({ 'package.json': '{}\n', 'dist/kalfa-hook': '', 'dist/adapters/claude/status-tap': '' });
const install = installCommand(adapters, moduleDirs, () => pkg);

interface Run {
	code: number;
	out: string;
	err: string;
}

/** A machine whose Memory home is the folder `shared`; `settings` are more lines of its machine settings. */
function machineOf(name: string, shared: string, settings = '') {
	const home = tempDir();
	mkdirSync(join(home, '.config/kalfa'), { recursive: true });
	mkdirSync(join(home, '.local/share/kalfa'), { recursive: true });
	const config = join(home, '.config/kalfa/config.yaml');
	writeFileSync(config, `schema: 1\nmodules: [memory]\nmachine: ${name}\n${settings}`);
	const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH };
	symlinkSync(shared, memoryHome(env));
	const repo = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n', '.gitignore': '.kalfa/\n.claude/\n' });
	execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:o/app.git']);

	const kalfa = async (args: string[], stdin = ''): Promise<Run> => {
		const io = captureIo(repo, env, stdin);
		const code = args[0] === 'install' ? await install.run(args.slice(1), io) : await main(args, io);
		return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
	};
	const ok = async (args: string[], stdin = ''): Promise<string> => {
		const { code, out, err } = await kalfa(args, stdin);
		assert.equal(code, 0, `kalfa ${args.join(' ')} on ${name}: ${out}\n${err}`);
		return out;
	};
	const hook = async (event: 'session.start' | 'prompt.submit', payload: Record<string, unknown>) => {
		const hook_event_name = { 'session.start': 'SessionStart', 'prompt.submit': 'UserPromptSubmit' }[event];
		const out = await ok(['hook', 'claude', event], JSON.stringify({ session_id: 's1', cwd: repo, hook_event_name, ...payload }));
		const { hookSpecificOutput, systemMessage } = out ? JSON.parse(out) : {};
		return { context: (hookSpecificOutput?.additionalContext ?? '') as string, notice: (systemMessage ?? '') as string };
	};
	return {
		name,
		home,
		repo,
		env,
		config,
		kalfa,
		ok,
		start: () => hook('session.start', { source: 'startup' }),
		prompt: (prompt: string) => hook('prompt.submit', { prompt }),
	};
}

type Machine = ReturnType<typeof machineOf>;

/** Two machines, desk and lap, with one Memory home. */
function twoMachines(settings = ''): { desk: Machine; lap: Machine; shared: string } {
	const shared = tempDir();
	return { desk: machineOf('desk', shared, settings), lap: machineOf('lap', shared, settings), shared };
}

/** The text of every file below a folder, with the names of the files and links. */
function textsBelow(dir: string): string {
	if (!existsSync(dir)) return '';
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.map((entry) => `${entry.name}\n${entry.isFile() ? readFileSync(join(entry.parentPath, entry.name), 'utf8') : ''}`)
		.join('\n');
}

const addRecord = (on: Machine, id: string, summary: string, ...more: string[]) => on.ok(['memory', 'add', '--type', 'fact', '--layer', 'personal', '--id', id, '--summary', summary, ...more], `The body of ${id}.`);
const addRule = (on: Machine, layer: string, id: string, ...more: string[]) => on.ok(['rule', 'add', '--layer', layer, '--id', id, '--summary', `The text of ${id}`, ...more], `The reason of ${id}.`);

/** A rule of each form in both layers for each of two machines, and one that names none. */
async function addRules(on: Machine): Promise<void> {
	for (const layer of ['personal', 'project']) {
		await addRule(on, layer, `${layer}-everywhere`);
		for (const name of ['desk', 'lap']) {
			await addRule(on, layer, `${layer}-${name}-always`, '--machine', name);
			await addRule(on, layer, `${layer}-${name}-path`, '--machine', name, '--path', 'src/**');
			await addRule(on, layer, `${layer}-${name}-skill`, '--machine', name, '--skill', `Use for the work of ${layer}-${name}.`);
		}
	}
}

test('a rule of another machine is in no file, no skill and no session report, and one of this machine is in its place for each form', async () => {
	const { desk, lap } = twoMachines();
	await addRules(desk);
	for (const [here, other] of [
		[desk, 'lap'],
		[lap, 'desk'],
	] as const) {
		await here.ok(['install']);
		await here.ok(['build']);
		const { context, notice } = await here.start();
		const user = textsBelow(join(here.home, '.claude'));
		for (const form of ['always', 'path', 'skill']) assert.ok(user.includes(`personal-${here.name}-${form}`), `${form} of the Personal layer on ${here.name}`);
		assert.match(user, /The text of personal-everywhere/);
		const files = textsBelow(join(here.repo, '.claude'));
		assert.match(files, /The text of project-everywhere/);
		assert.doesNotMatch(files, /desk|lap/, 'the files of the repository are the same on every machine');

		const own = (form: string) => new RegExp(`The text of project-${here.name}-${form}\\n`);
		assert.match(context, /^Rules of the Project layer \(github\.com\/o\/app\) \(its Rule pack; they hold on this machine only, so no build writes them\):$/m);
		assert.match(context, own('always'));
		assert.match(context, own('path'));
		assert.match(context, new RegExp(`When the work is this: Use for the work of project-${here.name}\\. Read the procedure in .*project-${here.name}-skill/SKILL\\.md first`));
		assert.doesNotMatch(context, /everywhere/, 'the files have those');
		assert.doesNotMatch(notice, /kalfa setup build/, 'the report is their normal way');
		for (const text of [user, files, context, notice]) assert.ok(!text.includes(`-${other}`), `${here.name} has nothing of ${other}`);
	}
});

test('until the files are written, the report has the rules of this machine and none of another', async () => {
	const { desk, lap } = twoMachines();
	await addRules(desk);
	// `kalfa rules add` wrote the files of the repository it ran in.
	rmSync(join(desk.repo, '.claude'), { recursive: true });
	for (const [here, other] of [
		[desk, 'lap'],
		[lap, 'desk'],
	] as const) {
		const { context } = await here.start();
		for (const id of ['personal-everywhere', 'project-everywhere', `personal-${here.name}-always`, `personal-${here.name}-path`, `project-${here.name}-always`]) assert.ok(context.includes(`The text of ${id}`), id);
		assert.ok(!context.includes(`-${other}`));
	}
});

test('a rule that gets another machine leaves the files of this one at once, and comes back with --all-machines', async () => {
	const { desk } = twoMachines();
	await addRule(desk, 'personal', 'moves');
	await addRule(desk, 'project', 'moves-too');
	await desk.ok(['install']);
	const inFiles = () => [join(desk.home, '.claude'), join(desk.repo, '.claude')].map((dir) => /The text of moves/.test(textsBelow(dir)));
	assert.deepEqual(inFiles(), [true, true]);

	assert.match(await desk.ok(['rule', 'change', 'moves', '--machine', 'lap']), /^Changed the rule moves \(on lap, always\) in the personal layer\nIt holds on lap only, not on this machine \(desk\): no session here loads it$/m);
	assert.match(await desk.ok(['rule', 'change', 'moves-too', '--machine', 'desk']), /It holds on this machine \(desk\) only\nNo build writes it into the repository: the sessions on desk get it in their session report/);
	assert.deepEqual(inFiles(), [false, false]);
	await desk.ok(['rule', 'change', 'moves', '--all-machines']);
	await desk.ok(['rule', 'change', 'moves-too', '--all-machines']);
	assert.deepEqual(inFiles(), [true, true]);
});

test('a rule keeps its machine through a change of its text and of its form, and kalfa rules list names it', async () => {
	const { desk } = twoMachines();
	await addRule(desk, 'personal', 'a-rule', '--machine', 'desk');
	await desk.ok(['rule', 'change', 'a-rule', '--summary', 'Another text']);
	await desk.ok(['rule', 'change', 'a-rule', '--path', 'src/**']);
	assert.match(await desk.ok(['rule', 'list']), /^ {2}a-rule {2}on desk, path src\/\*\* {2}Another text$/m);
	await desk.ok(['rule', 'change', 'a-rule', '--skill', 'Use when it fits']);
	assert.match(await desk.ok(['rule', 'list']), /^ {2}a-rule {2}on desk, skill: Use when it fits {2}Another text$/m);
	const { code, err } = await desk.kalfa(['rule', 'change', 'a-rule', '--machine', 'desk']);
	assert.equal(code, 1);
	assert.match(err, /nothing to change in 'a-rule'/);
});

test('a machine whose settings cannot be read keeps the files it has, and the session says why', async () => {
	const { desk } = twoMachines();
	await addRules(desk);
	await desk.ok(['install']);
	const before = textsBelow(join(desk.home, '.claude', 'rules'));
	writeFileSync(desk.config, 'schema: 1\nmachine: [\n');
	const { notice } = await desk.start();
	assert.match(notice, /the Personal layer's files were not written: .*config\.yaml: not valid YAML/);
	assert.equal(textsBelow(join(desk.home, '.claude', 'rules')), before);
});

/** A record of each machine and one that names none, all on one subject. */
async function addRecords(on: Machine): Promise<void> {
	await addRecord(on, 'driver-everywhere', 'The graphics driver is pinned in the notes');
	for (const name of ['desk', 'lap']) await addRecord(on, `driver-${name}`, `The graphics driver version of the box under the ${name === 'desk' ? 'table' : 'arm'}`, '--machine', name);
}

test('the index lines at the session start leave out the records of another machine, and the machine is named', async () => {
	const { desk, lap } = twoMachines();
	await addRecords(desk);
	for (const [here, other] of [
		[desk, 'lap'],
		[lap, 'desk'],
	] as const) {
		const { context } = await here.start();
		assert.match(context, /\(driver-everywhere\)/);
		assert.match(context, new RegExp(`\\(driver-${here.name}\\)`));
		assert.ok(!context.includes(`driver-${other}`));
		assert.match(context, new RegExp(`^This machine is ${here.name}\\. A rule or a Memory record that names another machine does not load here; .*--machine ${here.name}`, 'm'));
	}
});

test('the session start names this machine only when something names another one, or the machine syncs', async () => {
	const { desk, lap } = twoMachines();
	const named = async (on: Machine) => (await on.start()).context.includes('This machine is');
	await addRecord(desk, 'plain', 'A fact of every machine');
	assert.equal(await named(desk), false, 'nothing names a machine');
	await addRecord(desk, 'mine', 'A fact of this one', '--machine', 'desk');
	assert.deepEqual([await named(desk), await named(lap)], [false, true]);
	await desk.ok(['memory', 'label', 'mine', '--all-machines']);
	await addRule(desk, 'project', 'a-rule', '--machine', 'lap');
	assert.deepEqual([await named(desk), await named(lap)], [true, false], 'a rule counts too');

	const syncing = machineOf('desk', tempDir(), "sync-list: ['github.com/o/*']\n");
	assert.equal(await named(syncing), true);
});

for (const settings of ['', 'settings:\n  memory:\n    recall-on-prompt: true\n']) {
	test(`recall${settings ? ' on each prompt' : ''} leaves out the records of another machine, and so does the shadow log`, async () => {
		const { desk, lap } = twoMachines(settings || 'settings:\n  memory:\n    shadow-log: true\n');
		await addRecords(desk);
		for (const [here, other] of [
			[desk, 'lap'],
			[lap, 'desk'],
		] as const) {
			await here.start();
			const recalls = [await here.prompt('which graphics driver version do we run'), ...(settings ? [await here.prompt('and the graphics driver once more')] : [])];
			for (const { context } of recalls) {
				assert.match(context, new RegExp(`\\[memory\\] fact \\(on ${here.name}\\): The graphics driver version .* — kalfa memory show driver-${here.name} \\(personal\\)`));
				assert.match(context, /driver-everywhere/);
				assert.ok(!context.includes(`driver-${other}`), context);
			}
			if (settings) continue;
			const log = textsBelow(shadowDir(here.env));
			assert.ok(log.includes(`driver-${here.name}`) && !log.includes(`driver-${other}`), log);
		}
	});
}

test('search shows the records of another machine last, with the name, also when they match best', async () => {
	const { desk, lap } = twoMachines();
	await addRecords(desk);
	const idsOf = (out: string) => [...out.matchAll(/kalfa memory show (\S+)/g)].map(([, id]) => id);
	assert.equal(idsOf(await desk.ok(['memory', 'search', 'graphics driver version under the arm'])).at(-1), 'driver-lap');
	const there = await lap.ok(['memory', 'search', 'graphics driver version under the table']);
	assert.equal(idsOf(there).at(-1), 'driver-desk');
	assert.match(there, /\[memory\] fact \(on desk\): The graphics driver version/);
	assert.deepEqual(idsOf(there).sort(), ['driver-desk', 'driver-everywhere', 'driver-lap']);

	// A best match is in the cut list too, after weaker ones of this machine.
	for (let n = 0; n < 6; n++) await addRecord(desk, `weak-${n}`, `Note ${n} on one driver`);
	const cut = idsOf(await lap.ok(['memory', 'search', 'graphics driver version under the table', '--limit', '4']));
	assert.equal(cut.length, 4);
	assert.equal(cut.at(-1), 'driver-desk');
});

test('show, list and the links name the machine, and a Hub keeps its link to a record of another one', async () => {
	const { desk, lap } = twoMachines();
	await addRecords(desk);
	await desk.ok(['memory', 'add', '--type', 'hub', '--layer', 'personal', '--id', 'root', '--summary', 'The map'], 'The drivers: [[driver-desk]], [[driver-lap]].');
	for (const on of [desk, lap]) {
		assert.match((await on.start()).context, /The drivers: \[\[driver-desk\]\], \[\[driver-lap\]\]\./);
		const hub = await on.ok(['memory', 'show', 'root']);
		for (const name of ['desk', 'lap']) assert.match(hub, new RegExp(`^- → \\[fact, on ${name}\\] The graphics driver version .* \\(driver-${name}\\)$`, 'm'));
		assert.match(await on.ok(['memory', 'list']), /^ {2}driver-desk {2}fact {2}active {2}confirmed \S+ {2}on desk {2}The graphics/m);
	}
	assert.match(await desk.ok(['memory', 'show', 'driver-desk']), /driver-desk\.md \(personal\)\nIt holds on this machine \(desk\) only\n\n---\n[^]*\nmachine: desk\n---\n/);
	assert.match(await lap.ok(['memory', 'show', 'driver-desk']), /\nIt holds on desk only, not on this machine \(lap\): no session here loads it\n/);
	assert.equal(await lap.ok(['memory', 'lint']), 'no findings');
});

test('a Root Hub names no machine, so a layer has its map on each of them', async () => {
	const { desk } = twoMachines();
	const refused = async (...args: string[]) => {
		const { code, err } = await desk.kalfa(args);
		assert.equal(code, 1);
		assert.match(err, /the layer's Root Hub is its map on every machine/);
	};
	await refused('memory', 'add', '--type', 'hub', '--layer', 'personal', '--id', 'root', '--summary', 'The map', '--machine', 'desk');
	await desk.ok(['memory', 'add', '--type', 'hub', '--layer', 'personal', '--id', 'root', '--summary', 'The map']);
	await desk.ok(['memory', 'supersede', 'root', '--summary', 'The second map', '--id', 'map-2']);
	await refused('memory', 'label', 'map-2', '--machine', 'desk');
	await refused('memory', 'supersede', 'map-2', '--summary', 'The third map', '--machine', 'desk');
});

const headerOf = (shared: string, id: string) => readFileSync(recordPath(personalLayer(shared), id), 'utf8').split('\n---\n')[0]!;
const machineIn = (shared: string, id: string) => /^machine: (.*)$/m.exec(headerOf(shared, id))?.[1];

test('a record keeps its machine through supersede, confirm and close, and each of them can be done from another machine', async () => {
	const { desk, lap, shared } = twoMachines();
	assert.match(await addRecord(desk, 'one', 'The first text', '--machine', 'desk'), /one\.md\nIt holds on this machine \(desk\) only$/);
	assert.match(await lap.ok(['memory', 'supersede', 'one', '--summary', 'The second text', '--id', 'two']), /^two supersedes one in the personal layer\nIt holds on desk only, not on this machine \(lap\)/);
	await lap.ok(['memory', 'confirm', 'two', 'seen over ssh']);
	await desk.ok(['memory', 'supersede', 'two', '--summary', 'The third text', '--id', 'three', '--machine', 'lap']);
	await desk.ok(['memory', 'close', 'three', 'it is gone']);
	await addRecord(desk, 'four', 'Another text', '--machine', 'desk');
	await desk.ok(['memory', 'supersede', 'four', '--summary', 'It holds everywhere', '--id', 'five', '--all-machines']);
	assert.deepEqual(['one', 'two', 'three', 'four', 'five'].map((id) => machineIn(shared, id)), ['desk', 'desk', 'lap', 'desk', undefined]);
});

test('kalfa memory label adds the field and changes nothing else, for several records in one commit, and takes it away again', async () => {
	const { desk, shared } = twoMachines();
	await addRecord(desk, 'one', `A text with "quotes", a colon: and ${'many words '.repeat(20)}`, '--source', 'Task feat-x');
	await addRecord(desk, 'two', 'Another text');
	const read = () => ['one', 'two'].map((id) => readFileSync(recordPath(personalLayer(shared), id), 'utf8'));
	const log = () => execFileSync('git', ['-C', shared, 'log', '--format=%s'], { encoding: 'utf8' }).trim().split('\n');
	const before = read();
	const commits = log().length;
	assert.equal(await desk.ok(['memory', 'label', 'one', 'two', 'one', '--machine', 'desk']), 'Labelled one, two: desk\nIt holds on this machine (desk) only');
	assert.deepEqual(read().map((text) => text.replace(/^machine: desk\n/m, '')), before);
	assert.deepEqual(read().map((text) => /^machine: desk$/m.test(text)), [true, true]);
	assert.deepEqual([log().length, log()[0]], [commits + 1, 'label 2 records: desk']);
	await desk.ok(['memory', 'label', 'one', 'two', '--all-machines']);
	assert.deepEqual(read(), before);
});

test('a name that is none, no name and both options are refused, and nothing is written', async () => {
	const { desk, shared } = twoMachines();
	await addRecord(desk, 'one', 'A text');
	const head = () => execFileSync('git', ['-C', shared, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
	const before = head();
	for (const [args, why] of [
		[['memory', 'label', 'one', '--machine', 'My Desk'], /--machine: a machine's name has lower-case letters/],
		[['memory', 'label', 'one'], /give the ids and the machine/],
		[['memory', 'label', '--machine', 'desk'], /give the ids and the machine/],
		[['memory', 'label', 'nothing', '--machine', 'desk'], /no Memory record 'nothing'/],
		[['memory', 'supersede', 'one', '--summary', 'x', '--machine', 'desk', '--all-machines'], /--machine or --all-machines, not both/],
		[['memory', 'add', '--type', 'fact', '--layer', 'personal', '--summary', 'x', '--machine', 'Desk'], /--machine: a machine's name/],
		[['rule', 'add', '--layer', 'personal', '--summary', 'x', '--machine', '-'], /--machine: a machine's name/],
	] as const) {
		const { code, err } = await desk.kalfa([...args]);
		assert.notEqual(code, 0, args.join(' '));
		assert.match(err, why);
	}
	assert.equal(head(), before);
});

test('the lint and the upkeep ask nothing here of a record of another machine, and two machines with one fact are no duplicates', async () => {
	const { desk, lap, shared } = twoMachines('memory:\n  personal:\n    index-bytes: 150\n');
	await addRecord(desk, 'kernel-desk', 'The kernel of this box runs version six', '--machine', 'desk');
	await addRecord(desk, 'kernel-lap', 'The kernel of this box runs version six', '--machine', 'lap');
	const old = recordPath(personalLayer(shared), 'kernel-desk');
	writeFileSync(old, readFileSync(old, 'utf8').replace(/^confirmed: .*$/m, 'confirmed: 2020-01-01').replace(/^created: .*$/m, 'created: 2020-01-01'));
	assert.match(await desk.ok(['memory', 'lint']), /^- personal\/kernel-desk: stale: [^\n]*$/);
	assert.equal(await lap.ok(['memory', 'lint']), 'no findings', 'it cannot be confirmed there, and the layer is within its budget there');

	// One that names no machine can be the same text once more.
	await addRecord(desk, 'kernel-box', 'The kernel of this box runs version six');
	assert.match(await lap.ok(['memory', 'lint']), /^- personal\/kernel-lap: likely a duplicate of personal\/kernel-box/m);
	await addRecord(desk, 'open-lap', 'x'.repeat(100), '--machine', 'lap');
	assert.match(await lap.ok(['memory', 'lint']), /the personal layer holds \d+ B of index lines/);
	assert.doesNotMatch(await desk.ok(['memory', 'lint']), /B of index lines/);
});

test('the Cleanup names this machine for a finding once the memory tells machines apart', async () => {
	const { desk } = twoMachines();
	const cleanup = async (id: string) => {
		await desk.ok(['task', 'start', 'A goal', '--task', id, '--done-when', 'it works']);
		await desk.ok(['section', 'close', 'One', '--task', id], '**Done:** It.\n\n**Found:** x\n\n**Remember:** - The disk is small.\n\n**Next:** none\n');
		return desk.ok(['task', 'close', '--task', id], '**Done when:** holds — shown\n');
	};
	assert.doesNotMatch(await cleanup('first'), /--machine/);
	await addRecord(desk, 'mine', 'A fact of this one', '--machine', 'desk');
	assert.match(await cleanup('second'), /One that holds on this machine only \(its hardware, its programs, its paths\) gets `--machine desk`\./);
});

test('doctor counts what names each machine, and only the rules that load here', async () => {
	const { desk, lap } = twoMachines();
	assert.doesNotMatch(await desk.ok(['doctor']), /one machine only|another machine\n/);
	await addRules(desk);
	await addRecords(desk);
	await desk.ok(['rule', 'remove', 'personal-lap-skill', 'it is gone']);
	for (const [on, rules, more] of [
		[desk, 4, 2],
		[lap, 3, 3],
	] as const) {
		const out = await on.ok(['doctor']);
		assert.match(out, /^ {2}records and rules here that hold on one machine only: desk 7, lap 6$/m);
		assert.match(out, new RegExp(`^  personal: ${rules} rule\\(s\\): .*; ${more} more of another machine$`, 'm'));
		assert.match(out, /^ {2}github\.com\/o\/app: 4 rule\(s\): 2 always, 1 by path, 1 skill\(s\); 3 more of another machine\n {4}3 of them on this machine only: in no file of the repository/m);
	}
});

test('a rule record from before the Rule packs keeps its machine when it moves', async () => {
	const { desk, shared } = twoMachines();
	const path = recordPath(projectLayerOfKey(shared, KEY), 'an-old-rule');
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, '---\nschema: 1\ntype: rule\nstatus: active\nsummary: An old rule\ncreated: 2026-01-01\nconfirmed: 2026-01-01\nmachine: lap\n---\n');
	assert.doesNotMatch((await desk.start()).context, /An old rule/);
	await desk.ok(['rule', 'migrate']);
	assert.match(await desk.ok(['rule', 'list']), /an-old-rule {2}on lap, always {2}An old rule/);
});
