// What the events of a session do to the Shared home of two machines (ADR
// 0004): its start takes in what the other machine sent before it reads
// anything, the end of its turns sends what it wrote, and a machine without the
// Module does neither. What several sessions do at one moment, and what runs in
// the background, is in processes of its own, as with a harness.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { claudeAdapter } from '../../src/adapters/claude/adapter.ts';
import { adapters } from '../../src/adapters/index.ts';
import { installCommand } from '../../src/cli/commands/install.ts';
import { main } from '../../src/cli/main.ts';
import { personalLayer, projectLayerOfKey } from '../../src/core/memory/home.ts';
import { tryFileLock } from '../../src/core/memory/home-lock.ts';
import { moduleDirs } from '../../src/core/module-dirs.ts';
import { commitPack, type PackRule } from '../../src/core/rules/pack.ts';
import { settingsPath } from '../../src/core/settings.ts';
import { captureIo, factLines, gitRepo, tempDir, tempRepo } from '../../test/helpers.ts';
import { gets } from '../../test/shim-fixtures.ts';
import { noteWork } from './apart.ts';
import { runApart } from './background.ts';
import { hasTurns } from './checkout-store.ts';
import { githubToken } from './made-up-secrets.ts';
import { MACHINES, machinesOf } from './machines.ts';
import { syncLock, waitingCommits } from './sync.ts';
import { filesOf, git, inProject, KEY, type Machine, overSsh, recordText, refusedRead, twoMachines } from './sync-fixtures.ts';
import { machineLockPath, mergeDir, noteState, readState, waiterPath } from './sync-folder.ts';

const BIN = fileURLToPath(new URL('../../src/cli/bin.ts', import.meta.url));

// kalfa asks the session host for its projects; the one of the machine that runs the tests is not asked.
const bin = tempDir();
writeFileSync(join(bin, 'booster'), '#!/bin/sh\necho \'{"projects":[]}\'\n', { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const HOOKS = { 'session.start': 'SessionStart', 'turn.end': 'Stop', 'prompt.submit': 'UserPromptSubmit' } as const;

/** A checkout of the Shared project on a machine, as a session works in it. */
function checkout(name = KEY): string {
	const dir = gitRepo({ 'a.txt': 'a\n', '.gitignore': '.kalfa/\n' });
	git(dir, 'add', 'a.txt', '.gitignore');
	git(dir, 'commit', '-q', '-m', 'first');
	git(dir, 'branch', '-M', 'main');
	git(dir, 'remote', 'add', 'origin', `git@github.com:${name.slice('github.com/'.length)}.git`);
	return dir;
}

const payload = (cwd: string, event: keyof typeof HOOKS, more: Record<string, unknown> = {}) =>
	JSON.stringify({ session_id: 's', transcript_path: join(cwd, 'none.jsonl'), cwd, hook_event_name: HOOKS[event], ...(event === 'session.start' && { source: 'startup' }), ...(event === 'prompt.submit' && { prompt: 'go on' }), ...more });

interface Report {
	context: string;
	notice: string;
}

const reportOf = (out: string): Report => {
	const { hookSpecificOutput, systemMessage = '' } = out ? JSON.parse(out) : {};
	return { context: hookSpecificOutput?.additionalContext ?? '', notice: systemMessage };
};

async function kalfa({ env }: Machine, cwd: string, args: string[], stdin = ''): Promise<{ code: number; out: string; err: string }> {
	const io = captureIo(cwd, env, stdin);
	const code = await main(args, io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

/** The report of a session that starts in `cwd`. */
async function start(machine: Machine, cwd: string, more?: Record<string, unknown>): Promise<Report> {
	const { code, out, err } = await kalfa(machine, cwd, ['setup', 'hook', 'claude', 'session.start'], payload(cwd, 'session.start', more));
	assert.deepEqual([code, err], [0, '']);
	return reportOf(out);
}

/** The same events in a process of their own; what it said, and how long it took. */
const apart = ({ env }: Machine, cwd: string, event: keyof typeof HOOKS): Promise<{ out: string; ms: number }> => {
	const at = Date.now();
	const child = spawn(process.execPath, [BIN, 'hook', 'claude', event], { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
	child.stdin.end(payload(cwd, event));
	let out = '';
	child.stdout.on('data', (data) => (out += data));
	return new Promise((resolve) => child.once('close', () => resolve({ out, ms: Date.now() - at })));
};

async function until(holds: () => boolean, what: string, ms = 30_000): Promise<void> {
	for (const end = Date.now() + ms; !holds(); await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < end, what);
}

/** `kalfa setup install` on the machine: it needs a built kalfa, and the tests run before the build. */
async function install({ env }: Machine): Promise<void> {
	const built = tempRepo({ 'package.json': '{}\n', 'dist/kalfa-hook': '', 'dist/adapters/claude/status-tap': '' });
	assert.equal(await installCommand(adapters, moduleDirs, () => built).run([], captureIo(env.HOME!, env)), 0);
}

/** Puts the last try out of the window in which sessions share it. */
const later = ({ home }: Machine) => noteState(home, { tried: new Date(Date.now() - 3 * 60_000).toISOString() });

const line = (report: Report) => report.context.split('\n').filter((l) => l.startsWith('Shared home: '));

test('a session start has what the other machine sent, in its rules, its memory and its Tasks, and says how the sync stands', async () => {
	const { one, two } = await twoMachines();
	const repo = checkout();
	await kalfa(one, repo, ['rules', 'add', '--layer', 'personal', '--id', 'from-one', '--summary', 'A rule of the first machine.']);
	await kalfa(one, repo, ['planner', 'task', 'start', '--task', 'feat-x', '--done-when', 'it is done', 'A goal of the first machine']);
	one.write({ [one.path('a-fact')]: recordText('A fact of the first machine') });
	await one.synced();

	const report = await start(two, checkout());
	assert.match(report.context, /A rule of the first machine\./);
	assert.match(report.context, /feat-x: A goal of the first machine/);
	assert.match(report.context, /- \[fact\] A fact of the first machine/);
	assert.deepEqual(line(report), ['Shared home: last synced this minute; nothing waits here.']);
	assert.match(report.notice, /Shared home last synced this minute/);
	assert.notEqual(git(two.home, 'rev-parse', 'HEAD'), git(one.home, 'rev-parse', 'HEAD'), 'a start sends nothing');
});

const rule = (id: string, text: string, more: Partial<PackRule> = {}): PackRule => ({ id, form: 'always', text, ...more });

test('a rule or a skill that comes in with a session start, after the harness read its files, is in the report of that session, and one that went is named', async () => {
	const { one, two } = await twoMachines();
	const personalOf = (m: Machine) => personalLayer(m.home);
	const projectOf = (m: Machine) => projectLayerOfKey(m.home, KEY);
	commitPack([
		{ layer: personalOf(one), write: [rule('stays', 'This one stays.'), rule('changes', 'The old text.'), rule('goes', 'This one goes.'), rule('steps', 'Old steps.', { form: 'skill', description: 'Use for the old work.' })] },
		{ layer: projectOf(one), write: [rule('of-project', 'The old one of the project.'), rule('project-goes', 'Another of the project.')] },
	], 'rules');
	await one.synced();
	await two.synced();
	await install(two);
	const repo = checkout();
	later(two);
	const before = await start(two, repo);
	assert.doesNotMatch(before.context, /changed on another machine|This one stays/, 'the files have them');

	commitPack([
		{ layer: personalOf(one), write: [rule('changes', 'The new text.'), rule('by-path', 'A rule by path.', { form: 'path', paths: ['src/**'] }), rule('steps', 'New steps.', { form: 'skill', description: 'Use for the new work.' }), rule('of-one', 'A rule of the first machine alone.', { machine: 'one' })], remove: [rule('goes', '')] },
		{ layer: projectOf(one), write: [rule('of-project', 'The new one of the project.')], remove: [rule('project-goes', '')] },
	], 'rules');
	await one.synced();
	later(two);
	const { context, notice } = await start(two, repo);
	const news = /Rules changed on another machine[^]*?(?=\n\n)/.exec(context)?.[0] ?? '';
	assert.match(news, /They hold from now on, whatever those files or the list of skills say:\nOf the Personal layer, new or changed:\n/);
	assert.match(news, /- The new text\./);
	assert.match(news, /- A rule by path\.\s+\(It applies to the files that match src\/\*\*/);
	assert.match(news, /When the work is this: Use for the new work\. Read the procedure in .*skills\/steps\/SKILL\.md first/);
	assert.match(news, /Of the Personal layer, no longer a rule here: goes/);
	assert.match(news, /Of the Project layer \(github\.com\/o\/app\), no longer a rule here: project-goes/);
	assert.doesNotMatch(news, /This one stays|of the project\.|first machine alone/);
	assert.equal(context.split('The new one of the project.').length, 2, 'the report has the whole pack of the project anyway, so once');
	assert.match(notice, /rules changed on another machine/);
	const files = readFileSync(join(two.env.HOME!, '.claude/rules/kalfa-personal/always.md'), 'utf8');
	assert.match(files, /The new text\./);
	assert.doesNotMatch(files, /This one goes/);

	later(two);
	assert.doesNotMatch((await start(two, repo)).context, /changed on another machine/, 'the next one has them in its files');
});

test('a sync that no session waits for brings the rule files of the harnesses up to date, so the next session reads the new ones', async () => {
	const { one, two } = await twoMachines();
	commitPack([{ layer: personalLayer(one.home), write: [rule('a-rule', 'The old text.')] }], 'rules');
	await one.synced();
	await two.synced();
	await install(two);
	const file = join(two.env.HOME!, '.claude/rules/kalfa-personal/always.md');
	assert.match(readFileSync(file, 'utf8'), /The old text/);
	for (const [text, args] of [['By kalfa sync now.', ['sync', 'now']], ['By the background.', ['sync', 'background']], ['By kalfa sync away.', ['sync', 'away']], ['By kalfa sync run.', ['sync', 'run', '--json']]] as const) {
		commitPack([{ layer: personalLayer(one.home), write: [rule('a-rule', text)] }], 'rules');
		await one.synced();
		// The background asks the remote only when something waits to go.
		two.write({ [two.path('own')]: recordText(text) });
		assert.equal((await kalfa(two, tempDir(), [...args])).code, 0);
		assert.ok(readFileSync(file, 'utf8').includes(text), args.join(' '));
		await one.synced();
	}
});

/** How often git asked the remote for what it has. */
const fetches = (calls: string) => calls.split('\n').filter((call) => call.includes('upload-pack')).length;

test('a second session start within two minutes asks the remote nothing, and neither does one after a compaction or of a subagent', async () => {
	const { one, two, calls } = await overSsh();
	const repo = checkout();
	await start(two, repo);
	assert.equal(fetches(calls()), 1);
	one.write({ [one.path('later')]: recordText('From one') });
	git(one.home, 'push', '-q', join(two.home, '..', '..', '..', '..', '..', 'remote.git'), 'HEAD:memory');
	assert.equal(line(await start(two, repo)).length, 1);
	later(two);
	assert.equal(line(await start(two, repo, { source: 'compact' })).length, 1, 'it still hears how the sync stands');
	assert.deepEqual(line(await start(two, repo, { agent_id: 'a1' })), []);
	assert.equal(fetches(calls()), 1);
	assert.ok(!existsSync(join(two.home, two.path('later'))));
	await start(two, repo);
	assert.equal(fetches(calls()), 2);
	assert.ok(existsSync(join(two.home, two.path('later'))));
});

test('sessions that start at the same moment share one fetch, and each has what it brought', async () => {
	const { one, two, bare, mode, calls } = await overSsh();
	await kalfa(one, checkout(), ['planner', 'task', 'start', '--task', 'feat-x', '--done-when', 'it is done', 'A goal of the first machine']);
	git(one.home, 'push', '-q', bare, 'HEAD:memory');
	mode('slow');
	const repo = checkout();
	const reports = await Promise.all(Array.from({ length: 4 }, () => apart(two, repo, 'session.start')));
	assert.equal(fetches(calls()), 1);
	for (const { out } of reports) assert.match(reportOf(out).context, /feat-x: A goal of the first machine/, `a session said: ${out || 'nothing'}`);
});

/** What a session start may take at the most: the limit of its sync, and the rest of it on a slow machine. */
const START_MS = 4_000 + 3_000;

test('a session start stays within its limit with a remote that is slow, does not answer, refuses the key or is gone; its line says why nothing came', async () => {
	const { one, two, mode } = await overSsh();
	const repo = checkout();
	two.write({ [two.path('own')]: recordText('From two') });
	await start(one, repo);
	for (const [how, says] of [
		['slow', /^Shared home: last synced this minute; \d commits? waits? here\.$/],
		['hangs', /^Shared home: last synced this minute; \d commits? waits? here\. What another machine sent since is not here, because the last try did not come to its end: the remote did not answer within 4 s\. kalfa sync now tries again at once\.$/],
		['refused', /because the last try did not come to its end: .*the remote refused the key/],
		['gone', /because the last try did not come to its end: .*Network is unreachable/],
	] as const) {
		mode(how);
		later(two);
		const before = filesOf(two.home)[two.path('own')];
		const { out, ms } = await apart(two, repo, 'session.start');
		const report = reportOf(out);
		assert.match(line(report)[0] ?? report.context, says, how);
		assert.ok(ms < START_MS, `${how}: it took ${ms} ms`);
		assert.match(how === 'slow' ? report.notice : 'kalfa: Shared home: last', /Shared home/);
		assert.equal(filesOf(two.home)[two.path('own')], before);
		if (how === 'slow') continue;
		assert.match(report.notice, /^kalfa: Shared home: last synced/m, 'the Operator sees it too');
		const again = Date.now();
		assert.match(line(await start(two, repo))[0]!, says, 'a try that failed is shared too, and still told');
		assert.ok(Date.now() - again < 2_000, how);
	}
	// A background run that hangs has the lock.
	mode('slow');
	later(two);
	const other = (await syncLock(two.home))!;
	const { out, ms } = await apart(two, repo, 'session.start');
	other.release();
	assert.match(reportOf(out).context, /Another sync is still at work, so what another machine sent since can be missing here/);
	assert.ok(ms < START_MS, `it took ${ms} ms`);
});

test('a push that the sync refuses is told at each session start with its reason, though the start itself takes in what is new', async () => {
	const { one, two } = await overSsh();
	const repo = checkout();
	one.write({ [one.path('own')]: recordText('From one') });
	assert.equal((await one.sync({ ask: async () => 'open' })).outcome, 'refused');
	two.write({ [two.path('new')]: recordText('From two') });
	await two.synced({ ask: refusedRead });
	later(one);
	const report = await start(one, repo);
	assert.ok(existsSync(join(one.home, one.path('new'))));
	assert.match(line(report)[0]!, /^Shared home: last synced this minute; 2 commits wait here, because the last push did not go through: .*it is not private, and nothing is sent.*\.$/);
	assert.match(report.notice, /^kalfa: Shared home: last synced this minute; 2 commits wait here, because/m);
	await one.synced({ ask: refusedRead });
	assert.match(line(await start(one, repo))[0]!, /^Shared home: last synced this minute; \d commits? waits? here\.$|nothing waits here\.$/);
});

test('a merge that waits for a person is named at each session start and in doctor with its files and what to do, and the live files stay', async () => {
	const { one, two } = await twoMachines();
	const path = inProject('same.md');
	one.write({ [path]: recordText('One text') });
	await one.synced();
	two.write({ [path]: recordText('Another text') });
	const repo = checkout();
	for (const n of [1, 2]) {
		const report = await start(two, repo);
		assert.match(line(report)[0]!, new RegExp(`^Shared home: a merge waits for a person since .*: ${path} \\(both machines changed it\\)\\. Until it is repaired this machine neither sends nor receives; every session goes on reading and writing\\. Tell the Operator, and repair it together: kalfa sync now shows both texts and what to do\\.$`), `start ${n}`);
		assert.match(report.notice, /^kalfa: Shared home: a merge waits for a person/m);
		assert.equal(two.read(path), recordText('Another text'));
	}
	assert.match(factLines((await kalfa(two, repo, ['setup', 'doctor'])).out), /^ {2}Shared home: a merge waits for a person since .*same\.md/m);
	writeFileSync(join(mergeDir(two.home), path), recordText('Both texts'));
	git(mergeDir(two.home), 'add', path);
	assert.equal((await kalfa(two, repo, ['sync', 'now'])).code, 0);
	assert.match(factLines((await kalfa(two, repo, ['setup', 'doctor'])).out), /^ {2}Shared home: last synced this minute; nothing waits here\.$/m);
});

test('the line on the sync is whole in a report that gives way to the cap of the harness', async () => {
	const { one, two } = await twoMachines();
	const path = inProject('same.md');
	one.write({ [path]: recordText('One text') });
	await one.synced();
	two.write({ [path]: recordText('Another text') });
	commitPack([{ layer: projectLayerOfKey(two.home, KEY), write: Array.from({ length: 40 }, (_, n) => rule(`rule-${n}`, `Rule ${n} ${'x'.repeat(400)}.`)) }], 'rules');
	const report = await start(two, checkout());
	assert.match(report.notice, /the context for session\.start was too long/);
	assert.ok(report.context.length <= claudeAdapter.contextCap!);
	assert.match(line(report)[0]!, /a merge waits for a person since .*kalfa sync now shows both texts and what to do\.$/);
});

test('settings of the sync that are wrong are told at the session start, and the report of the rest comes', async () => {
	const { two } = await twoMachines();
	writeFileSync(settingsPath(two.env), readFileSync(settingsPath(two.env), 'utf8').replace(/remote: .*/, 'remote: https://git.test/x.git'));
	const report = await start(two, checkout());
	assert.match(line(report)[0]!, /this machine does not sync before its settings are right: .*give the ssh URL of the private repository/);
	assert.match(report.notice, /^kalfa: Shared home: this machine does not sync/m);
});

/** The last process that this test started in the background has ended, so no test leaves one. */
const isFree = (path: string): boolean => {
	const lock = tryFileLock(path);
	lock?.release();
	return Boolean(lock);
};

/**
 * Whether a process holds the lock, seen from SQLite's journal beside it, which
 * is there as long as the lock is held. isFree takes the lock for a moment, and
 * a waiter that starts in that moment finds it taken and ends.
 */
const isHeld = (path: string): boolean => existsSync(`${path}-journal`);

test("turns that end at the same moment send everything; a turn's end says nothing, and one that changed nothing sends nothing", async () => {
	const { one, two, bare, tip } = await twoMachines();
	const repo = checkout();
	one.write({ [one.path('first')]: recordText('First') });
	const ends = [apart(one, repo, 'turn.end'), apart(one, repo, 'turn.end'), apart(one, repo, 'turn.end')];
	one.write({ [one.path('second')]: recordText('Second') });
	ends.push(apart(one, repo, 'turn.end'));
	for (const { out } of await Promise.all(ends)) assert.equal(out, '');
	await until(() => waitingCommits(one.home) === 0 && tip() === one.state().head, 'what the turns wrote is at the remote');
	await two.synced();
	assert.deepEqual(two.state(), one.state());

	// What the machine says of itself goes out after the branch, in a push of its own.
	await until(() => git(bare, 'for-each-ref', `${MACHINES}one`) !== '' && !hasTurns(one.home) && isFree(machineLockPath(one.home)), 'no push is at work any more');

	// The remote stays as it is, and is not even asked: without it nothing fails.
	const { tried } = readState(one.home);
	rmSync(bare, { recursive: true });
	assert.deepEqual((await kalfa(one, repo, ['sync', 'background'])), { code: 0, out: '', err: '' });
	assert.deepEqual([readState(one.home).tried, readState(one.home).fault], [tried, undefined]);
});

test('the end of a turn takes a typed prompt to the other machine, also when the turn wrote nothing; its next session start has the mark', async () => {
	const { one, two, bare, tip } = await twoMachines();
	const [repo, other] = [checkout(), checkout()];
	await start(one, repo);
	await start(two, other);
	const ref = () => git(bare, 'for-each-ref', '--format=%(objectname)', `${MACHINES}one`);
	gets(one.env, 'go on');
	const branch = tip();
	await apart(one, repo, 'turn.end');
	await until(() => ref() !== '', 'the machine said of itself that it is in use');
	assert.equal(tip(), branch);
	later(two);
	assert.match((await start(two, other)).context, /^Machine one: last synced this minute; /m);
	assert.equal(machinesOf(two.env)!.inUse, 'one');

	gets(two.env, 'now here');
	assert.equal(machinesOf(two.env)!.inUse, 'two');
	await apart(two, other, 'turn.end');
	await until(() => git(bare, 'for-each-ref', `${MACHINES}two`) !== '', 'and the other one too');
	later(one);
	await start(one, repo);
	assert.equal(machinesOf(one.env)!.inUse, 'two');
});

test('a turn that ends while a session start has the sync waits for it, so its commit is not left behind', async () => {
	const { one, tip } = await twoMachines();
	const held = (await syncLock(one.home))!;
	one.write({ [one.path('first')]: recordText('First') });
	const before = tip();
	assert.equal((await apart(one, checkout(), 'turn.end')).out, '');
	await new Promise((resolve) => setTimeout(resolve, 1_500));
	assert.equal(tip(), before);
	held.release();
	await until(() => tip() === one.state().head, 'the commit of the turn is at the remote');
});

test('a push that does not arrive is made by the end of the next turn, also when that one changed nothing, and the next session start says what is wrong', async () => {
	const { one, bare, tip } = await twoMachines();
	const repo = checkout();
	one.write({ [one.path('first')]: recordText('First') });
	const gone = `${bare}.gone`;
	spawnSync('mv', [bare, gone]);
	await kalfa(one, repo, ['sync', 'background']);
	assert.match(line(await start(one, repo))[0]!, /[12] commits? waits? here\. What another machine sent since is not here, because/);
	spawnSync('mv', [gone, bare]);
	await kalfa(one, repo, ['sync', 'background']);
	assert.equal(tip(), one.state().head);
	assert.equal(readState(one.home).fault, undefined);
});

test('a Section and a Task that close send their record, also where the harness tells no end of a turn', async () => {
	const { one, tip } = await twoMachines();
	const repo = checkout();
	const run = (args: string[], stdin = '') => spawnSync(process.execPath, [BIN, ...args], { cwd: repo, env: one.env, input: stdin, encoding: 'utf8' });
	assert.equal(run(['planner', 'task', 'start', '--task', 'feat-x', '--done-when', 'it is done', 'A goal']).status, 0);
	for (const [args, stdin] of [[['planner', 'section', 'close', 'A part', '--task', 'feat-x'], '**Done:** x\n**Decisions:** x\n**Found:** x\n**Next:** x\n'], [['planner', 'task', 'close', '--task', 'feat-x'], '**Done when:** holds — shown\n']] as const) {
		const { status, stderr } = run([...args], stdin);
		assert.equal(status, 0, stderr);
		await until(() => tip() === one.state().head, args.join(' '));
	}
});

test('after the idle minutes one process of the machine sends what was changed by hand and what an interrupted turn wrote, and then ends', async () => {
	const { one, two, tip } = await twoMachines({ idle: 0.05 });
	const repo = checkout();
	// The turn of this command is interrupted: no event says that it ended.
	const add = (id: string) => spawnSync(process.execPath, [BIN, 'rule', 'add', '--layer', 'project', '--id', id, '--summary', 'A rule'], { cwd: repo, env: one.env, input: '', encoding: 'utf8' });
	const before = tip();
	const { status, stderr } = add('first');
	assert.equal(status, 0, stderr);
	assert.equal(tip(), before, 'a write itself sends nothing');
	await until(() => isHeld(waiterPath(one.home)), 'one process waits');
	assert.equal(add('second').status, 0);
	writeFileSync(join(one.home, one.path('by-hand')), recordText('By hand'));
	// On a slow machine the first process can end before the second rule is written, which then starts another one.
	await until(() => !isHeld(waiterPath(one.home)) && tip() === one.state().head, 'the process ends by itself, with all sent');
	await two.synced();
	assert.ok(two.read(two.path('by-hand')));
});

test('the wait for the idle minutes starts again with each sign of work, also one during the last send, and one process does it for all', async () => {
	const { one, tip } = await twoMachines({ idle: 0.02 });
	const idleMs = 0.02 * 60_000;
	noteWork(one.home);
	const at = Date.now();
	const sent: number[] = [];
	const after = () => {
		sent.push(Date.now() - at);
		if (sent.length > 1) return;
		one.write({ [one.path('meanwhile')]: recordText('Written during the send') });
		noteWork(one.home);
	};
	const first = runApart(one.env, 'idle', { after });
	await kalfa(one, tempDir(), ['sync', 'background', '--idle']);
	assert.ok(Date.now() - at < idleMs, 'one that finds another ends at once');
	await new Promise((resolve) => setTimeout(resolve, idleMs / 2));
	noteWork(one.home);
	await first;
	assert.equal(sent.length, 2);
	assert.ok(sent[0]! >= idleMs * 1.5 - 20 && sent[1]! >= sent[0]! + idleMs - 20, sent.join(', '));
	assert.equal(tip(), one.state().head);
});

test('a process that waited while kalfa was built again leaves the send to one of the new build', async () => {
	const { one, tip } = await twoMachines({ idle: 0.01 });
	one.write({ [one.path('first')]: recordText('First') });
	noteWork(one.home);
	let builds = 0;
	await runApart(one.env, 'idle', { after: () => assert.fail('the old build sent') }, () => builds++);
	await until(() => tip() === one.state().head, 'the new one sent it');
	await until(() => isFree(waiterPath(one.home)), 'and ends too');
});

test('with the Module off, or without a sync list, no event reaches the remote or starts a sync, and a session start says nothing of it', async () => {
	const offs: [(text: string) => string, RegExp][] = [
		[(text) => text.replace('modules: [sync]', 'modules: []'), /the Module sync is off here\nTurn it on: /],
		[(text) => text.replace(/^sync-list: .*\n/m, ''), /this machine does not sync, so its memory stays here/],
	];
	for (const [off, refused] of offs) {
		const { one, two, bare, tip } = await twoMachines();
		one.write({ [one.path('first')]: recordText('First') });
		await one.synced();
		writeFileSync(settingsPath(two.env), off(readFileSync(settingsPath(two.env), 'utf8')));
		const repo = checkout();
		const before = tip();
		const report = await start(two, repo);
		assert.deepEqual(line(report), []);
		assert.doesNotMatch(report.notice, /Shared home/);
		const run = (args: string[], stdin = '') => spawnSync(process.execPath, [BIN, ...args], { cwd: repo, env: two.env, input: stdin, encoding: 'utf8' });
		for (const [args, stdin] of [
			[['setup', 'hook', 'claude', 'turn.end'], payload(repo, 'turn.end')],
			[['planner', 'task', 'start', '--task', 'feat-x', '--done-when', 'it is done', 'A goal'], ''],
			[['planner', 'section', 'close', 'A part', '--task', 'feat-x'], '**Done:** x\n**Decisions:** x\n**Next:** x\n'],
			[['planner', 'task', 'close', '--task', 'feat-x'], '**Done when:** holds — shown\n'],
		] as const) assert.equal(run([...args], stdin).status, 0, args.join(' '));
		await new Promise((resolve) => setTimeout(resolve, 700));
		assert.equal(tip(), before);
		assert.ok(!existsSync(`${two.home}.sync`), 'no sync has run here');
		assert.match(run(['sync', 'away']).stderr, refused);
		assert.ok(existsSync(bare));
		// The shim starts no Node at the end of a turn: no table names it.
		assert.doesNotMatch(readFileSync(join(two.env.HOME!, '.cache/kalfa/events'), 'utf8'), /^turn\.end/m);
	}
});

test('the event table of a machine that syncs names the end of a turn, and the settings of a repository change that nowhere', async () => {
	const { one } = await twoMachines();
	const repo = checkout();
	await start(one, repo);
	assert.match(readFileSync(join(one.env.HOME!, '.cache/kalfa/events'), 'utf8'), /^turn\.end$/m);
	const other = tempDir();
	const off: Machine = { ...one, env: { ...one.env, HOME: other } };
	writeFileSync(join(repo, 'kalfa.yaml'), 'schema: 1\nmodules: [sync]\n');
	await start(off, repo);
	assert.doesNotMatch(readFileSync(join(repo, '.kalfa/events'), 'utf8'), /turn\.end/);
});

test('kalfa sync away syncs at once, sends the unfinished code of every checkout, and names what is on this machine alone', async () => {
	const { one, two, tip } = await twoMachines();
	const repo = checkout();
	const origin = join(tempDir(), 'origin.git');
	git(repo, 'clone', '-q', '--bare', repo, origin);
	git(repo, 'fetch', '-q', origin, 'main:refs/remotes/origin/main');
	const open = async (branch: string) => {
		git(repo, 'checkout', '-q', '-b', branch, 'main');
		assert.equal((await kalfa(one, repo, ['planner', 'task', 'start', '--done-when', 'it is done', `The goal of ${branch}`])).code, 0);
	};
	await open('feat/pushed');
	await open('feat/commits');
	writeFileSync(join(repo, 'b.txt'), 'b\n');
	git(repo, 'add', 'b.txt');
	git(repo, 'commit', '-q', '-m', 'second');
	await open('feat/edits');
	writeFileSync(join(repo, 'a.txt'), 'changed\n');
	writeFileSync(join(repo, 'new.txt'), 'new\n');
	// A worktree whose code cannot go, where no turn ended.
	const stopped = join(tempDir(), 'stopped');
	git(repo, 'worktree', 'add', '-q', '-b', 'feat/stopped', stopped, 'main');
	writeFileSync(join(stopped, 'a.txt'), `key = ${githubToken()}\n`);
	const { code, out } = await kalfa(one, repo, ['sync', 'away']);
	assert.equal(code, 0);
	assert.equal(tip(), one.state().head);
	const [said, ...rest] = out.split('\n\n').join('\n').split('\n');
	assert.match(said!, /^The Shared home is in step: \d+ commits went to the remote$/);
	assert.deepEqual(rest, [
		'This unfinished code went along; kalfa sync pickup on the other machine goes on with it:',
		`  app, branch feat/edits (Task feat-edits), in ${repo}: edits; 1 file that git does not know stays here: new.txt`,
		'This unfinished code could not go along:',
		`  app, branch feat/stopped, in ${stopped}: the secret scan stopped it: a.txt:1 (github)`,
		'This code stays on this machine. Commit and push it where the work is to go on elsewhere:',
		`${KEY}, in ${repo}:`,
		'  Task feat-commits (feat/commits): 1 commit not pushed',
	]);
	assert.doesNotMatch(out, new RegExp(githubToken()));

	// On the other machine the records are there and the branches are not.
	const there = checkout();
	git(there, 'fetch', '-q', repo, 'feat/pushed:refs/remotes/origin/feat/pushed');
	const report = await start(two, there);
	assert.match(report.context, /- feat-edits: The goal of feat\/edits\n {2}Not here: the branch feat\/edits is not on this machine, nor on origin as of the last fetch; its unfinished code is on one: kalfa sync pickup feat\/edits$/m);
	assert.match(report.context, /^Unfinished code on one that did not go out: app, branch feat\/stopped\. kalfa sync away on one says why\.$/m);
	const { out: list } = await kalfa(two, there, ['planner', 'task', 'list']);
	assert.match(list, /^feat-edits {2}open .*; its unfinished code is on one: kalfa sync pickup feat\/edits\]/m);
	assert.match(list, /^feat-pushed {2}open {2}0 Section\(s\) {2}\[the branch feat\/pushed is on origin and not on this machine\] {2}The goal/m);
	assert.doesNotMatch((await kalfa(one, repo, ['planner', 'task', 'list'])).out, /the branch/);
	const none = await kalfa(two, there, ['sync', 'away']);
	assert.match(none.out, /No open Task of a Shared project here has code that is on this machine alone$/);
});

test('kalfa sync away tells of a stop, and still names the code that stays', async () => {
	const { one, two } = await twoMachines();
	const path = inProject('same.md');
	one.write({ [path]: recordText('One text') });
	await one.synced();
	two.write({ [path]: recordText('Another text') });
	const { code, out } = await kalfa(two, checkout(), ['sync', 'away']);
	assert.equal(code, 1);
	assert.match(out, /^A merge waits for a person/);
	assert.match(out, /No open Task of a Shared project here/);
});
