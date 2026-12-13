import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ContextPart, cutEnd, cutList, fitContext } from '../src/core/context-fit.ts';
import { contextText } from '../src/core/events.ts';

const lines = (what: string, n: number) => [`${what}:`, ...Array.from({ length: n }, (_, i) => `- ${what} ${i + 1}`)].join('\n');
const part = (kind: ContextPart['kind'], text: string): ContextPart => ({ kind, text, what: `the ${kind}`, show: `show ${kind}`, shorten: (room) => cutList(text, room, `show ${kind}`) });

const plans = lines('plans', 40);
const hubs = lines('memory', 40);
const rules = lines('rules', 40);
const contexts = [
	{ module: 'core', context: `You are a worker.\n\n${rules}\n\n${plans}`, gives: [part('rules', rules), part('plans', plans)] },
	{ module: 'memory', context: hubs, gives: [part('memory', hubs)] },
	{ module: 'requests', context: 'How this role works.' },
];
const WHOLE = contextText(contexts.map((c) => c.context)).length;

test('a context under the cap, or with none, stays as it is', () => {
	for (const cap of [undefined, WHOLE]) assert.deepEqual(fitContext(contexts, cap), { texts: contexts.map((c) => c.context) });
});

test('past the cap the parts give way in one order over all Modules, only as far as needed, and the last line names each one', () => {
	const little = fitContext(contexts, WHOLE - 50);
	assert.ok(contextText(little.texts).length <= WHOLE - 50);
	assert.equal(little.cut, `Cut here to stay under the harness's cap of ${WHOLE - 50} characters: the plans (show plans). Run the command when the work needs the rest.`);
	assert.equal(little.texts.at(-1), little.cut);
	assert.match(little.texts[0]!, /\n- plans 2\n[^]*\n… cut here; whole: show plans$/);
	assert.deepEqual(little.texts.slice(1, 3), [hubs, 'How this role works.']);

	const more = fitContext(contexts, 1100);
	assert.ok(contextText(more.texts).length <= 1100);
	assert.match(more.cut!, /: the plans \(show plans\); the memory \(show memory\)\. /);
	assert.ok(more.texts[0]!.includes(rules), 'the rules give way last');

	const least = fitContext(contexts, 500);
	assert.ok(contextText(least.texts).length <= 500);
	assert.match(least.cut!, /the plans .*the memory .*the rules \(show rules\)/);
	assert.match(least.texts[0]!, /^You are a worker\.\n\nrules:\n- rules 1\n/);
	assert.equal(least.texts[2], 'How this role works.');
});

test('a text that names no part loses its end when nothing else is left to give', () => {
	const long = { module: 'docs', context: 'word '.repeat(400).trim() };
	const { texts, cut } = fitContext([...contexts, long], 900);
	assert.ok(contextText(texts).length <= 900, `${contextText(texts).length} characters`);
	assert.match(cut!, /the rules \(show rules\); the end of what the Module docs says\. /);
	assert.match(texts[0]!, /^You are a worker\./);
});

test('a list loses the end of its long lines before its last lines, and keeps its first line always', () => {
	const list = ['Tasks:', `- a: ${'x'.repeat(300)}`, `  Next: ${'y'.repeat(300)}`, '- b: short'].join('\n');
	assert.equal(cutList(list, 550, 'show'), ['Tasks:', `- a: ${'x'.repeat(234)}…`, `  Next: ${'y'.repeat(231)}…`, '- b: short', '… cut here; whole: show'].join('\n'));
	assert.equal(cutList(list, 140, 'show'), ['Tasks:', `- a: ${'x'.repeat(94)}…`, '… cut here; whole: show'].join('\n'));
	assert.equal(cutList(list, 0, 'show'), 'Tasks:\n… cut here; whole: show');
});

test('a text whose end matters least loses its end', () => {
	assert.equal(cutEnd('one\ntwo\nthree\nfour', 37, 'show'), 'one\ntwo\nthree\n… cut here; whole: show');
	assert.equal(cutEnd('one\ntwo', 5, 'show'), '… cut here; whole: show');
});
