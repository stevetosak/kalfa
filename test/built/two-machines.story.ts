// The test of the whole memory sync (ADR 0004; docs/plan-memory-sync.md): the
// Operator's work stops on one machine and goes on on the other and back, with
// its memory, its requests and the code that nobody committed. Each step is
// what a person, an agent or booster does, in processes of the built kalfa and
// through the hooks that `kalfa setup install` wrote; the parts have tests of their
// own in modules/sync. Every text of the Local projects has the word LOCAL, so
// the remote can be searched for it at the end.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { githubToken } from '../../modules/sync/made-up-secrets.ts';
import { filesOf } from '../../modules/sync/sync-fixtures.ts';
import { everythingIn, git, HOST, LOCAL, type Machine, type Session, world } from './world.ts';

const SHARE = `${HOST}/birds/*`;
const HERON = `${HOST}/birds/heron`;
const IBIS = `${HOST}/birds/ibis`;
const CAMP = `${HOST}/${LOCAL}-land/camp`;
const DEN = `${HOST}/${LOCAL}-land/den`;
const FILES = { 'kalfa.yaml': 'schema: 1\nmodules: []\n', '.gitignore': '.kalfa/\n.claude/\n*.env\n', 'nest.txt': 'twigs\n' };
const THREAD = 'a-branch-for-the-nest';

const registry = (agents: Record<string, string>): string => `schema: 1\nagents:\n${Object.entries(agents).map(([name, store]) => `  ${name}:\n    store: ${store}\n`).join('')}`;

/** A card as booster writes it, in the folder that kalfa names for the project of `folder`. */
function putCard(machine: Machine, folder: string, id: string, text: string): string {
	const dir: string = JSON.parse(machine.kalfa(folder, ['notes', folder, '--json'])).places[0].dir;
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${id}.json`), `${JSON.stringify({ id, text })}\n`);
	return join(dir, `${id}.json`);
}

/** Runs the steps of one story in their order; what comes after a step that failed says nothing, so it does not run. */
function steps(t: TestContext) {
	let failed = false;
	return async (name: string, run: () => void | Promise<void>): Promise<void> => {
		await t.test(name, { skip: failed && 'a step before it failed' }, async () => {
			try {
				await run();
			} catch (error) {
				failed = true;
				throw error;
			}
		});
	};
}

test('a Task stops on one machine and goes on on the other and back, with its memory, its request and its unfinished code, and nothing of a Local project leaves its machine', async (t) => {
	const step = steps(t);
	const w = world();
	const origins = [HERON, IBIS, CAMP, DEN].map((key) => w.project(key, FILES));
	const [one, two] = [w.machine('one'), w.machine('two')];
	const tip = () => git(w.memory, 'rev-parse', 'memory');
	const headOf = (machine: Machine) => git(machine.shared, 'rev-parse', 'HEAD');
	const taskFile = (machine: Machine, task: string) => join(machine.shared, 'projects', HERON, 'tasks', `${task}.md`);
	const refs = () => git(w.memory, 'for-each-ref', '--format=%(refname)').split('\n');
	/** The machine in use, as a machine knows it. */
	const inUse = (machine: Machine): string | undefined => JSON.parse(machine.kalfa(machine.home, ['sync', 'machines', '--json'])).machines.find((each: Record<string, unknown>) => each['in-use'])?.name;
	const codeOf = (machine: Machine) => refs().filter((ref) => ref.startsWith(`refs/kalfa/code/${machine.name}/`));
	const secret = githubToken('the story');

	let main: Session, worker: Session, reeds: Session, camp: Session;
	const heronOf = { one: join(one.home, 'work/heron'), two: join(two.home, 'code/birds/heron') };

	await step('one machine has worked alone, with two projects that will be shared and two that stay', () => {
		for (const [key, dir] of [[HERON, 'work/heron'], [IBIS, 'work/ibis'], [CAMP, `work/${LOCAL}-camp`], [DEN, `work/${LOCAL}-den`]] as const) one.clone(key, dir);
		one.installs();
		mkdirSync(one.local, { recursive: true });
		writeFileSync(join(one.local, 'agents.yaml'), registry({ heron: HERON, ibis: IBIS, [`${LOCAL}-camp`]: CAMP, [`${LOCAL}-den`]: DEN }));
		main = one.session('main-1', { dir: heronOf.one, agent: 'heron' });
		main.kalfa(['rules', 'add', '--layer', 'personal', '--id', 'short-lines', '--summary', 'Keep each line short']);
		main.kalfa(['rules', 'add', '--layer', 'personal', '--id', 'count-eggs', '--summary', 'How eggs are counted', '--skill', 'Use when you count eggs'], 'Count them twice.');
		main.kalfa(['memory', 'add', '--type', 'fact', '--layer', 'personal', '--id', 'birds-fly', '--summary', 'Birds fly'], 'Most of them.');
		main.kalfa(['memory', 'add', '--type', 'fact', '--layer', 'project', '--id', 'herons-wade', '--summary', 'Herons wade'], 'In still water.');

		camp = one.session('camp-1', { dir: join(one.home, `work/${LOCAL}-camp`), agent: `${LOCAL}-camp`, role: 'worker' });
		camp.kalfa(['memory', 'add', '--type', 'fact', '--layer', 'project', '--id', `${LOCAL}-naps`, '--summary', `The ${LOCAL} naps`], `A ${LOCAL} sleeps at noon.`);
		camp.kalfa(['planner', 'task', 'start', `Feed the ${LOCAL}`, '--done-when', `the ${LOCAL} is fed`, '--task', `feed-the-${LOCAL}`]);
		camp.kalfa(['agents', 'request', 'new', '--to', `${LOCAL}-den`, '--summary', `A den for the ${LOCAL}`], `The ${LOCAL} is cold.`);
		putCard(one, camp.dir, 'card-1', `Buy leaves for the ${LOCAL}`);
		putCard(one, heronOf.one, 'card-2', 'Look at the far bank');
		one.calls();
	});

	await step('kalfa sync init names what stays, and gives the remote one commit', () => {
		const preview = one.syncInit(SHARE);
		assert.match(preview, new RegExp(`2 projects stay on this machine: ${CAMP}, ${DEN}`));
		assert.match(preview, /The secret scan found nothing in it/);
		assert.equal(existsSync(one.shared), false);
		assert.match(one.syncInit(SHARE, '--yes'), /The Shared home is in step: 1 commit went to the remote/);
		one.kalfa(one.home, ['setup', 'install']);
		assert.equal(git(w.memory, 'rev-list', '--count', 'memory'), '1');
		assert.equal(tip(), headOf(one));
	});

	await step('the other machine, with an older home of its own, joins and has the rules of the first', () => {
		for (const [key, dir] of [[HERON, 'code/birds/heron'], [IBIS, 'code/birds/ibis']] as const) two.clone(key, dir);
		two.installs();
		two.kalfa(heronOf.two, ['memory', 'add', '--type', 'fact', '--layer', 'personal', '--id', `${LOCAL}-tracks`, '--summary', `A ${LOCAL} was here`], `From before the sync, on two: ${LOCAL}.`);
		const before = filesOf(two.local);
		two.syncInit(SHARE);
		two.syncInit(SHARE, '--yes');
		two.kalfa(two.home, ['setup', 'install']);
		assert.deepEqual(filesOf(two.local), before, 'its own home stays as it was');
		assert.deepEqual(filesOf(two.shared), filesOf(one.shared));
		assert.match(readFileSync(join(two.home, '.claude/rules/kalfa-personal/always.md'), 'utf8'), /Keep each line short/);
	});

	await step('on one a Task stops in the middle of its third Section, with a request in work, and another worker goes on', async () => {
		one.timePasses();
		assert.match(main.starts().context, /Machine two: last synced this minute; no worker, orchestrator or request session in work/);
		main.gets('Make the nest bigger, and cut the reeds');
		main.kalfa(['agents', 'worker', '--branch', 'feat/nest', 'Make the nest bigger', '--done-when', 'the nest holds four eggs']);
		worker = one.started();
		main.kalfa(['agents', 'worker', '--branch', 'feat/reeds', 'Cut the reeds', '--done-when', 'the reeds are cut']);
		reeds = one.started();
		await main.turnEnds();

		worker.starts();
		await worker.closesSection('The nest is measured', { found: 'it holds two eggs', next: 'widen it' });
		worker.writes({ 'nest.txt': 'twigs\nmore twigs\n' });
		worker.git('commit', '-qam', 'a wider nest');
		await worker.closesSection('The nest is wider', { found: 'it leans', decisions: 'four eggs, not six', next: 'ask for a branch, then line the nest' });
		worker.kalfa(['agents', 'request', 'new', '--to', 'ibis', '--summary', 'A branch for the nest'], 'Please hold the nest.');
		const asked = one.started();
		asked.starts();
		asked.kalfa(['agents', 'request', 'take', THREAD]);
		await asked.turnEnds();

		worker.compacts('The lining is half done.');
		worker.writes({ 'nest.txt': 'twigs\nmore twigs\nhalf a lining\n', 'lining.txt': 'moss\n', 'sketch.txt': 'drawn by hand\n', 'own.env': 'not for others\n' });
		worker.git('add', 'lining.txt');
		const before = [worker.git('status', '--porcelain'), worker.git('rev-parse', 'HEAD'), worker.git('for-each-ref')];
		await worker.turnEnds();
		assert.deepEqual([worker.git('status', '--porcelain'), worker.git('rev-parse', 'HEAD'), worker.git('for-each-ref')], before, 'the checkout is as it was');
		assert.equal(tip(), headOf(one));
		assert.equal(codeOf(one).length, 1);
	});

	await step('the Local project of one works on beside it, with a Section, a rule, a record and unfinished code', async () => {
		camp.starts();
		camp.gets(`How is the ${LOCAL}?`);
		await camp.closesSection(`The ${LOCAL} eats`, { found: `the ${LOCAL} likes leaves`, next: `more leaves for the ${LOCAL}` }, '--task', `feed-the-${LOCAL}`);
		camp.kalfa(['rules', 'add', '--layer', 'personal', '--id', `${LOCAL}-rule`, '--summary', `Wake no ${LOCAL}`]);
		camp.kalfa(['memory', 'add', '--type', 'fact', '--layer', 'personal', '--id', `${LOCAL}-fact`, '--summary', `A ${LOCAL} has four feet`]);
		camp.writes({ 'nest.txt': `a bed for the ${LOCAL}\n` });
		const before = tip();
		await camp.turnEnds();
		assert.ok(existsSync(join(one.local, `personal/rules/${LOCAL}-rule.md`)));
		assert.equal(tip(), before, 'nothing of it is a commit of the Shared home');
		assert.equal(codeOf(one).length, 1, 'and its code is no bundle');
	});

	let here: Session, ibis: Session, went: Session;
	await step('two names what one left: its sync, its workers, the Task, the code and the request', () => {
		two.timePasses();
		here = two.session('main-2', { dir: heronOf.two, agent: 'heron' });
		const { context } = here.starts();
		assert.match(context, /Machine one: last synced this minute; in work: a worker on Task feat-nest \(heron\), a worker on Task feat-reeds \(heron\), a request session on request a-branch-for-the-nest \(ibis\)/);
		assert.match(context, /Unfinished code on one: heron, branch feat\/nest \(Task feat-nest\): 1 commit that origin does not have and edits, .*; 1 file that git does not know is there alone\. To go on with it here: kalfa sync pickup feat\/nest/);
		assert.match(context, /- feat-nest: Make the nest bigger\n {2}Held on one, another machine: .*\n {2}Not here: the branch feat\/nest is not on this machine, nor on origin .*\n {2}Next: ask for a branch, then line the nest/);
		assert.match(context, /Herons wade/);
		ibis = two.session('main-3', { dir: join(two.home, 'code/birds/ibis'), agent: 'ibis' });
		assert.match(ibis.starts().context, /- a-branch-for-the-nest \(taken, heron → ibis\) \[taken on one, asked on one\]/);
	});

	await step('nothing starts on two by itself; kalfa sync pickup brings the code, and --here the Task and the request', async () => {
		assert.match(here.refused(['agents', 'worker', '--branch', 'feat/nest', 'Make the nest bigger', '--done-when', 'x']), /held by booster session main-1 on one, another machine, so nothing starts for it here/);
		assert.match(ibis.refused(['agents', 'request', 'nudge', THREAD]), /held by booster session .* on one, another machine/);
		assert.deepEqual(two.calls(), []);

		const picked = await here.picksUp('feat/nest');
		assert.match(picked, /These files stayed on one, since git does not know them there: sketch\.txt/);
		assert.match(picked, /To go on with it here: kalfa agents worker --branch feat\/nest --here/);
		assert.equal(inUse(two), 'one');
		here.gets('Go on with the nest here');
		assert.equal(inUse(two), 'two');
		here.kalfa(['agents', 'worker', '--branch', 'feat/nest', '--here']);
		went = two.started();
		assert.equal(went.reads('nest.txt'), 'twigs\nmore twigs\nhalf a lining\n');
		assert.equal(went.reads('lining.txt'), 'moss\n');
		assert.equal(went.git('log', '-1', '--format=%s'), 'a wider nest');
		assert.equal(went.git('diff', '--cached', '--name-only'), '', 'the edits are no part of a commit yet');
		assert.deepEqual(['sketch.txt', 'own.env'].map((file) => existsSync(join(went.dir, file))), [false, false]);
		assert.match(went.starts().context, /- feat-nest: Make the nest bigger \(2 Section\(s\)\)/);
		const checkpoint = /Last Checkpoint: .*: (\S+\.md)$/m.exec(went.kalfa(['planner', 'recap']))?.[1];
		assert.match(readFileSync(checkpoint!, 'utf8'), /The lining is half done/);

		ibis.kalfa(['agents', 'request', 'nudge', THREAD, '--here']);
		const answers = two.started();
		answers.starts();
		answers.kalfa(['agents', 'worker', '--for', THREAD, '--branch', 'feat/oak', 'Find a branch', '--done-when', 'the branch holds']);
		const climber = two.started();
		await climber.closesTask('feat-oak', 'the oak carries it');
		answers.kalfa(['agents', 'request', 'answer', THREAD], 'The third branch of the oak.');
		await here.turnEnds();
		assert.equal(tip(), headOf(two));
	});

	await step('a turn ends on two without a network: the next session start says what waits, and the turn after it sends all', async () => {
		w.memoryIs('gone');
		const before = tip();
		went.writes({ 'nest.txt': 'twigs\nmore twigs\na lining\n' });
		went.git('add', 'nest.txt', 'lining.txt');
		went.git('commit', '-qm', 'the lining');
		await went.closesSection('The nest is lined', { found: 'moss is warm', next: 'count the eggs' });
		here.kalfa(['rules', 'change', 'short-lines', '--summary', 'Keep each line under eighty characters']);
		here.kalfa(['rules', 'change', 'count-eggs'], 'Count them three times.');
		await went.turnEnds();
		assert.match(here.starts().context, /Shared home: last synced .*; \d commits wait here\. What another machine sent since is not here, because the last try did not come to its end: .*Network is unreachable/);
		w.memoryIs('there');
		assert.equal(tip(), before);
		went.writes({ 'nest.txt': 'twigs\nmore twigs\na lining\nthree eggs\n' });
		await went.turnEnds();
		assert.equal(tip(), headOf(two));
		assert.equal(codeOf(two).length, 1);
	});

	await step('a secret in a Section holds the memory and not the code, until it is out of the file', async () => {
		const before = tip();
		await went.closesSection('The eggs are counted', { found: `the gate opens with ${secret}`, next: 'a fourth egg, then close the Task' });
		went.writes({ 'nest.txt': 'twigs\nmore twigs\na lining\nthree eggs, counted\n' });
		const code = git(w.memory, 'rev-parse', codeOf(two)[0]!);
		await went.turnEnds();
		assert.equal(tip(), before);
		assert.notEqual(git(w.memory, 'rev-parse', codeOf(two)[0]!), code, 'the code went on');
		const { context } = here.starts();
		assert.match(context, /the secret scan found what must not leave this machine: projects\/.*\/tasks\/feat-nest\.md, line \d+ \(github\)/);
		assert.ok(!context.includes(secret));
		two.edit(taskFile(two, 'feat-nest'), secret, 'what the vault holds');
		assert.match(here.kalfa(['sync', 'now']), /The Shared home is in step/);
		assert.equal(tip(), headOf(two));
	});

	let back: Session, last: Session;
	await step('back on one, the session that starts has the new rules, the answer and the way to the code', () => {
		one.timePasses();
		back = one.session('main-4', { dir: heronOf.one, agent: 'heron' });
		const { context } = back.starts();
		assert.match(context, /Rules changed on another machine and came in as this session started/);
		assert.match(context, /- Keep each line under eighty characters \(short-lines\)/);
		assert.match(context, /\(count-eggs\)/);
		assert.match(readFileSync(join(one.home, '.claude/rules/kalfa-personal/always.md'), 'utf8'), /under eighty characters/);
		assert.match(context, /Machine two: last synced this minute; in work: .*a worker on Task feat-nest \(heron\)/);
		assert.match(context, /Unfinished code on two: heron, branch feat\/nest \(Task feat-nest\): 2 commits that origin does not have and edits/);
		assert.match(context, /- feat-nest: Make the nest bigger\n {2}Held on two, another machine/);
		assert.match(context, /- a-branch-for-the-nest \(answered, heron → ibis\) \[taken on two\]/);
	});

	await step('the code comes back over the old edits, which are kept, and the Task closes with a push', async () => {
		assert.match(back.refused(['sync', 'pickup', 'feat/nest']), /booster session .* \(worker\) works in .*, so nothing was changed there/);
		one.closes(worker.id);
		assert.match(await back.picksUp('feat/nest'), /What was here before is kept for 30 days under refs\/kalfa\/kept\/feat\/nest\//);
		assert.equal(inUse(one), 'two');
		back.gets('Finish the nest');
		back.kalfa(['agents', 'worker', '--branch', 'feat/nest', '--here']);
		last = one.started();
		assert.equal(last.dir, worker.dir);
		assert.equal(last.reads('nest.txt'), 'twigs\nmore twigs\na lining\nthree eggs, counted\n');
		assert.equal(last.reads('sketch.txt'), 'drawn by hand\n', 'a file that never left is still there');
		const [kept] = last.git('for-each-ref', '--format=%(refname)', 'refs/kalfa/kept').split('\n');
		assert.equal(last.git('show', `${kept}:nest.txt`), 'twigs\nmore twigs\nhalf a lining');

		last.starts();
		const handoff = last.kalfa(['planner', 'task', 'show', '--handoff', '--task', 'feat-nest']);
		assert.match(handoff, /Sections closed: The nest is measured; The nest is wider; The nest is lined; The eggs are counted/);
		assert.match(handoff, /Next: a fourth egg, then close the Task/);
		assert.match(last.kalfa(['agents', 'request', 'show', THREAD]), /The third branch of the oak/);
		last.kalfa(['agents', 'request', 'done', THREAD]);
		last.writes({ 'nest.txt': 'twigs\nmore twigs\na lining\nfour eggs\n' });
		last.git('commit', '-qam', 'the fourth egg');
		last.git('push', '-q', 'origin', 'feat/nest');
		await last.closesTask('feat-nest', 'four eggs lie in it');
		last.kalfa(['planner', 'task', 'reconciled', '--task', 'feat-nest']);
		assert.ok(one.calls().some((line) => line.startsWith(`prompt ${back.id} kalfa worker result `)), 'its result comes to the session that went on with it');
		await last.turnEnds();
		one.closes(last.id);
		assert.equal(tip(), headOf(one));
		assert.deepEqual(codeOf(one), []);
	});

	await step('on two nothing is left to pick up but the checkout itself, and the closed Task is named', async () => {
		two.closes(went.id);
		two.timePasses();
		const { context } = here.starts('clear');
		assert.match(context, /Closed on another machine since the last session here .*\n- feat-nest on one \(Done when holds\): Make the nest bigger/);
		assert.doesNotMatch(context, /Unfinished code on one/);
		assert.doesNotMatch(context, /- feat-nest: /, 'it is no open Task any more');
		assert.match(context, /The work here on heron, branch feat\/nest went on on one, and origin has all of it/);
		await here.picksUp('feat/nest');
		assert.equal(went.reads('nest.txt'), 'twigs\nmore twigs\na lining\nfour eggs\n');
		assert.equal(went.git('status', '--porcelain'), '');
		await here.turnEnds();
		assert.equal(went.git('rev-parse', 'HEAD'), git(origins[0]!, 'rev-parse', 'feat/nest'));
		assert.deepEqual([codeOf(one), codeOf(two)], [[], []]);
		assert.match(here.kalfa(['sync', 'pickup']), /No other machine has unfinished code that is not here/);
		assert.doesNotMatch(here.starts().context, /went on on one/);
	});

	await step('a Section on each machine in one Task Record stops the sync, and the repair keeps both', async () => {
		w.memoryIs('gone');
		await reeds.closesSection('The near reeds are cut', { next: 'cut the far ones' });
		await here.closesSection('The far reeds are looked at', { next: 'wait for autumn' }, '--task', 'feat-reeds');
		w.memoryIs('there');
		await reeds.turnEnds();
		assert.equal(tip(), headOf(one));
		const before = filesOf(two.shared);
		two.timePasses();
		const { context } = here.starts();
		assert.match(context, /Shared home: .*tasks\/feat-reeds\.md/s);
		assert.deepEqual(filesOf(two.shared), before, 'the live files stay');

		const told = here.refused(['sync', 'now']);
		const path = /(\/\S*\/merge)\b/.exec(told)?.[1];
		assert.ok(path, told);
		// The Sections of both in the order of their times, with one Next for the two.
		const file = join('projects', HERON, 'tasks/feat-reeds.md');
		const [far, near] = [2, 3].map((side) => git(path, 'show', `:${side}:${file}`).split('\n## ')) as [string[], string[]];
		writeFileSync(join(path, file), `${[far[0], near[1]!.replace('cut the far ones', 'the far ones, in autumn'), far[1]!.replace('wait for autumn', 'the far ones, in autumn')].join('\n## ')}\n`);
		git(path, 'add', file);
		here.kalfa(['sync', 'now']);
		one.timePasses();
		back.starts();
		for (const machine of [one, two]) assert.match(machine.kalfa(machine === one ? heronOf.one : heronOf.two, ['planner', 'task', 'show', '--handoff', '--task', 'feat-reeds']), /Sections closed: The near reeds are cut; The far reeds are looked at\n[^]*Next: the far ones, in autumn/);
	});

	await step('at the end both machines hold the same, find no fault, and the remote has nothing of a Local project, no path of a HOME and not the secret', async () => {
		await back.turnEnds();
		here.kalfa(['sync', 'now']);
		back.kalfa(['sync', 'now']);
		assert.deepEqual(filesOf(two.shared), filesOf(one.shared));
		assert.equal(headOf(two), headOf(one));
		for (const [machine, dir] of [[one, heronOf.one], [two, heronOf.two], [one, camp.dir]] as const) {
			// A core Module is in every build, also of a repository that named none.
			machine.kalfa(dir, ['setup', 'build']);
			const doctor = machine.kalfa(dir, ['setup', 'doctor']);
			assert.doesNotMatch(doctor, /problem|waiting|wait here/);
			assert.match(doctor, /Shared home: last synced this minute; nothing waits here/);
			assert.equal(machine.kalfa(dir, ['memory', 'lint']).trim(), 'no findings');
		}

		const all = everythingIn(w.memory, origins);
		for (const known of ['moss is warm', 'half a lining', 'a wider nest', 'Look at the far bank', 'sketch.txt']) assert.ok(all.includes(known), `the search sees what was sent: ${known}`);
		for (const word of [LOCAL, CAMP, w.root, one.home, secret, 'not for others', 'drawn by hand']) assert.ok(!all.includes(word), `the remote has '${word}': ${all.split('\n').filter((line) => line.includes(word)).slice(0, 5).join(' | ')}`);
		rmSync(w.root, { recursive: true });
	});
});
