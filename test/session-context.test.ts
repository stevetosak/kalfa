import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeAdapter } from '../src/adapters/claude/adapter.ts';
import { doctorCommand } from '../src/cli/commands/doctor.ts';
import { hookCommand } from '../src/cli/commands/hook.ts';
import { installCommand, uninstallCommand } from '../src/cli/commands/install.ts';
import { sectionCommand, taskCommand } from '../src/cli/commands/task.ts';
import { contextSizeLine, contextSizes, recordContextSize } from '../src/core/context-size.ts';
import { personalLayer, projectKey, projectLayerOfKey } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { formatPath, HOME_FORMAT, NOTES_FORMAT } from '../src/core/memory/home-format.ts';
import { DEFAULT_SETTINGS } from '../src/core/settings.ts';
import { coreModule } from '../src/modules/core.ts';
import { plannerModule } from '../modules/planner/handlers.ts';
import { modules } from '../src/modules/index.ts';
import { fakeAdapter, registry } from './fakes.ts';
import { captureIo, factLines, gitRepo, legacyRecord, seedRecord, tempDir, tempRepo } from './helpers.ts';
import { setWritten } from './task-fixtures.ts';

const pkg = tempRepo({ 'package.json': '{}\n', 'dist/kalfa-hook': '', 'dist/adapters/claude/status-tap': '' });
const adapters = new Map([['claude', claudeAdapter]]);
const install = installCommand(adapters, () => [], () => pkg);
const uninstall = uninstallCommand(adapters, () => []);

function machine() {
	const home = tempRepo({ '.config/kalfa/config.yaml': 'schema: 1\nmodules: []\n' });
	const repo = gitRepo();
	execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:Someone/Project.git']);
	return { home, repo, env: { HOME: home } };
}

/** The instruction file an earlier kalfa wrote with the Personal layer's index; retired with ADR 0003. */
const file = (home: string) => join(home, '.claude/rules/kalfa-memory.md');
const statePath = (home: string) => join(home, '.config/kalfa/install.yaml');
/** The machine as an earlier `kalfa setup install` left it: the instruction file, recorded in install.yaml, next to one of the Operator's rule files. */
function earlierInstall(home: string) {
	mkdirSync(join(home, '.claude/rules'), { recursive: true });
	writeFileSync(file(home), '# Standing memory (kalfa)\n');
	writeFileSync(join(home, '.claude/rules/own.md'), 'The Operator\'s own rule.\n');
	const claude = { approvals: { allow: [], ask: [], deny: [] }, instructions: '.claude/rules/kalfa-memory.md' };
	writeFileSync(statePath(home), `${JSON.stringify({ schema: 1, harnesses: { claude }, steps: [] })}\n`);
}
/** A rule record of the old Standing memory: no write command makes one now. */
const personalRule = (env: NodeJS.ProcessEnv, summary: string) => legacyRecord(personalLayer(memoryHome(env)), 'stage-files-by-name', { type: 'rule', summary });
const projectRule = (env: NodeJS.ProcessEnv, repo: string) => legacyRecord(projectLayerOfKey(memoryHome(env), projectKey(repo)), 'a-project-rule', { type: 'rule', summary: 'A project rule.' });

const start = (repo: string, env: NodeJS.ProcessEnv, capabilities: string[], contextCap?: number) =>
	coreModule.handlers['session.start']!(
		{ name: 'session.start', source: 'startup', harness: 'claude', cwd: repo },
		{ project: { root: repo, file: undefined }, settings: DEFAULT_SETTINGS, env, capabilities: new Set(capabilities), contextCap } as never,
	);

test('install writes no instruction file; install removes the retired one that install.yaml records and keeps the Operator\'s files', async () => {
	const fresh = machine();
	seedRecord(personalLayer(memoryHome(fresh.env)), 'never-push-to-main', { type: 'fact', summary: 'Never push to main.' });
	await install.run([], captureIo(fresh.home, fresh.env));
	assert.ok(!existsSync(file(fresh.home)), 'install wrote an instruction file');
	assert.doesNotMatch(readFileSync(statePath(fresh.home), 'utf8'), /instructions/);

	const { home, env } = machine();
	earlierInstall(home);
	const io = captureIo(home, env);
	await install.run([], io);
	assert.match(io.stdout.join('\n'), /instructions: remove .*kalfa-memory\.md \(retired: the Personal layer loads in the session report\)/);
	assert.ok(!existsSync(file(home)), 'install left the retired file');
	assert.ok(existsSync(join(home, '.claude/rules/own.md')), "install removed the Operator's rule file");
	assert.doesNotMatch(readFileSync(statePath(home), 'utf8'), /instructions/, 'install.yaml still records the file');

	writeFileSync(file(home), 'The Operator wrote this one.\n');
	await install.run([], captureIo(home, env));
	assert.ok(existsSync(file(home)), 'install removed a file install.yaml does not record');
});

test('uninstall removes the retired instruction file that install.yaml records', async () => {
	const { home, env } = machine();
	earlierInstall(home);
	const out = captureIo(home, env);
	await uninstall.run([], out);
	assert.match(out.stdout.join('\n'), /instructions: remove .*kalfa-memory\.md/);
	assert.ok(!existsSync(file(home)));
	assert.ok(existsSync(join(home, '.claude/rules/own.md')));
});

test('the session report holds the Personal layer, also where the harness loads files of rules', async () => {
	const { home, repo, env } = machine();
	personalRule(env, 'Stage files by name.');
	seedRecord(personalLayer(memoryHome(env)), 'never-push-to-main', { type: 'fact', summary: 'Never push to main.' });
	projectRule(env, repo);
	await install.run([], captureIo(home, env));

	const withFiles = await start(repo, env, ['instruction-file']);
	assert.match(withFiles!.context!, /Personal layer\nRules:\n- Stage files by name\.[\s\S]*\[fact\] Never push to main\./);
	assert.match(withFiles!.context!, /Project layer \(github\.com\/someone\/project\)\nRules:\n- A project rule\./);
	assert.match(withFiles!.notice!, /memory: 2 rules, 1 index line$/m);
	assert.ok(!existsSync(file(home)), 'the session start wrote an instruction file');

	const without = await start(repo, env, []);
	assert.equal(without!.context, withFiles!.context, 'the Capability does not change the memory part');
});

test('the session start and kalfa setup doctor name a conflict that stops each write to the Memory home, and a format newer than this kalfa', async () => {
	const { repo, env } = machine();
	const home = memoryHome(env);
	const doctor = async () => {
		const io = captureIo(repo, env);
		await doctorCommand(adapters, () => [], () => pkg, new Map(), () => undefined).run([], io);
		return factLines(io.stdout.join('\n'));
	};
	assert.match(await doctor(), /^Memory home: .*memory \(none yet; the first write makes it\)$/m);
	seedRecord(personalLayer(home), 'a-fact', { type: 'fact', summary: 'A fact.' });
	assert.match(await doctor(), new RegExp(`^Memory home: .*memory \\(format: ${NOTES_FORMAT}\\)$`, 'm'));
	assert.doesNotMatch((await start(repo, env, []))!.notice!, /Memory home/);

	writeFileSync(formatPath(home), `format: ${HOME_FORMAT + 1}\n`);
	writeFileSync(join(home, 'personal', 'half.txt'), '<<<<<<< ours\n');
	const report = (await start(repo, env, []))!;
	const doctored = await doctor();
	for (const problem of [/nothing can be written: .* has conflict markers in personal\/half\.txt;/, new RegExp(`its format ${HOME_FORMAT + 1} is newer than this kalfa knows \\(${HOME_FORMAT}\\): upgrade kalfa`)]) {
		assert.match(report.notice!, new RegExp(`^kalfa: Memory home: ${problem.source}`, 'm'));
		assert.match(doctored, new RegExp(`^ {2}problem: ${problem.source}`, 'm'));
	}
	assert.match(report.context!, /\[fact\] A fact\./, 'the records still load');
});

test('under a cap the rules always load and the index lines fill the room left', async () => {
	const { repo, env } = machine();
	projectRule(env, repo);
	const layer = projectLayerOfKey(memoryHome(env), projectKey(repo));
	for (const n of [1, 2, 3, 4, 5, 6]) seedRecord(layer, `fact-number-${n}`, { type: 'fact', summary: `Fact number ${n} ${'x'.repeat(200)}.` });

	const open = await start(repo, env, []);
	assert.doesNotMatch(open!.context!, /Stored/, 'without a cap every line fits the layer budget');

	const capped = await start(repo, env, [], 2400);
	assert.match(capped!.context!, /A project rule\./);
	assert.match(capped!.context!, /Stored: \d more active records/);
	assert.ok(capped!.context!.length <= 2400 - 1500, `${capped!.context!.length} characters`);
});

test('a personal Root Hub leaves the Personal index lines out of the report', async () => {
	const { repo, env } = machine();
	seedRecord(personalLayer(memoryHome(env)), 'never-push-to-main', { type: 'fact', summary: 'Never push to main.' });
	assert.match((await start(repo, env, ['instruction-file']))!.context!, /Never push to main\./);
	seedRecord(personalLayer(memoryHome(env)), 'root', { type: 'hub', summary: 'The map of the Personal layer.' });
	assert.equal((await start(repo, env, ['instruction-file']))?.context, undefined, 'the Core loads no Personal index line; the memory Module loads the Root Hub');
});

test('under a cap the report keeps room for each Root Hub, also the Personal one, and the other layer still loads its index lines', async () => {
	const { home, repo, env } = machine();
	const layer = projectLayerOfKey(memoryHome(env), projectKey(repo));
	for (const n of [1, 2, 3, 4, 5, 6]) seedRecord(layer, `fact-number-${n}`, { type: 'fact', summary: `Fact number ${n} ${'x'.repeat(200)}.` });
	await install.run([], captureIo(home, env));
	const cap = 2500 + 2500;

	const before = await start(repo, env, ['instruction-file'], cap);
	assert.match(before!.context!, /Fact number 6/);
	assert.doesNotMatch(before!.context!, /Stored/, 'without a Root Hub the six lines fit');

	seedRecord(personalLayer(memoryHome(env)), 'root', { type: 'hub', summary: 'The map of the Personal layer.' });
	const after = await start(repo, env, ['instruction-file'], cap);
	assert.match(after!.context!, /Project layer \(github\.com\/someone\/project\)\nIndex/, 'a layer without a Root Hub still loads its index lines');
	assert.match(after!.context!, /Stored: [45] more active records/, 'the Personal Root Hub takes 1,500 characters of the room');
	assert.ok(after!.context!.length <= cap - 2500 - 1500, `${after!.context!.length} characters`);

	seedRecord(layer, 'root', { type: 'hub', summary: 'The map of the project.' });
	const both = await start(repo, env, ['instruction-file'], cap);
	assert.equal(both?.context, undefined, 'with two Root Hubs the Core loads no index lines');
});

test('the hook records the session start size; doctor reads it against the cap', () => {
	const { repo, env } = machine();
	assert.deepEqual(contextSizes(env, repo), {});
	recordContextSize(env, repo, 'claude', { chars: 9500, cap: 10_000, at: '2026-11-12T20:00:00.000Z' });
	const size = contextSizes(env, repo).claude!;
	assert.equal(contextSizeLine('claude', size, 'Europe/Skopje'), 'claude: 9500 of 10000 characters at the last session start (2026-11-12 21:00 CET); warning: near the cap');
	assert.match(contextSizeLine('claude', size, 'UTC'), /\(2026-11-12 20:00 UTC\)/);
	assert.match(contextSizeLine('claude', { ...size, chars: 18064 }), /problem: over the cap/);
	assert.match(contextSizeLine('claude', { ...size, chars: 6000 }), /within the cap$/);
});

test('the hook warns from 90% of the cap, says what the context lost above it, and records the size', async () => {
	const sized = (chars: number) => ({ name: 'core', handlers: { 'session.start': () => ({ context: 'x'.repeat(chars) }) } });
	const notice = async (chars: number, recorded = chars) => {
		const home = tempDir();
		const hook = hookCommand(new Map([['fake', { ...fakeAdapter, contextCap: 1000 }]]), registry(sized(chars)));
		const io = captureIo(home, { HOME: home }, JSON.stringify({ cwd: home }));
		await hook.run(['fake', 'session.start'], io);
		assert.equal(contextSizes({ HOME: home }, undefined).fake!.chars, recorded);
		return (JSON.parse(io.stdout.join('')) as { notice: string[] }).notice.join('\n');
	};
	assert.equal(await notice(800), '');
	assert.match(await notice(950), /950 characters, near the fake cap of 1000; close finished Tasks/);
	assert.match(await notice(1200, 1000), /the context for session\.start was too long for fake\. Cut here to stay under the harness's cap of 1000 characters: the end of what the Module core says\. .* close finished Tasks/);
});

test('a session start with goals, finish lines and Next steps of 5,000 characters stays under the cap, and the Handoff has them whole', async () => {
	const { repo, env } = machine();
	writeFileSync(join(repo, '.gitignore'), '.kalfa/\n');
	execFileSync('git', ['-C', repo, 'checkout', '-q', '-b', 'feat/own']);
	const harnesses = new Map([['claude', claudeAdapter]]);
	writeFileSync(join(env.HOME, '.config/kalfa/config.yaml'), 'schema: 1\nmodules: [memory]\n');
	const long = (what: string) => `${what} ${'of a long text '.repeat(400)}`.slice(0, 4995) + ' END.';
	const task = taskCommand(harnesses, modules);
	const section = sectionCommand(harnesses, modules);
	for (const id of ['feat-own', 'other-1', 'other-2', 'other-3', 'other-4']) {
		await task.run(['start', '--task', id, '--done-when', long(`finish ${id}`), long(`goal ${id}`)], captureIo(repo, env));
		await section.run(['close', 'first', '--task', id], captureIo(repo, env, `**Done:** d\n**Decisions:** c\n**Next:** ${long(`next ${id}`)}\n`));
	}
	const startOf = async (source: string) => {
		const io = captureIo(repo, env, JSON.stringify({ session_id: 's1', cwd: repo, hook_event_name: 'SessionStart', source }));
		assert.equal(await hookCommand(harnesses, modules).run(['claude', 'session.start'], io), 0);
		const out = JSON.parse(io.stdout.join('')) as { systemMessage: string; hookSpecificOutput: { additionalContext: string } };
		return { context: out.hookSpecificOutput.additionalContext, notice: out.systemMessage };
	};
	const cap = claudeAdapter.contextCap!;
	const startup = await startOf('startup');
	assert.ok(startup.context.length < cap, `${startup.context.length} characters`);
	assert.match(startup.context, /^Open Tasks in this repository \(a text that ends in … is cut; kalfa planner task show --handoff --task <id> has it whole\):\n- feat-own: goal feat-own .{500,}… \(1 Section\(s\)\)\n {2}Done when: finish feat-own .{500,}…\n {2}Next: next feat-own .{500,}…\n- other-\d: goal other-\d .{150,250}…\n {2}Next: next other-\d .{150,250}…\n/m);
	assert.match(startup.context, /^- … and 1 more open \(kalfa planner task list\)$/m);
	assert.doesNotMatch(startup.context, /END\./);
	const clear = await startOf('clear');
	assert.ok(clear.context.length < cap && clear.notice.length < cap, `${clear.context.length} and ${clear.notice.length} characters`);
	assert.match(clear.notice, /Task feat-own: goal feat-own .{500,}…\n {2}Done when: finish feat-own .*…\n/);

	const old = new Date(Date.now() - 10 * 24 * 60 * 60_000);
	for (const id of ['feat-own', 'other-1', 'other-2', 'other-3', 'other-4']) setWritten(repo, id, env, old);
	utimesSync(join(repo, '.kalfa', 'last-session'), old, old);
	const recap = await startOf('startup');
	assert.ok(recap.context.length < cap && recap.notice.length < cap, `${recap.context.length} and ${recap.notice.length} characters`);
	assert.match(recap.context, /^The Operator comes back to this repository after 10 days[^]*Goal: goal feat-own .{500,}…\n {2}Done when: finish feat-own .*…\n/);

	const handoff = captureIo(repo, env);
	await task.run(['show', '--handoff', '--task', 'feat-own'], handoff);
	for (const text of [long('goal feat-own'), long('finish feat-own'), long('next feat-own')]) assert.ok(handoff.stdout.join('\n').includes(text), `the Handoff lacks ${text.slice(0, 20)}`);
});

test('the session report shows the branch Task in full and only the three most recent others, in one line each', async () => {
	const root = gitRepo({ 'kalfa.yaml': 'schema: 1\n', '.gitignore': '.kalfa/\n' });
	execFileSync('git', ['-C', root, 'checkout', '-q', '-b', 'feat/own']);
	const env = { HOME: tempDir() };
	const task = taskCommand(new Map([['fake', fakeAdapter]]), registry(coreModule, plannerModule));
	await task.run(['start', '--done-when', 'it works', 'Own work'], captureIo(root, env));
	for (const n of [1, 2, 3, 4, 5]) {
		await task.run(['start', '--task', `other-${n}`, '--done-when', `x${n}`, `Other work ${n}`], captureIo(root, env));
		const then = new Date(Date.now() - (10 - n) * 60_000);
		setWritten(root, `other-${n}`, env, then);
	}
	const report = await coreModule.handlers['session.start']!(
		{ name: 'session.start', source: 'startup', harness: 'fake', cwd: root },
		{ project: { root, file: { schema: 1, modules: [], plans: [], settings: {} } }, settings: DEFAULT_SETTINGS, env, capabilities: new Set() } as never,
	);
	const context = report!.context!;
	assert.match(context, /- feat-own: Own work \(0 Section\(s\)\)\n {2}Done when: it works\n- other-5: Other work 5\n- other-4: Other work 4\n- other-3: Other work 3\n- … and 2 more open \(kalfa planner task list\)/);
	assert.doesNotMatch(context, /Done when: x/);
	assert.match(report!.notice!, /5 other open Tasks/);
});
