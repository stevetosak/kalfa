// The text a session gets from the hooks stays under the harness's cap in every
// role, on a machine where everything is long at once: many Tasks with goals of
// 5,000 characters, many Plans, full Root Hubs, rules with no files, request
// threads. It runs the hooks with the real Modules and the Claude Adapter.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { openThread, writeThread } from '../modules/agents/threads.ts';
import { claudeAdapter } from '../src/adapters/claude/adapter.ts';
import { hookCommand } from '../src/cli/commands/hook.ts';
import { startTask } from '../src/cli/commands/task.ts';
import { registryPath, ROLES, type Role } from '../src/core/agents.ts';
import { contextSizes } from '../src/core/context-size.ts';
import { writeLine } from '../src/core/line-of-work.ts';
import { personalLayer, projectLayerOfKey, writeRecords } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { loadProject } from '../src/core/project.ts';
import { commitPack, type PackRule } from '../src/core/rules/pack.ts';
import type { WorkPart } from '../src/core/task-record.ts';
import { readRecord } from '../src/core/task-store.ts';
import { modules } from '../src/modules/index.ts';
import { captureIo, gitRepo, tempDir } from './helpers.ts';
import { putRecord, setWritten } from './task-fixtures.ts';

const CAP = claudeAdapter.contextCap!;
const KEY = 'github.com/o/app';
const TASKS = Array.from({ length: 25 }, (_, n) => `other-${n}`);
const OWN = 'feat-own';
const HELD = 'held-together';
const REQUEST_SESSION = { host: 'booster' as const, id: 'request' };

/** A text of 5,000 characters that names `what` first and says END. last. */
const long = (what: string) => `${`${what} ${'of a long text '.repeat(400)}`.slice(0, 4995)} END.`;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

function seedTask(repo: string, id: string, env: NodeJS.ProcessEnv, parts?: WorkPart[]): void {
	startTask(loadProject(repo)!, id, { goal: long(`goal ${id}`), doneWhen: long(`finish ${id}`), parts }, env);
	const section = (n: number) => ({ title: `Section ${n} of ${id}`, parts: new Map([['Done', 'd'], ['Found', long('found')], ['Decisions', long('decided')], ['Remember', `- ${long('remember')}`], ['Next', long(`next ${id}`)]]) });
	putRecord(repo, { ...readRecord(repo, id, env)!, sections: range(5).map(section) }, env);
}

function seedMemory(env: NodeJS.ProcessEnv): void {
	const home = memoryHome(env);
	for (const layer of [personalLayer(home), projectLayerOfKey(home, KEY)]) {
		const header = { schema: 1 as const, type: 'hub' as const, status: 'active' as const, summary: `The map of ${layer.label}.`, created: '2026-11-01', confirmed: '2026-11-01' };
		writeRecords([{ layer, record: { id: 'root', header, body: range(80).map((n) => `- Subject ${n}: [[hub-of-subject-${n}]]`).join('\n') } }], 'root hub');
	}
	const rules = range(15).map((n): PackRule => ({ id: `rule-${n}`, form: 'always', text: `Rule ${n} holds here ${'and here '.repeat(30)}.\nWhy: ${'a reason '.repeat(40)}.` }));
	commitPack([{ layer: projectLayerOfKey(home, KEY), write: rules }], 'rules');
	writeFileSync(registryPath(home), `schema: 1\nagents:\n  app:\n    store: ${KEY}\n  infra:\n    store: github.com/o/infra\n`);
	for (const n of range(12)) {
		const thread = openThread({ home, id: `ask-${n}`, summary: long(`summary ${n}`), from: { agent: 'infra' }, to: 'app', text: 't', at: new Date().toISOString() });
		writeThread({ ...thread, sessions: { receiver: REQUEST_SESSION } }, 'a request');
	}
}

/** The machine of the worst case, with booster as its session host. */
function fullMachine() {
	const home = tempDir();
	const bin = tempDir();
	writeFileSync(join(bin, 'booster'), '#!/bin/sh\necho "[]"\n');
	chmodSync(join(bin, 'booster'), 0o755);
	const env = { HOME: home, PATH: `${bin}:${process.env.PATH}` };
	mkdirSync(join(home, '.config/kalfa'), { recursive: true });
	writeFileSync(join(home, '.config/kalfa/config.yaml'), 'schema: 1\nmodules: [meter, memory, plans, agents]\nsettings:\n  meter:\n    auto: true\n');
	const plan = (n: number) => `---\ntype: plan\ntitle: Plan ${n} ${'with a long title '.repeat(8)}\nstatus: active\n---\n\n## Part\n\n**Done when:** done.\n\n- [ ] ${'a long step '.repeat(30)}\n`;
	const repo = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\nplans:\n  - docs/*.md\n', '.gitignore': '.kalfa/\n', ...Object.fromEntries(range(40).map((n) => [`docs/plan-${n}.md`, plan(n)])) });
	execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:o/app.git']);
	execFileSync('git', ['-C', repo, 'checkout', '-q', '-b', 'feat/own']);
	for (const id of [...TASKS, OWN]) seedTask(repo, id, env);
	seedTask(repo, HELD, env, TASKS.map((task) => ({ task })));
	seedMemory(env);
	return { env, repo };
}

type Machine = ReturnType<typeof fullMachine>;
type Who = Role | 'none';

/** A session of the role `role` in the worst-case repository; the orchestrator's line of work is on its own Task. */
function sessionOf({ env, repo }: Machine, role: Who) {
	const own: NodeJS.ProcessEnv = role === 'none' ? env : { ...env, KALFA_AGENT: 'app', KALFA_AGENT_ROLE: role, BOOSTER_SESSION_ID: role, BOOSTER_SOCKET: '/run/booster.sock' };
	if (role !== 'none') writeLine(own, { host: 'booster', id: role }, { task: role === 'orchestrator' ? HELD : OWN, repo });
	const hook = async (name: string, payload: object) => {
		const io = captureIo(repo, own, JSON.stringify({ session_id: `s-${role}`, cwd: repo, ...payload }));
		assert.equal(await hookCommand(new Map([['claude', claudeAdapter]]), modules).run(['claude', name], io), 0, io.stderr.join('\n'));
		const out = JSON.parse(io.stdout.join('')) as { systemMessage?: string; hookSpecificOutput: { additionalContext: string } };
		return { context: out.hookSpecificOutput.additionalContext, notice: out.systemMessage ?? '' };
	};
	return {
		start: (source: string) => hook('session.start', { hook_event_name: 'SessionStart', source }),
		say: (prompt: string) => hook('prompt.submit', { hook_event_name: 'UserPromptSubmit', prompt }),
	};
}

const ROLE_LINE: Record<Who, RegExp> = {
	main: /This is Agent app's main session.*\nThis session is the Operator's first interface/,
	worker: /^This session: Agent app .*, worker session\.$/m,
	request: /This is a request session of Agent app:.* The request skill says how\.$/m,
	orchestrator: /This is an orchestrator session of Agent app:.* The orchestrator skill says how\.$/m,
	none: /^This session: Agent app /,
};

test('the session start of every role stays under the cap in the worst case, keeps its way of working, and names what it left out', async () => {
	const machine = fullMachine();
	for (const role of [...ROLES, 'none'] as const) {
		const session = sessionOf(machine, role);
		for (const source of ['startup', 'resume', 'clear', 'compact']) {
			const { context, notice } = await session.start(source);
			const where = `${role} ${source}`;
			assert.ok(context.length <= CAP, `${where}: ${context.length} characters`);
			assert.match(context, ROLE_LINE[role], where);
			assert.match(context, /^Auto mode \(kalfa meter\)|^This session/m, where);
			const last = context.split('\n\n').at(-1)!;
			assert.match(last, /^Cut here to stay under the harness's cap of 10000 characters: the open Plans \(kalfa planner plan list\); .*2 Root Hubs \(kalfa memory show root --layer personal, kalfa memory show root --layer project\)/, where);
			assert.ok(notice.includes(last), `${where}: the Operator reads what was cut`);
			assert.match(context, /\n- Rule 0 holds here/, where);
		}
		assert.ok(contextSizes(machine.env, machine.repo).claude!.chars <= CAP);
	}
});

test("a session's own Task stays in the start in short, and a Handoff too long for the cap keeps the start of each text and says where to read it whole", async () => {
	const machine = fullMachine();
	const worker = sessionOf(machine, 'worker');
	const startup = await worker.start('startup');
	assert.match(startup.context, /kalfa planner task show --handoff --task <id> has it whole\):\n- feat-own: goal feat-own .{500,}… \(5 Section\(s\)\)\n {2}Done when: finish feat-own .{500,}…\n {2}Next: next feat-own .{500,}…\n/);

	// What a Reset types: /clear, then the continue word.
	await worker.start('clear');
	for (const { context } of [await worker.say('continue'), await worker.start('compact')]) {
		assert.ok(context.length <= CAP, `${context.length} characters`);
		assert.match(context, /This Handoff is too long for this place, so a text that ends in … is cut\. Read it whole before you go on: kalfa planner task show --handoff --task feat-own\nTask feat-own: goal feat-own /);
		assert.match(context, /\nDone when: finish feat-own [^]*\nNext: next feat-own /);
		assert.match(context, /the Handoff of Task feat-own \(kalfa planner task show --handoff --task feat-own\)/);
	}

	const orchestrator = sessionOf(machine, 'orchestrator');
	await orchestrator.start('clear');
	const { context } = await orchestrator.say('continue');
	assert.ok(context.length <= CAP, `${context.length} characters`);
	assert.match(context, /\nTask held-together: goal held-together /);
	for (const id of TASKS) assert.ok(context.includes(`- Task ${id} (open)\n`), `the state of the part ${id}`);
});

test('the Recap after days away stays under the cap too', async () => {
	const machine = fullMachine();
	const old = new Date(Date.now() - 10 * 24 * 60 * 60_000);
	for (const id of [...TASKS, OWN, HELD]) setWritten(machine.repo, id, machine.env, old);
	const { context } = await sessionOf(machine, 'none').start('startup');
	assert.ok(context.length <= CAP, `${context.length} characters`);
	assert.match(context, /^The Operator comes back to this repository after 10 days/);
	assert.match(context, /the Recap \(kalfa planner recap\)/);
});
