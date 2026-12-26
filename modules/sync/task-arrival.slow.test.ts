// A command that names a Task which another machine started (ADR 0004): it takes
// in what that machine sent and goes on, or says why nothing came in and what to
// do, in the time of a session start.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { adapters } from '../../src/adapters/index.ts';
import { installCommand } from '../../src/cli/commands/install.ts';
import { main } from '../../src/cli/main.ts';
import { HOME_FORMAT } from '../../src/core/memory/home-format.ts';
import { personalLayer } from '../../src/core/memory/home.ts';
import { moduleDirs } from '../../src/core/module-dirs.ts';
import { commitPack } from '../../src/core/rules/pack.ts';
import { settingsPath } from '../../src/core/settings.ts';
import type { TaskHeader } from '../../src/core/task-record.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { captureIo, gitRepo, tempDir, tempRepo } from '../../test/helpers.ts';
import { putRecord } from '../../test/task-fixtures.ts';
import { syncLock } from './sync.ts';
import { git, KEY, type Machine, overSsh, recordText, twoMachines } from './sync-fixtures.ts';
import { noteState } from './sync-folder.ts';

// kalfa asks the session host for its projects; the one of the machine that runs the tests is not asked.
const bin = tempDir();
writeFileSync(join(bin, 'booster'), '#!/bin/sh\necho \'{"projects":[]}\'\n', { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

function checkout(): string {
	const dir = gitRepo({ 'a.txt': 'a\n', '.gitignore': '.kalfa/\n' });
	git(dir, 'add', 'a.txt', '.gitignore');
	git(dir, 'commit', '-q', '-m', 'first');
	git(dir, 'branch', '-M', 'main');
	git(dir, 'remote', 'add', 'origin', `git@github.com:${KEY.slice('github.com/'.length)}.git`);
	return dir;
}

async function kalfa({ env }: Machine, cwd: string, args: string[], stdin = '') {
	const io = captureIo(cwd, env, stdin);
	const at = Date.now();
	const code = await main(args, io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n'), ms: Date.now() - at };
}

/** What `one` has goes to the remote, as after the end of a turn. */
const sends = (one: Machine, bare: string) => git(one.home, 'push', '-q', bare, 'HEAD:refs/heads/memory');

/** A Task that `one` starts and sends. */
function starts(one: Machine, bare: string, id: string, more: Partial<TaskHeader> = {}): void {
	const closing = more.status === 'closed' ? { close: new Map([['Done when', 'holds — shown']]) } : {};
	putRecord(checkout(), { id, header: { schema: 1, goal: `The goal of ${id}`, 'done-when': 'it is done', status: 'open', started: '2026-12-14', ...more }, sections: [], ...closing }, one.env);
	sends(one, bare);
}

/** Puts the last try out of the window in which commands share it. */
const later = ({ home }: Machine) => noteState(home, { tried: new Date(Date.now() - 11_000).toISOString() });

const fetches = (calls: string) => calls.split('\n').filter((call) => call.includes('upload-pack')).length;

/** What a command may take at the most: the limit of its sync, and the rest of it on a slow machine. */
const COMMAND_MS = 4_000 + 3_000;

test('a Task that was started on the other machine is found here by the first command that names it', async () => {
	for (const [args, stdin, more, says] of [
		[['task', 'show'], '', {}, /The goal of feat-x/],
		[['task', 'show', '--handoff'], '', {}, /^Task feat-x: The goal of feat-x \(open\)/],
		[['task', 'reconciled'], '', { status: 'closed', closed: '2026-12-15' }, /^Task feat-x reconciled/],
		[['section', 'close', 'Here'], '**Done:** half\n**Decisions:** none\n**Next:** the rest', {}, /^Section "Here" recorded/],
		[['task', 'close'], '**Done when:** holds — the test ran', {}, /^Task feat-x closed/],
	] as const) {
		const { one, two, bare } = await twoMachines();
		starts(one, bare, 'feat-x', more);
		const repo = checkout();
		assert.equal(readRecord(repo, 'feat-x', two.env), undefined);
		const { code, out, err } = await kalfa(two, repo, ['planner', ...args, '--task', 'feat-x'], stdin);
		assert.equal(code, 0, `${args.join(' ')}: ${err}`);
		assert.match(out, says);
		assert.equal(readRecord(repo, 'feat-x', two.env)?.header.goal, 'The goal of feat-x');
	}
});

test('commands within 10 s of a sync that took in all ask the remote nothing more, and one that finds its Task here never does', async () => {
	const { one, two, bare, calls } = await overSsh();
	const repo = checkout();
	const show = (id: string) => kalfa(two, repo, ['planner', 'task', 'show', '--task', id]);
	assert.equal((await show('feat-x')).err, "kalfa planner task show: no Task Record 'feat-x'", 'all is here, so no other machine sent it');
	assert.equal(fetches(calls()), 1);
	starts(one, bare, 'feat-x');
	assert.equal((await show('feat-x')).code, 1);
	assert.match((await kalfa(two, repo, ['planner', 'section', 'close', 'One', '--task', 'feat-x'], '**Done:** a')).err, /start one with/);
	assert.equal(fetches(calls()), 1);
	later(two);
	assert.equal((await show('feat-x')).code, 0);
	assert.equal(fetches(calls()), 2);
	later(two);
	assert.equal((await show('feat-x')).code, 0);
	assert.equal(fetches(calls()), 2);
});

test('a remote that hangs, refuses the key or is gone is told in the error within the limit, once for the commands of the next 10 s', async () => {
	const { one, two, bare, mode, calls } = await overSsh();
	const repo = checkout();
	starts(one, bare, 'feat-x');
	const before = two.state();
	for (const [how, why] of [
		['hangs', /the remote did not answer within 4 s\. kalfa sync now tries again at once\.$/],
		['refused', /the remote refused the key/],
		['gone', /Network is unreachable/],
	] as const) {
		mode(how);
		later(two);
		const asked = calls();
		const { code, err, ms } = await kalfa(two, repo, ['planner', 'task', 'show', '--task', 'feat-x']);
		assert.equal(code, 1);
		assert.match(err, /^kalfa planner task show: no Task Record 'feat-x' on this machine, and another one can have it, since not all that the others sent is here\. Shared home: [^\n]*because the last try did not come to its end: [^\n]*$/, how);
		assert.match(err, why);
		assert.ok(ms < COMMAND_MS, `${how}: it took ${ms} ms`);
		assert.equal(fetches(calls()), fetches(asked) + 1);

		const again = await kalfa(two, repo, ['planner', 'section', 'close', 'One', '--task', 'feat-x'], '**Done:** a');
		assert.match(again.err, why);
		assert.doesNotMatch(again.err, /start one with/, 'a second Task of that name would have to be joined with the first');
		assert.equal(fetches(calls()), fetches(asked) + 1, `${how}: a try that failed is shared too`);
		assert.ok(again.ms < 2_000, how);
	}
	assert.deepEqual(two.state(), before);
	mode('');
	later(two);
	assert.equal((await kalfa(two, repo, ['planner', 'task', 'show', '--task', 'feat-x'])).code, 0);
});

test('a sync that waits for a person, or for another sync, is told in the error with its way out', async () => {
	const error = async (two: Machine) => {
		const { code, err, ms } = await kalfa(two, checkout(), ['planner', 'task', 'close', '--task', 'feat-x'], '**Done when:** holds — a');
		assert.equal(code, 1);
		assert.match(err, /^kalfa planner task close: no Task Record 'feat-x' on this machine, and another one can have it/);
		assert.ok(ms < COMMAND_MS, `it took ${ms} ms`);
		return err;
	};
	const newer = await twoMachines();
	newer.one.write({ 'format.yaml': `format: ${HOME_FORMAT + 1}\n` });
	starts(newer.one, newer.bare, 'feat-x');
	assert.match(await error(newer.two), /is newer than this kalfa knows \(\d+\): upgrade kalfa/);

	const apart = await twoMachines();
	apart.two.write({ [apart.two.path('same')]: recordText('Another text') });
	apart.one.write({ [apart.one.path('same')]: recordText('One text') });
	starts(apart.one, apart.bare, 'feat-x');
	for (let i = 0; i < 2; i++) assert.match(await error(apart.two), /a merge waits for a person since [^\n]*same\.md[^\n]*kalfa sync now shows both texts and what to do/);

	const busy = await twoMachines();
	starts(busy.one, busy.bare, 'feat-x');
	const other = (await syncLock(busy.two.home))!;
	assert.match(await error(busy.two), /Another sync is still at work/);
	other.release();

	const wrong = await twoMachines();
	const settings = settingsPath(wrong.two.env);
	writeFileSync(settings, readFileSync(settings, 'utf8').replace(wrong.bare, 'https://git.test/o/r'));
	assert.match(await error(wrong.two), /this machine does not sync before its settings are right: .*give the ssh URL/);
});

test('the rule files of the harnesses follow a rule that came in with the Task, since the next session start finds nothing changed', async () => {
	const { one, two, bare } = await twoMachines();
	const built = tempRepo({ 'package.json': '{}\n', 'dist/kalfa-hook': '', 'dist/adapters/claude/status-tap': '' });
	assert.equal(await installCommand(adapters, moduleDirs, () => built).run([], captureIo(two.env.HOME!, two.env)), 0);
	commitPack([{ layer: personalLayer(one.home), write: [{ id: 'a-rule', form: 'always', text: 'A rule of the first machine.' }] }], 'rules');
	starts(one, bare, 'feat-x');
	assert.equal((await kalfa(two, checkout(), ['planner', 'task', 'show', '--task', 'feat-x'])).code, 0);
	assert.match(readFileSync(join(two.env.HOME!, '.claude/rules/kalfa-personal/always.md'), 'utf8'), /A rule of the first machine/);
});

test('a machine whose sync is off does not wait, and neither does a hook of one that syncs', async () => {
	const { one, two, bare, mode, calls } = await overSsh();
	starts(one, bare, 'main');
	mode('hangs');
	const repo = checkout();
	const payload = JSON.stringify({ session_id: 's', transcript_path: join(repo, 'none.jsonl'), cwd: repo, hook_event_name: 'UserPromptSubmit', prompt: 'go on' });
	assert.equal((await kalfa(two, repo, ['setup', 'hook', 'claude', 'prompt.submit'], payload)).code, 0);
	const settings = settingsPath(two.env);
	writeFileSync(settings, readFileSync(settings, 'utf8').replace('modules: [sync]', 'modules: []'));
	assert.equal((await kalfa(two, repo, ['planner', 'task', 'show'])).err, "kalfa planner task show: no Task Record 'main'");
	assert.equal(calls(), '');
});
