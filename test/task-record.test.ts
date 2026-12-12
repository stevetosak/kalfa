import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handoffView, parseRecord, renderRecord, sectionParts, taskIdOf, type TaskRecord } from '../src/core/task-record.ts';

test('a Task id comes from the branch name', () => {
	assert.equal(taskIdOf('feat/monitoring'), 'feat-monitoring');
	assert.equal(taskIdOf('fix/a b//c'), 'fix-a-b-c');
});

test('a Section is split into its parts, multi-line parts included', () => {
	const parts = sectionParts('**Done:** proved it.\n\n**Found:**\n- one. Proof: x.\n- two.\n\n**docs.pages:** the runbook\n', ['docs']);
	assert.deepEqual([...parts], [['Done', 'proved it.'], ['Found', '- one. Proof: x.\n- two.'], ['docs.pages', 'the runbook']]);
});

const refusals: Array<[string, string, RegExp]> = [
	['no Done part', '**Found:** x\n', /needs a \*\*Done:\*\* part/],
	['text before the first part', 'hello\n**Done:** x\n', /text before the first part/],
	['an unknown part', '**Done:** x\n**Pages:** y\n', /unknown part \*\*Pages:\*\*/],
	['a part of a Module that is off', '**Done:** x\n**meter.cost:** y\n', /Module meter is not enabled/],
	['a part given twice', '**Done:** x\n**Done:** y\n', /given twice/],
	['an empty part', '**Done:**\n\n**Next:** y\n', /\*\*Done:\*\* is empty/],
];

for (const [what, text, message] of refusals) {
	test(`a Section with ${what} is refused`, () => {
		assert.throws(() => sectionParts(text, ['docs']), { name: 'KalfaError', message });
	});
}

const record: Omit<TaskRecord, 'id' | 'path'> = {
	header: { schema: 1, goal: 'Build the monitoring', branch: 'feat/monitoring', status: 'open', started: '2026-10-27' },
	sections: [
		{ title: 'platforms proven', parts: new Map([['Done', 'proved.'], ['Found', '- probes pass. Proof: 200.'], ['Remember', '- a check needs a clean state.'], ['Next', 'render.']]) },
		{ title: 'render', parts: new Map([['Done', 'rendered.'], ['Next', 'apply it.']]) },
	],
};

test('a record survives a render and a parse unchanged', () => {
	const text = renderRecord(record);
	assert.match(text, /^---\nschema: 1\ngoal: Build the monitoring\n[\s\S]*---\n\n## Section: platforms proven\n\n\*\*Done:\*\* proved\./);
	assert.deepEqual(parseRecord(text, '/r.md', 'feat-monitoring'), { ...record, id: 'feat-monitoring', path: '/r.md' });
});

test('the times are in the header and in one line under a Section heading, and survive a render and a parse', () => {
	const [first, second] = record.sections;
	const timed = {
		header: { ...record.header, status: 'closed' as const, 'started-at': '2026-10-27T08:00:00.000Z', closed: '2026-10-28', 'closed-at': '2026-10-28T09:00:00.000Z' },
		sections: [first!, { ...second!, closedAt: '2026-10-28T08:59:00.123Z' }],
	};
	const text = renderRecord(timed);
	assert.match(text, /\nstarted: 2026-10-27\nstarted-at: 2026-10-27T08:00:00\.000Z\nclosed: 2026-10-28\nclosed-at: 2026-10-28T09:00:00\.000Z\n---\n/);
	assert.match(text, /## Section: platforms proven\n\n\*\*Done:\*\* proved\./, 'a Section without a time gets no line');
	assert.match(text, /## Section: render\n\n\*Closed 2026-10-28T08:59:00\.123Z\*\n\n\*\*Done:\*\* rendered\./);
	assert.deepEqual(parseRecord(text, '/r.md', 'x'), { ...timed, id: 'x', path: '/r.md' });
});

test('a Closed line inside a part is the part\'s text, not the time of the Section', () => {
	const done = 'a list:\n\n*Closed 2026-10-28T08:59:00.123Z*';
	const text = renderRecord({ ...record, sections: [{ title: 'one', parts: new Map([['Done', done]]) }] });
	assert.deepEqual(parseRecord(text, '/r.md', 'x').sections, [{ title: 'one', parts: new Map([['Done', done]]) }]);
});

test('a time that is not ISO 8601 in UTC is refused', () => {
	const closed = (closedAt: string) => renderRecord({ ...record, sections: [{ ...record.sections[0]!, closedAt }] });
	for (const time of ['yesterday', '2026-10-28', '2026-10-28T08:59:00+02:00']) {
		assert.throws(() => parseRecord(closed(time), '/r.md', 'x'), { name: 'KalfaError', message: /^\/r\.md: Section "platforms proven": '.*' is not a time in UTC/ });
		assert.throws(() => parseRecord(renderRecord({ ...record, header: { ...record.header, 'started-at': time } }), '/r.md', 'x'), { name: 'KalfaError' });
	}
});

test('a record of a newer schema is refused', () => {
	assert.throws(() => parseRecord(renderRecord({ ...record, header: { ...record.header, schema: 2 as 1 } }), '/r.md', 'x'), { message: /newer than this kalfa reads/ });
});

test('the Handoff view holds the goal, the Sections, the last findings, what to remember and the next step', () => {
	const view = handoffView({ ...record, id: 'feat-monitoring', path: '/r.md' });
	assert.match(view, /^Task feat-monitoring: Build the monitoring \(open\)\nRecord: \/r\.md\nSections closed: platforms proven; render/);
	assert.match(view, /Remember:\n- a check needs a clean state\./);
	assert.match(view, /Next: apply it\.$/);
	assert.doesNotMatch(view, /probes pass/, 'Found comes from the last Section only');
});

for (const name of ['Memory candidates', 'Lesson candidates']) {
	test(`an old record with ${name} reads them as Remember, and writes them back as Remember`, () => {
		const old = renderRecord(record).replace('**Remember:**', `**${name}:**`);
		const parsed = parseRecord(old, '/r.md', 'x');
		assert.equal(parsed.sections[0]!.parts.get('Remember'), '- a check needs a clean state.');
		assert.match(renderRecord(parsed), /\*\*Remember:\*\* - a check needs a clean state\./);
		assert.doesNotMatch(renderRecord(parsed), new RegExp(name));
	});

	test(`a Section given ${name} records it as Remember`, () => {
		assert.deepEqual([...sectionParts(`**Done:** x\n\n**${name}:** - a finding.\n`, [])], [['Done', 'x'], ['Remember', '- a finding.']]);
	});
}
