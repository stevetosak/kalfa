import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { personalLayer, projectLayerOfKey, readLayer } from '../../src/core/memory/home.ts';
import { memoryHome } from '../../src/core/memory/homes.ts';
import type { HandlerContext } from '../../src/core/modules.ts';
import { loadProject } from '../../src/core/project.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { fakeAdapter } from '../../test/fakes.ts';
import { captureIo, gitRepo, tempRepo } from '../../test/helpers.ts';
import { inProject, putFiles, rawCard } from '../../test/note-fixtures.ts';
import { openIndex } from '../memory/search.ts';
import { memorySettings } from '../memory/settings.ts';
import { deferCommand } from './command.ts';
import { itemPath, scanDeferred } from './deferred.ts';
import { plannerModule } from './handlers.ts';
import { dispatch } from '../../src/core/dispatcher.ts';
import { modules } from '../../src/modules/index.ts';

const KEY = 'github.com/someone/project';

/** A machine whose settings turn on `modules`, and a repository with an origin. */
function machine(modules = '[]') {
	const home = tempRepo({ '.config/kalfa/config.yaml': `schema: 1\nmodules: ${modules}\n` });
	const repo = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:Someone/Project.git']);
	const env = { HOME: home } as NodeJS.ProcessEnv;
	// A card of another project, so the home is one from before the Notes; test/note-readers.test.ts has those with Notes.
	putFiles(memoryHome(env), { [inProject('github.com/someone/other', 'notes/aa01.json')]: rawCard('aa01') });
	return { repo, env };
}

async function defer(cwd: string, env: NodeJS.ProcessEnv, args: string[], stdin = '') {
	const io = captureIo(cwd, env, stdin);
	try {
		const code = await deferCommand().run(args, io);
		return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n'), error: undefined as string | undefined };
	} catch (error) {
		if (error instanceof KalfaError) return { code: 1, out: io.stdout.join('\n'), err: io.stderr.join('\n'), error: error.message };
		throw error;
	}
}

const homeLog = (env: NodeJS.ProcessEnv) => execFileSync('git', ['-C', memoryHome(env), 'log', '--format=%s'], { encoding: 'utf8' }).trim().split('\n');

function contextOf(repo: string, env: NodeJS.ProcessEnv): HandlerContext {
	return { project: loadProject(repo), settings: loadSettings(env), env, capabilities: fakeAdapter.capabilities };
}

test('defer add writes one item file in the layer\'s deferred folder, not a Memory record, and commits it', async () => {
	const { repo, env } = machine();
	const add = await defer(repo, env, ['add', '--layer', 'project', '--summary', 'DNS writes through kluster', '--when', 'a second domain is needed'], 'Why: one domain today.\nSource: PR #12.');
	assert.equal(add.code, 0, add.error);
	const layer = projectLayerOfKey(memoryHome(env), KEY);
	const text = readFileSync(itemPath(layer, 'dns-writes-through-kluster'), 'utf8');
	assert.match(text, /^---\nschema: 1\nstatus: open\nsummary: DNS writes through kluster\ncreated: \d{4}-\d\d-\d\d\ncondition: a second domain is needed\n---\n\nWhy: one domain today\.\nSource: PR #12\.\n$/);
	assert.deepEqual(readLayer(layer), [], 'an item is not a Memory record');
	assert.deepEqual(homeLog(env), [`defer add dns-writes-through-kluster (${KEY})`, 'hand edits']);
	assert.match((await defer(repo, env, ['add', '--summary', 'x'])).error ?? '', /--layer/);
	assert.match((await defer(repo, env, ['add', '--layer', 'personal', '--summary', 'x', '--id', 'Bad Id'])).error ?? '', /lower-case/);
});

test('defer list and show --json pin the contract of src/cli/json.ts', async () => {
	const { repo, env } = machine();
	const json = async (...args: string[]) => {
		const { code, out, err, error } = await defer(repo, env, [...args, '--json']);
		assert.deepEqual({ code, err, error, lines: out.split('\n').length }, { code: 0, err: '', error: undefined, lines: 1 });
		return JSON.parse(out) as { schema: number };
	};
	assert.deepEqual(await json('list'), { schema: 2, items: [], problems: [] });

	await defer(repo, env, ['add', '--layer', 'personal', '--summary', 'Quiz feature'], 'Why: later.\nSource: the Operator.');
	await defer(repo, env, ['add', '--layer', 'project', '--summary', 'DNS writes', '--when', 'a second domain is needed']);
	await defer(repo, env, ['add', '--layer', 'project', '--summary', 'Fork the parser']);
	await defer(repo, env, ['drop', 'fork-the-parser', 'fixed upstream']);
	const day = new Date().toLocaleDateString('sv-SE');
	const quiz = { id: 'quiz-feature', layer: 'personal', status: 'open', summary: 'Quiz feature', created: day };
	const dns = { id: 'dns-writes', layer: 'project', key: KEY, status: 'open', summary: 'DNS writes', created: day, condition: 'a second domain is needed' };
	const fork = { id: 'fork-the-parser', layer: 'project', key: KEY, status: 'dropped', summary: 'Fork the parser', created: day, closed: day };

	assert.deepEqual(await json('list'), { schema: 2, items: [quiz, dns], problems: [] });
	assert.deepEqual(await json('list', '--all'), { schema: 2, items: [quiz, dns, fork], problems: [] });
	assert.deepEqual(await json('list', '--layer', 'project'), { schema: 2, items: [dns], problems: [] });
	assert.deepEqual(await json('show', 'quiz-feature'), { schema: 2, item: { ...quiz, body: 'Why: later.\nSource: the Operator.' } });
	assert.deepEqual(await json('show', 'dns-writes'), { schema: 2, item: { ...dns, body: '' } });

	writeFileSync(itemPath(projectLayerOfKey(memoryHome(env), KEY), 'broken'), 'no header\n');
	const { items, problems } = (await json('list')) as unknown as { items: unknown[]; problems: string[] };
	assert.deepEqual(items, [quiz, dns], 'a broken file does not hide the others');
	assert.equal(problems.length, 1);
	assert.match(problems[0]!, /broken\.md: a deferred item starts with a --- YAML header ---$/);

	const missing = await defer(repo, env, ['show', 'nope', '--json']);
	assert.deepEqual({ code: missing.code, out: missing.out }, { code: 1, out: '' });
	assert.match(missing.error ?? '', /no deferred item 'nope'/);
});

test('defer list shows open items of both layers; take and drop leave the list and keep the file', async () => {
	const { repo, env } = machine();
	await defer(repo, env, ['add', '--layer', 'personal', '--summary', 'Quiz feature']);
	await defer(repo, env, ['add', '--layer', 'project', '--summary', 'Fork the parser']);
	await defer(repo, env, ['add', '--layer', 'project', '--summary', 'Deploy action']);
	assert.match((await defer(repo, env, ['list'])).out, /^personal:\n- quiz-feature \(\d{4}-\d\d-\d\d\): Quiz feature\ngithub\.com\/someone\/project:\n- deploy-action [^\n]*\n- fork-the-parser /, 'oldest first, then by id');
	assert.match((await defer(repo, env, ['drop', 'fork-the-parser'])).error ?? '', /reason/);
	assert.equal((await defer(repo, env, ['drop', 'fork-the-parser', 'upstream', 'fixed', 'it'])).code, 0);
	assert.equal((await defer(repo, env, ['take', 'deploy-action', 'Plan', 'docs/plans/deploy.md'])).code, 0);
	assert.match((await defer(repo, env, ['take', 'deploy-action'])).error ?? '', /already taken/);
	const list = (await defer(repo, env, ['list'])).out;
	assert.doesNotMatch(list, /fork-the-parser|deploy-action/);
	assert.match((await defer(repo, env, ['list', '--all'])).out, /fork-the-parser [^\n]*\[dropped \d{4}-\d\d-\d\d\]/);
	assert.match((await defer(repo, env, ['show', 'fork-the-parser'])).out, /status: dropped\n[\s\S]*closed: \d{4}/);
	assert.deepEqual(homeLog(env).slice(0, 2), [`defer take deploy-action (${KEY}): Plan docs/plans/deploy.md`, `defer drop fork-the-parser (${KEY}): upstream fixed it`]);
	assert.equal(scanDeferred(projectLayerOfKey(memoryHome(env), KEY)).items.length, 2, 'the files stay');
});

test('the session start counts the open items per layer, not lists them; a broken file is named, not fatal', async () => {
	const { repo, env } = machine();
	const start = () => plannerModule.handlers['session.start']({ name: 'session.start', harness: 'fake', cwd: repo, source: 'startup' }, contextOf(repo, env));
	assert.equal(start(), undefined);
	await defer(repo, env, ['add', '--layer', 'personal', '--summary', 'Quiz feature', '--when', 'the Operator asks']);
	await defer(repo, env, ['add', '--layer', 'project', '--summary', 'Fork the parser']);
	await defer(repo, env, ['add', '--layer', 'project', '--summary', 'Deploy action']);
	await defer(repo, env, ['drop', 'deploy-action', 'not', 'needed']);
	writeFileSync(itemPath(personalLayer(memoryHome(env)), 'broken'), 'no header');
	const result = start();
	assert.equal(
		result?.context,
		'Deferred items: 2 open (personal 1, project 1; 1 with a condition). The list: kalfa defer list. The Operator takes one on; a condition is only something to report, it never starts the work.',
	);
	assert.doesNotMatch(result?.context ?? '', /quiz-feature|fork-the-parser|when:/, 'no item lines');
	assert.match(result?.notice ?? '', /^kalfa: planner: 2 deferred items\nkalfa: deferred items left out: .*broken\.md/);
});

test('a layer with no open item is left out of the count', async () => {
	const { repo, env } = machine();
	await defer(repo, env, ['add', '--layer', 'project', '--summary', 'Fork the parser']);
	const result = plannerModule.handlers['session.start']({ name: 'session.start', harness: 'fake', cwd: repo, source: 'startup' }, contextOf(repo, env));
	assert.match(result?.context ?? '', /^Deferred items: 1 open \(project 1\)\. The list:/);
});

test('memory search finds a deferred item and names how to read it', async () => {
	const { repo, env } = machine();
	await defer(repo, env, ['add', '--layer', 'project', '--summary', 'Walrus gateway rewrite'], 'Waits for the Envoy upgrade.');
	const hits = openIndex({ project: loadProject(repo), env, archives: memorySettings.parse({}).archives }).search('walrus envoy', 5);
	assert.deepEqual(
		hits.map((h) => `${h.kind} ${h.title} — ${h.ref}`),
		[`deferred deferred: Walrus gateway rewrite — kalfa defer show walrus-gateway-rewrite (${KEY})`],
	);
});

test('with no Module turned on the deferred list works and the session start counts it', async () => {
	const { repo, env } = machine();
	assert.equal((await defer(repo, env, ['add', '--layer', 'project', '--summary', 'Fork the parser'])).code, 0);
	const result = await dispatch({ name: 'session.start', harness: 'fake', cwd: repo, source: 'startup' }, modules, contextOf(repo, env));
	assert.match(result.context.join('\n'), /Deferred items: 1 open \(project 1\)/);
	assert.deepEqual(result.notice, ['kalfa: planner: 1 deferred item']);
});
