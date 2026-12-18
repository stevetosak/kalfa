import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRecord } from '../../src/core/task-record.ts';
import { CLOSE_LABEL, cleanupSteps, rememberFindings, splitFindings, type Upkeep } from './cleanup.ts';

const TASK = { id: 'feat-x', key: 'github.com/someone/project' };

test('splitFindings takes one finding per top-level bullet, and none for "none"', () => {
	assert.deepEqual(splitFindings('- first\n  more of first\n- second'), ['first\n  more of first', 'second']);
	assert.deepEqual(splitFindings('One plain finding.'), ['One plain finding.']);
	assert.deepEqual(splitFindings('none'), []);
	assert.deepEqual(splitFindings('- None.\n- real'), ['real']);
});

test('rememberFindings takes each Section in order, then the closing parts, and the old part names too', () => {
	const record = parseRecord(
		[
			'---\nschema: 1\ngoal: g\nstatus: closed\nstarted: 2026-11-22\nclosed: 2026-11-22\n---',
			'## Section: First\n\n**Done:** a\n\n**Memory candidates:** - one\n- two',
			'## Section: Second\n\n**Done:** b',
			'## Section: Third\n\n**Done:** c\n\n**Remember:** three',
			'## Close\n\n**Remember:** - four',
		].join('\n\n'),
		'feat-x.md',
		'feat-x',
	);
	assert.deepEqual(rememberFindings(record), [
		{ from: 'First', text: 'one' },
		{ from: 'First', text: 'two' },
		{ from: 'Third', text: 'three' },
		{ from: CLOSE_LABEL, text: 'four' },
	]);
});

test('the Cleanup lists each finding on one line, the Task as the source, and ends with the reconciled command', () => {
	const steps = cleanupSteps(TASK, [{ from: 'First', text: 'one\n  more of one' }], []).split('\n');
	assert.match(steps[0]!, /^Cleanup of Task feat-x \(ADR 0003\).*do not ask the Operator\.$/);
	assert.ok(steps.includes('- First: one more of one'), steps.join('\n'));
	assert.ok(steps.some((l) => l.includes('--source "Task feat-x (github.com/someone/project)"')));
	assert.ok(steps.some((l) => l.includes('kalfa rules add')), 'a finding that is a rule goes to its Rule pack');
	assert.ok(steps.some((l) => l.includes('Hub of its subject')), 'each finding is linked into its Hub');
	assert.equal(steps.at(-1), 'Then mark the record: `kalfa planner task reconciled --task feat-x`.');
	assert.ok(!steps.some((l) => l.startsWith('Memory upkeep')), 'no layer over its budget, no upkeep');
});

test('a record with no finding still gets the reconciled command, and the upkeep comes before it', () => {
	const upkeep: Upkeep[] = [{ layer: 'personal', problem: 'the personal layer holds 9000 B', duplicates: [], open: [{ id: 'old-item', summary: 'Old work.' }] }];
	const steps = cleanupSteps(TASK, [], upkeep).split('\n');
	assert.equal(steps[1], 'Its Sections have no finding in a Remember part.');
	assert.ok(!steps.some((l) => l.startsWith('For each finding')));
	const upkeepAt = steps.findIndex((l) => l.startsWith('Memory upkeep'));
	assert.ok(upkeepAt > 1 && steps.includes('  - open item personal/old-item: Old work.'), steps.join('\n'));
	assert.equal(steps.at(-1), 'Then mark the record: `kalfa planner task reconciled --task feat-x`.');
});

test('a missed Cleanup with findings brings the steps when the closing Task has none, with its own Task as the source', () => {
	const steps = cleanupSteps(TASK, [], [], [{ id: 'feat-old', closed: '2026-03-01', findings: [{ from: 'Old', text: 'old finding' }] }]).split('\n');
	assert.equal(steps[1], 'Its Sections have no finding in a Remember part.');
	assert.ok(steps.includes('  - Old: old finding'), steps.join('\n'));
	assert.ok(steps.includes('For each finding:'));
	assert.ok(steps.some((l) => l.includes(`--source "Task <the finding's Task> (github.com/someone/project)"`)));
	assert.equal(steps.at(-1), 'Then mark the record: `kalfa planner task reconciled --task feat-x`.');
});

test('missed Cleanups with no finding bring no steps, only their reconciled commands', () => {
	const steps = cleanupSteps(TASK, [], [], [{ id: 'feat-old', findings: [] }]).split('\n');
	assert.ok(steps.includes('- Task feat-old: no finding in a Remember part.'), steps.join('\n'));
	assert.ok(steps.includes('  Then: `kalfa planner task reconciled --task feat-old`.'));
	assert.ok(!steps.includes('For each finding:'));
});

test("with an Agent whose layer is not this repository's, the Cleanup offers the Agent's layer and says which layer a finding goes to", () => {
	const plain = cleanupSteps(TASK, [{ from: 'First', text: 'one' }], []);
	assert.match(plain, /--layer personal\|project --summary/);
	assert.doesNotMatch(plain, /agent/);
	const steps = cleanupSteps({ ...TASK, agent: 'work' }, [{ from: 'First', text: 'one' }], []);
	assert.match(steps, /kalfa memory add --type fact\|decision\|open --layer personal\|agent\|project --summary/);
	assert.match(steps, /kalfa rules add --layer personal\|agent\|project --summary/);
	assert.match(steps, /agent when it is about the repository of Agent work \(its Store's layer\), project when it is about this repository alone\./);
});
