import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from '../src/cli/main.ts';
import { captureIo, tempRepo } from './helpers.ts';

const plan = (title: string, status: string, body: string) => `---\ntitle: ${title}\ntype: plan\nstatus: ${status}\n---\n${body}`;

function repo(globs = "['docs/**/*.md']") {
	return tempRepo({
		'kalfa.yaml': `schema: 1\nplans: ${globs}\n`,
		'docs/rebuild.md': plan('Rebuild', 'active', '**Done when:** monitoring runs.\n\n- [x] **Rotate** keys.\n  - [ ] check the old key is gone\n- [ ] **Monitoring**\n'),
		'docs/old.md': plan('Old', 'done', '- [x] all\n'),
	});
}

async function run(root: string, ...argv: string[]) {
	const io = captureIo(root);
	const code = await main(['planner', 'plan', ...argv], io);
	return { code, stdout: io.stdout.join('\n'), stderr: io.stderr.join('\n') };
}

test('plan list shows the open Plans, --all every Plan', async () => {
	const root = repo();
	assert.deepEqual(await run(root, 'list'), { code: 0, stdout: '- Rebuild (active, 1 of 2 steps done; docs/rebuild.md)\n  Next: check the old key is gone', stderr: '' });
	assert.match((await run(root, 'list', '--all')).stdout, /^- Old \(done, 1 of 1 steps done; docs\/old\.md\)\n- Rebuild/);
});

test('plan show lists the open steps with their lines, under a done parent too', async () => {
	const { code, stdout } = await run(repo(), 'show', 'docs/rebuild.md');
	assert.equal(code, 0);
	assert.match(stdout, /Open steps:\n- line 8 \(done\): Rotate\n {2}- line 9: check the old key is gone\n- line 10: Monitoring$/);
	assert.equal((await run(repo(), 'show', 'docs/nope.md')).code, 1);
});

test('plan check passes a clean repository and fails on a broken Plan', async () => {
	assert.deepEqual(await run(repo(), 'check'), { code: 0, stdout: '2 Plan(s), 2 open step(s): no problems', stderr: '' });
	const root = tempRepo({ 'kalfa.yaml': "schema: 1\nplans: ['*.md']\n", 'p.md': plan('P', 'done', '- [ ] left\n') });
	const out = await run(root, 'check');
	assert.equal(out.code, 1);
	assert.match(out.stderr, /^p\.md: a done Plan has 1 open step\(s\), first at line 6/);
});

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const steps = (n: number, mark = ' ') => `- [${mark}] step\n`.repeat(n);
const checkOf = (status: string, body: string) => run(tempRepo({ 'kalfa.yaml': "schema: 1\nplans: ['*.md']\n", 'p.md': plan('P', status, `**Done when:** it runs.\n\n${body}`) }), 'check');

test('plan check names an open Plan that is too long as a note, and passes', async () => {
	const { code, stdout, stderr } = await checkOf('active', `${steps(7)}- [ ] ${words(41)}\n`);
	assert.deepEqual([code, stderr], [0, '']);
	assert.deepEqual(stdout.split('\n'), [
		'note: p.md: 8 open steps, more than 7; shorten it, or make two Plans of it.',
		'note: p.md: line 15: an open step of 41 words, more than 40; say what is there afterwards and how it is seen.',
		'1 Plan(s), 8 open step(s): no problems',
	]);
});

test('plan check has no note for a Plan at the limits, for what is done or dropped, and for a Plan that is over', async () => {
	const over = `- [x] ${words(60)}\n- [ ] ~~${words(60)}~~\n${steps(9, 'x')}`;
	assert.doesNotMatch((await checkOf('proposed', `${steps(6)}- [ ] ${words(40)}\n${over}`)).stdout, /note:/);
	assert.doesNotMatch((await checkOf('abandoned', `${steps(9)}- [ ] ${words(60)}\n`)).stdout, /note:/);
});

test('plan check counts every paragraph of a step, and a sub-item by itself and as no step', async () => {
	const { stdout } = await checkOf('active', `${steps(6)}- [ ] ${words(30)}\n\n  ${words(11)}\n\n  - [ ] ${words(39)}\n  - [ ] ${words(42)}\n`);
	assert.deepEqual(stdout.match(/^note: .*(?=;)/gm), ['note: p.md: line 14: an open step of 41 words, more than 40', 'note: p.md: line 19: an open step of 42 words, more than 40']);
});

test('plan check gives the notes beside a fault too, which alone makes it fail', async () => {
	const root = tempRepo({ 'kalfa.yaml': "schema: 1\nplans: ['*.md']\n", 'p.md': plan('P', 'active', steps(8)) });
	const { code, stdout, stderr } = await run(root, 'check');
	assert.equal(code, 1);
	assert.match(stderr, /^p\.md: line 6: .* no finish line/);
	assert.match(stdout, /^note: p\.md: 8 open steps/);
});

test('without plans: globs the command says where to list them', async () => {
	const out = await run(tempRepo({ 'kalfa.yaml': 'schema: 1\n' }), 'list');
	assert.equal(out.code, 1);
	assert.match(out.stderr, /list their globs under 'plans:' in kalfa\.yaml/);
	assert.equal((await run(repo(), 'nope')).code, 2);
});
