// The form of the output (ADR 0007): how wide a line is, where colour shows,
// how much of a list shows, and that every command of a person prints that way.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { type Io, PIPE, type Screen, screenOf } from '../src/cli/io.ts';
import { commands, main } from '../src/cli/main.ts';
import { firstOf, type List, MOST, printDetail, printFacts, printList, printTable, say } from '../src/cli/output.ts';
import { cutTo, widthOf, wrapTo } from '../src/cli/text-width.ts';
import { entriesOf } from '../src/cli/tree.ts';
import { personalLayer, writeRecords } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { modulesRoot } from '../src/core/package-root.ts';
import { captureIo, gitRepo, tempDir } from './helpers.ts';

const LONG = 'the quick brown fox jumps over the lazy dog and goes on with it '.repeat(8).trim();

const printed = (screen: Screen, print: (io: Io) => void) => {
	const io = { ...captureIo(tempDir()), screen };
	print(io);
	return { lines: io.stdout.join('\n').split('\n'), err: io.stderr };
};

const list = (n: number): List => ({ title: ['Things', `${n}`], groups: [{ title: 'here', items: Array.from({ length: n }, (_, i) => ({ state: 'open', id: `thing-${i}`, facts: ['a → b'], text: LONG, more: [['next', LONG]] })) }] });

test('an item is one line that ends at the width, with … where its text was cut; its id never is', () => {
	for (const width of [60, 80, 160]) {
		const { lines } = printed({ width, colour: false }, (io) => printList(io, list(3)));
		assert.deepEqual(lines.slice(0, 3), ['Things · 3', '', 'here']);
		assert.equal(lines.length, 3 + 3 * 2, 'two lines for each item');
		for (const line of lines.slice(3)) {
			assert.ok(widthOf(line) <= width, line);
			assert.match(line, /…$/);
		}
	}
	const id = 'an-id-that-is-longer-than-the-whole-screen-of-forty-columns';
	assert.deepEqual(printed({ width: 40, colour: false }, (io) => printList(io, { title: ['One'], groups: [{ items: [{ id, text: LONG }] }] })).lines.at(-1), id);
});

test('the width counts columns: a wide character has two, a mark none', () => {
	assert.deepEqual(['abc', '日本', 'e\u0301', '👩‍💻'].map(widthOf), [3, 4, 1, 2]);
	assert.equal(cutTo('日本語日本語', 7), '日本語…');
	assert.equal(cutTo('abc', 3), 'abc');
});

test('what is no list is wrapped and loses no word; a path stays whole, so it can be copied', () => {
	const path = `/${'a-long-folder/'.repeat(8)}file.md`;
	const text = `${LONG} ${path} ${LONG}`;
	for (const print of [(io: Io) => say(io, text), (io: Io) => printFacts(io, [['file', text]])]) {
		const { lines } = printed({ width: 60, colour: false }, print);
		assert.equal(lines.join(' ').replace(/^file/, '').replace(/\s+/g, ' ').trim(), text);
		for (const line of lines) assert.ok(widthOf(line) <= 60 || line.trim() === path, line);
	}
	assert.deepEqual(wrapTo('- one two three', 10), ['- one two', '  three']);
	const written = `# A text\n\n${LONG}`;
	assert.ok(printed({ width: 60, colour: false }, (io) => printDetail(io, { title: 'x', facts: [], text: written })).lines.join('\n').endsWith(written), 'the text of a detail is as it was written');
});

test('colour is in a terminal only, not with NO_COLOR, and says nothing that the words do not', () => {
	assert.deepEqual(screenOf({}, {}), PIPE);
	assert.deepEqual(screenOf({ isTTY: true, columns: 100 }, {}), { width: 100, colour: true });
	assert.equal(screenOf({ isTTY: true }, { NO_COLOR: '1' }).colour, false);
	assert.equal(screenOf({ isTTY: true }, { TERM: 'dumb' }).colour, false);
	const [plain, coloured] = [false, true].map((colour) => printed({ width: 100, colour }, (io) => printList(io, list(2))).lines.join('\n'));
	assert.notEqual(coloured, plain);
	assert.equal(stripVTControlCharacters(coloured!), plain);
});

test('a text cannot bring its own colour or a line break into a list', () => {
	const { lines } = printed({ width: 100, colour: false }, (io) => printList(io, { title: ['T'], groups: [{ items: [{ id: 'x', text: '\u001b[31mred\u001b[0m\nnext\ttab' }] }] }));
	assert.deepEqual(lines, ['T', '', 'x   red next tab']);
});

test('a list shows the first ones and says on stderr how many it left out', () => {
	const all = Array.from({ length: MOST + 7 }, (_, i) => i);
	assert.deepEqual(firstOf(all, false, 'things'), { shown: all.slice(0, MOST), left: ['7 more things left out: --all'] });
	assert.deepEqual(firstOf(all, true, 'things'), { shown: all, left: [] });
	const { lines, err } = printed(PIPE, (io) => printList(io, { ...list(1), left: ['7 more things left out: --all'] }));
	assert.deepEqual([lines.some((line) => line.includes('left out')), err], [false, ['7 more things left out: --all']]);
});

test('a table has its numbers to the right', () => {
	assert.deepEqual(printed(PIPE, (io) => printTable(io, [['a', '$1.00'], ['long name', '$10.00']], [1])).lines, ['  a            $1.00', '  long name   $10.00']);
});

// Every command of a person, on made-up data with texts that are too long.

/** The planner's commands follow with part 3 of docs/plan-planner-module.md, which replaces the deferred list too. */
const LATER = /^(planner|defer) /;

/** A command line for each, that changes nothing here, or gives an error. */
const LINES: Record<string, readonly string[]> = {
	'setup init': ['--dry-run'],
	'setup build': ['--dry-run'],
	'setup modules': [],
	'setup doctor': [],
	'setup install': ['--dry-run'],
	'setup uninstall': ['--dry-run'],
	'setup enable': ['infra', '--dry-run'],
	'setup disable': ['memory', '--dry-run'],
	'setup link': ['--bogus'],
	'setup unlink': ['--bogus'],
	'rules list': [],
	'agents list': [],
	'agents add': ['github.com/someone/shop', '--dry-run'],
	'agents remove': ['no-such'],
	'agents request list': ['--all'],
	'agents request show': ['no-such'],
	'agents request release': ['no-such'],
	'memory search': ['quick fox'],
	'memory list': [],
	'memory show': ['record-1'],
	'herdr board': ['--yes'],
	'herdr space new': ['--bogus'],
	'herdr space open': ['--bogus'],
	'meter usage': ['--days', '30000'],
	'sync now': [],
	'sync init': [],
	'sync add': [],
	'sync machines': [],
	'sync away': [],
	'sync pickup': [],
	'sync forget': ['other'],
	'sync drop': [],
	'sync export': ['--bogus'],
	'sync import': ['no-such'],
};

let env: NodeJS.ProcessEnv;
let repo: string;

before(() => {
	const home = tempDir();
	env = { HOME: home, PATH: process.env.PATH };
	mkdirSync(join(home, '.config', 'kalfa'), { recursive: true });
	writeFileSync(join(home, '.config', 'kalfa', 'config.yaml'), 'schema: 1\nmachine: here\nmodules: [agents, memory, herdr, meter, docs, guardrails, sync]\n');
	repo = gitRepo({ '.gitignore': '.kalfa/\n.claude/\n', 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	const layer = personalLayer(memoryHome(env));
	const day = '2026-01-01';
	writeRecords(
		Array.from({ length: MOST + 5 }, (_, i) => ({ layer, record: { id: `record-${i}`, header: { schema: 1 as const, type: 'fact' as const, status: 'active' as const, summary: `${i} ${LONG}`, created: day, confirmed: day }, body: i === 1 ? 'See [[record-2]].' : '' } })),
		'made up',
	);
	mkdirSync(join(layer.dir, 'rules'), { recursive: true });
	for (let i = 0; i < 3; i++) writeFileSync(join(layer.dir, 'rules', `rule-${i}.md`), `${LONG}\n`);
	const sessions = join(home, '.claude', 'projects', '-home-someone-app');
	mkdirSync(sessions, { recursive: true });
	const usage = { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 5000, cache_creation_input_tokens: 70_000 };
	writeFileSync(join(sessions, 'abc12345.jsonl'), `${JSON.stringify({ type: 'user', message: { content: LONG } })}\n${JSON.stringify({ type: 'assistant', requestId: 'r', timestamp: '2026-01-01T10:00:00Z', message: { model: 'claude-opus-5-5', usage } })}\n`);
});

const persons = entriesOf(commands).filter(({ name, command }) => command.audience === 'person' && !LATER.test(name));

/** One word alone, such as a path, is never cut. */
const isTooWide = (line: string): boolean => widthOf(line) > PIPE.width && /\S\s+\S/.test(line.trim());

async function run(args: readonly string[], screen = PIPE) {
	const io = { ...captureIo(repo, env), screen };
	const code = await main([...args], io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

test('no command of a person prints a line over the limit or a colour in a pipe', async () => {
	assert.deepEqual(persons.map(({ name }) => name).sort(), Object.keys(LINES).sort(), 'each command of a person has its line here');
	for (const { name } of persons) {
		const { out, err } = await run([...name.split(' '), ...LINES[name]!]);
		assert.ok(out || err, `${name} says something`);
		assert.deepEqual(out.split('\n').filter(isTooWide), [], name);
		assert.equal(stripVTControlCharacters(out + err), out + err, name);
	}
});

test('no help of a command is over the limit', async () => {
	for (const { name } of entriesOf(commands)) assert.deepEqual((await run([...name.split(' '), '--help'])).out.split('\n').filter(isTooWide), [], name);
});

test('the long lists of made-up data: the first records with the rest named on stderr, and each of them with --all', async () => {
	const { code, out, err } = await run(['memory', 'list']);
	assert.equal(code, 0);
	assert.match(out, /^Memory records · 55 active\n\npersonal · 50 of 55\nfact +record-/);
	assert.equal(out.split('\n').length, 3 + MOST);
	assert.match(err, /^5 more records, confirmed before these, left out: --all$/);
	const all = await run(['memory', 'list', '--all']);
	assert.deepEqual([all.out.split('\n').length, all.err], [3 + MOST + 5, '']);
	const usage = await run(['meter', 'usage', '--days', '30000']);
	assert.match(usage.out, /^Usage · claude · since .*\n\nTotal \$/);
	assert.match(usage.out, /abc12345 .*app: the quick brown fox/);
});

test('a command of a person prints through the renderer alone', () => {
	const root = join(import.meta.dirname, '..');
	const files = ['src/cli/commands', ...readdirSync(modulesRoot()).map((name) => join('modules', name))].flatMap((dir) =>
		readdirSync(join(root, dir))
			.filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
			.map((file) => join(dir, file)),
	);
	/** The planner's, and what prints for a program. */
	const others = /^src\/cli\/commands\/(hook|notes?|plan|task|task-migrate|recap)\.ts$|^modules\/planner\//;
	const direct = files
		.filter((file) => !others.test(file))
		.flatMap((file) => readFileSync(join(root, file), 'utf8').split('\n').filter((line) => /\bio\.out\(/.test(line) && !/JSON\.stringify|listPart\(/.test(line)).map((line) => `${file}: ${line.trim()}`));
	assert.deepEqual(direct, []);
});

test('each Module of the package has a short summary', async () => {
	const { modules } = JSON.parse((await run(['setup', 'modules', '--json'])).out);
	const { out } = await run(['setup', 'modules'], { ...PIPE, width: Number.POSITIVE_INFINITY });
	const texts = out.split('\n').filter((line) => /^(on|off) /.test(line)).map((line) => line.split(/ {3,}/).at(-1)!);
	assert.ok(texts.length >= modules.length);
	assert.deepEqual(texts.filter((text) => text.length > 80), []);
});
