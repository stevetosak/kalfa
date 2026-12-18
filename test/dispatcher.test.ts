import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { dispatch } from '../src/core/dispatcher.ts';
import type { CoreEvent } from '../src/core/events.ts';
import type { HandlerContext } from '../src/core/modules.ts';
import { wakePath } from '../src/core/wake.ts';
import { handlerContext, registry } from './fakes.ts';
import { gitRepo } from './helpers.ts';

const command: CoreEvent = { harness: 'fake', cwd: '/repo', name: 'command.before', command: 'git push' };
const toolAfter: CoreEvent = { harness: 'fake', cwd: '/repo', name: 'tool.after', tool: 'Bash' };

const core = { name: 'core', handlers: { 'command.before': () => ({ context: 'from core' }) } };
const docs = { name: 'docs', handlers: { 'command.before': () => ({ context: 'from docs', notice: 'docs notice' }) } };
const guard = { name: 'guardrails', handlers: { 'command.before': () => ({ block: 'no push', context: 'why' }), 'tool.after': () => ({ block: 'ignored' }) } };

test('the Core runs first, then the enabled Modules in the order kalfa.yaml lists them', async () => {
	const result = await dispatch(command, registry(core, docs, guard), handlerContext(['guardrails', 'docs']));
	assert.deepEqual(result, { context: ['from core', 'why', 'from docs'], block: ['no push'], quiet: false, stop: [], notice: ['docs notice'], given: [] });
});

test('a repository without kalfa.yaml runs the Core alone', async () => {
	const result = await dispatch(command, registry(core, docs), handlerContext(undefined));
	assert.deepEqual(result.context, ['from core']);
});

test('the machine\'s Modules run in every repository, before the project\'s, and each Module once', async () => {
	const machine = (modules: string[] | undefined) => ({ ...handlerContext(modules), settings: { schema: 1 as const, modules: ['docs'] } });
	assert.deepEqual((await dispatch(command, registry(core, docs, guard), machine(undefined))).context, ['from core', 'from docs']);
	assert.deepEqual((await dispatch(command, registry(core, docs, guard), machine(['guardrails', 'docs']))).context, ['from core', 'from docs', 'why']);
});

test('a block on an event that cannot block is dropped', async () => {
	const result = await dispatch(toolAfter, registry(core, guard), handlerContext(['guardrails']));
	assert.deepEqual(result.block, []);
});

test('a block is quiet only when every block asks for it; a stop counts after a tool and on a prompt', async () => {
	const prompt: CoreEvent = { harness: 'fake', cwd: '/repo', name: 'prompt.submit', prompt: '/meter' };
	const quiet = { name: 'quiet', handlers: { 'prompt.submit': () => ({ block: 'answered', quiet: true }), 'tool.after': () => ({ stop: 'paused' }) } };
	const loud = { name: 'loud', handlers: { 'prompt.submit': () => ({ block: 'held' }) } };
	assert.equal((await dispatch(prompt, registry(quiet), handlerContext(['quiet']))).quiet, true);
	assert.equal((await dispatch(prompt, registry(quiet, loud), handlerContext(['quiet', 'loud']))).quiet, false);
	assert.deepEqual((await dispatch(toolAfter, registry(quiet), handlerContext(['quiet']))).stop, ['paused']);
	const stopping = { name: 'q', handlers: { 'command.before': () => ({ stop: 'x' }), 'prompt.submit': () => ({ stop: 'late' }) } };
	assert.deepEqual((await dispatch(command, registry(stopping), handlerContext(['q']))).stop, []);
	assert.deepEqual((await dispatch(prompt, registry(stopping), handlerContext(['q']))).stop, ['late']);
});

test('an unknown Module gives a notice and the others still run', async () => {
	const result = await dispatch(command, registry(core, docs), handlerContext(['nope', 'docs']));
	assert.match(result.notice[0] ?? '', /unknown Module\(s\): nope/);
	assert.deepEqual(result.context, ['from core', 'from docs']);
});

const broken = { name: 'broken', handlers: { 'command.before': () => { throw new Error('boom'); } } };

test('a failing handler gives a notice and lets the action pass', async () => {
	const result = await dispatch(command, registry(core, broken, docs), handlerContext(['broken', 'docs']));
	assert.deepEqual(result.block, []);
	assert.match(result.notice[0] ?? '', /Module broken failed on command.before: boom/);
	assert.deepEqual(result.context, ['from core', 'from docs']);
});

test('a failing fail-closed handler stops the action', async () => {
	const strict = { ...broken, failClosed: ['command.before' as const] };
	const result = await dispatch(command, registry(core, strict), handlerContext(['broken']));
	assert.match(result.block[0] ?? '', /boom \(the action is stopped/);
});

test("background context comes last, into the room the others leave of the harness's cap, and not with a blocked or stopped event", async () => {
	const prompt: CoreEvent = { harness: 'fake', cwd: '/repo', name: 'prompt.submit', prompt: 'hi' };
	const rooms: number[] = [];
	const given: string[] = [];
	const late = (name: string, text: string) => ({
		name,
		handlers: { 'prompt.submit': () => ({ background: (room: number) => (rooms.push(room), { context: text, notice: `${name} said`, given: () => given.push(name) }) }) },
	});
	const full = { name: 'docs', handlers: { 'prompt.submit': () => ({ context: 'docs' }) } };
	const context = { ...handlerContext(['first', 'docs', 'memory']), contextCap: 100 };
	const result = await dispatch(prompt, registry(late('first', 'first'), full, late('memory', 'second')), context);
	assert.deepEqual(result.context, ['docs', 'first', 'second']);
	assert.deepEqual(rooms, [100 - 'docs\n\n'.length, 100 - 'docs\n\nfirst\n\n'.length]);
	assert.deepEqual([result.notice, given], [['first said', 'memory said'], []], 'the caller runs `given`, once the harness has the output');
	for (const run of result.given) run();
	assert.deepEqual(given, ['first', 'memory']);

	for (const ends of [{ block: 'held' }, { stop: 'late' }]) {
		const ended = await dispatch(prompt, registry(late('first', 'first'), { name: 'docs', handlers: { 'prompt.submit': () => ends } }), context);
		assert.deepEqual([ended.context, ended.given, rooms.length], [[], [], 2], 'not asked for');
	}

	const failing = { name: 'first', handlers: { 'prompt.submit': () => ({ background: () => { throw new Error('boom'); } }) } };
	const failed = await dispatch(prompt, registry(failing, full), { ...context, contextCap: undefined });
	assert.deepEqual([failed.context, failed.given], [['docs'], []]);
	assert.match(failed.notice.join('\n'), /Module first failed on prompt.submit: boom/);
});

/** Two Modules that each ask a wake at session start and say what they got back on the first prompt. */
function wakingModules() {
	const got: Record<string, unknown> = {};
	const waking = (name: string) => ({
		name,
		handlers: {
			'session.start': () => ({ wake: { event: 'prompt.submit' as const, data: { from: name } } }),
			'prompt.submit': (_event: CoreEvent, context: HandlerContext) => {
				got[name] = context.wake;
				return undefined;
			},
		},
		wakeOnly: { 'prompt.submit': true as const },
	});
	return { modules: registry(waking('core'), waking('docs')), got };
}

const sessionStart = (cwd: string, sessionId: string, extra: Partial<CoreEvent> = {}): CoreEvent => ({ harness: 'fake', cwd, name: 'session.start', source: 'startup', sessionId, ...extra }) as CoreEvent;
const promptOf = (cwd: string, sessionId: string, extra: Partial<CoreEvent> = {}): CoreEvent => ({ harness: 'fake', cwd, name: 'prompt.submit', prompt: 'hi', sessionId, ...extra }) as CoreEvent;

test('each Module gets back the data of its own wake, once, in its own session', async () => {
	const root = gitRepo({ '.gitignore': '.kalfa/\n' });
	const context = handlerContext(['docs'], root);
	const { modules, got } = wakingModules();
	await dispatch(sessionStart(root, 's1'), modules, context);
	await dispatch(sessionStart(root, 's2'), modules, context);
	assert.ok(existsSync(wakePath(root, 'prompt.submit', 's1')) && existsSync(wakePath(root, 'prompt.submit', 's2')), 'one marker per session');

	await dispatch(promptOf(root, 's1'), modules, context);
	assert.deepEqual(got, { core: { from: 'core' }, docs: { from: 'docs' } });
	assert.ok(!existsSync(wakePath(root, 'prompt.submit', 's1')), 'taken once');
	assert.ok(existsSync(wakePath(root, 'prompt.submit', 's2')), "the other session's stays");

	await dispatch(promptOf(root, 's1'), modules, context);
	assert.deepEqual(got, { core: undefined, docs: undefined }, 'the next prompt has no wake');
	await dispatch(promptOf(root, 's2'), modules, context);
	assert.deepEqual(got, { core: { from: 'core' }, docs: { from: 'docs' } });
});

test('a subagent neither sets nor takes a wake, and a checkout that does not ignore .kalfa/ gets none', async () => {
	const root = gitRepo({ '.gitignore': '.kalfa/\n' });
	const { modules, got } = wakingModules();
	await dispatch(sessionStart(root, 's1', { subagent: true }), modules, handlerContext(['docs'], root));
	assert.ok(!existsSync(wakePath(root, 'prompt.submit', 's1')));
	await dispatch(sessionStart(root, 's1'), modules, handlerContext(['docs'], root));
	await dispatch(promptOf(root, 's1', { subagent: true }), modules, handlerContext(['docs'], root));
	assert.deepEqual(got, { core: undefined, docs: undefined });
	assert.ok(existsSync(wakePath(root, 'prompt.submit', 's1')), "the subagent's prompt leaves the session's wake");

	const open = gitRepo();
	const result = await dispatch(sessionStart(open, 's1'), modules, handlerContext(['docs'], open));
	assert.deepEqual(result.notice, []);
	assert.ok(!existsSync(join(open, '.kalfa')), 'nothing written');
});

const planner = { name: 'planner', kind: 'core' as const, handlers: { 'command.before': () => ({ context: 'from planner' }), 'session.start': () => undefined } };

test('a core Module runs right after the Core where no list names it; the gone name plans in a list adds nothing to it', async () => {
	const ran = async (modules: string[] | undefined) => (await dispatch(command, registry(core, docs, planner), handlerContext(modules))).context;
	assert.deepEqual(await ran(undefined), ['from core', 'from planner']);
	assert.deepEqual(await ran(['docs', 'plans']), ['from core', 'from planner', 'from docs']);
});

test('a list that names a gone or a core Module gets one notice at a session start, and none with the other events', async () => {
	const start: CoreEvent = { harness: 'fake', cwd: '/repo', name: 'session.start', source: 'startup' };
	const context = { ...handlerContext(['planner', 'docs']), settings: { schema: 1 as const, modules: ['plans'] } };
	const { notice } = await dispatch(start, registry(core, docs, planner), context);
	assert.deepEqual(notice, [
		'kalfa: modules: of the machine settings names plans, which is now planner; the core Module planner is always on, so the name can go. modules: of kalfa.yaml names planner; the core Module planner is always on, so the name can go',
	]);
	assert.deepEqual((await dispatch({ ...start, subagent: true }, registry(core, docs, planner), context)).notice, []);
	assert.deepEqual((await dispatch(command, registry(core, planner), { ...context, project: undefined })).notice, []);
});
