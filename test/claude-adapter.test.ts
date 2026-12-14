// Adapter contract tests on payloads recorded from real Claude Code sessions
// (scripts/record-claude-fixtures.sh). Every recorded version must pass.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { CLAUDE_HOOKS, claudeAdapter } from '../src/adapters/claude/adapter.ts';
import type { CoreEvent, CoreEventName, DispatchResult } from '../src/core/events.ts';

const FIXTURES = 'test/fixtures/claude';
const versions = readdirSync(FIXTURES).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
const common = {
	harness: 'claude',
	cwd: '/work/repo',
	sessionId: '00000000-0000-4000-8000-000000000000',
	transcript: '/home/operator/.claude/projects/-work-repo/00000000-0000-4000-8000-000000000000.jsonl',
};

const expected: Record<string, CoreEvent> = {
	'session.start': { ...common, name: 'session.start', source: 'startup' },
	'prompt.submit': { ...common, name: 'prompt.submit', prompt: 'Run the shell command `echo hi` with the Bash tool, then reply with the single word: done.' },
	'command.before': { ...common, name: 'command.before', command: 'echo hi' },
	'tool.after': { ...common, name: 'tool.after', tool: 'Bash', durationMs: 350 },
	'compact.before': { ...common, name: 'compact.before', trigger: 'manual' },
	'compact.after': { ...common, name: 'compact.after', trigger: 'manual', summary: 'The fixture summary.' },
	'turn.end': { ...common, name: 'turn.end' },
};

test('at least one Claude Code version is recorded', () => assert.ok(versions.length > 0));

test('the newest recorded version has a payload for every hook the Adapter wires', () => {
	const newest = versions.at(-1)!;
	for (const { hook } of Object.values(CLAUDE_HOOKS)) assert.ok(existsSync(join(FIXTURES, newest, `${hook}.json`)), `${newest} has no ${hook}.json; run scripts/record-claude-fixtures.sh`);
});

for (const version of versions) {
	describe(`Claude Code ${version}`, () => {
		// An older version keeps the hooks it was recorded with; the newest must have them all.
		for (const [name, { hook }] of Object.entries(CLAUDE_HOOKS) as Array<[CoreEventName, { hook: string }]>) {
			const file = join(FIXTURES, version, `${hook}.json`);
			if (!existsSync(file)) continue;
			test(`${hook} becomes ${name}`, () => assert.deepEqual(claudeAdapter.toEvent(name, JSON.parse(readFileSync(file, 'utf8'))), expected[name]));
		}

		const preToolUse = JSON.parse(readFileSync(join(FIXTURES, version, 'PreToolUse.json'), 'utf8'));
		test('a tool that is not the shell raises no command.before', () => {
			assert.equal(claudeAdapter.toEvent('command.before', { ...preToolUse, tool_name: 'Read', tool_input: { file_path: '/x' } }), undefined);
		});
		test('a hook from a subagent marks the event', () => {
			assert.equal(claudeAdapter.toEvent('command.before', { ...preToolUse, agent_id: 'a1' })?.subagent, true);
			assert.equal(claudeAdapter.toEvent('command.before', preToolUse)?.subagent, undefined);
		});
		const sessionStart = JSON.parse(readFileSync(join(FIXTURES, version, 'SessionStart.json'), 'utf8'));
		test('every SessionStart source in the hook docs is taken, fork too', () => {
			for (const source of ['startup', 'resume', 'clear', 'compact', 'fork'] as const) {
				assert.deepEqual(claudeAdapter.toEvent('session.start', { ...sessionStart, source }), { ...expected['session.start'], source });
			}
		});
		test('a hook wired to the wrong event is refused', () => {
			assert.throws(() => claudeAdapter.toEvent('session.start', preToolUse), { name: 'KalfaError', message: /wired to the PreToolUse hook; it belongs on SessionStart/ });
		});
	});
}

test('a payload without a required field is refused with a hint', () => {
	assert.throws(() => claudeAdapter.toEvent('prompt.submit', { hook_event_name: 'UserPromptSubmit', cwd: '/' }), { message: /record new fixtures/ });
});

test('events Claude Code has no hook for are not raised by it', () => {
	assert.equal(claudeAdapter.toEvent('task.close', { hook_event_name: 'Stop', cwd: '/' }), undefined);
});

const result = (part: Partial<DispatchResult>): DispatchResult => ({ context: [], block: [], quiet: false, stop: [], notice: [], given: [], ...part });
const json = (event: CoreEvent, part: Partial<DispatchResult>) => {
	const out = claudeAdapter.render(event, result(part));
	assert.equal(out.exitCode, 0);
	return out.stdout === undefined ? undefined : JSON.parse(out.stdout);
};

test('nothing to say prints nothing', () => assert.equal(json(expected['tool.after']!, {}), undefined));

test('context becomes additionalContext, notices a systemMessage', () => {
	assert.deepEqual(json(expected['session.start']!, { context: ['a', 'b'], notice: ['n'] }), {
		systemMessage: 'n',
		hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'a\n\nb' },
	});
});

test('a block on a command is a deny with the reasons', () => {
	assert.deepEqual(json(expected['command.before']!, { block: ['no push', 'no force'], context: ['ignored'] }), {
		hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no push\n\nno force' },
	});
});

test('a block on a prompt is a block decision', () => {
	assert.deepEqual(json(expected['prompt.submit']!, { block: ['compact first'] }), { decision: 'block', reason: 'compact first' });
});

test('a quiet block on a prompt also drops the prompt from the session', () => {
	assert.deepEqual(json(expected['prompt.submit']!, { block: ['meter off'], quiet: true }), {
		decision: 'block',
		reason: 'meter off',
		hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true },
	});
});

test('a stop after a tool ends the turn, with the reasons for the Operator', () => {
	assert.deepEqual(json(expected['tool.after']!, { stop: ['paused'], context: ['note'] }), {
		continue: false,
		stopReason: 'paused',
		hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'note' },
	});
});

test('a stop on a prompt starts no turn, with no block decision, which would put the text back into the input', () => {
	assert.deepEqual(json(expected['prompt.submit']!, { stop: ['too late'] }), { continue: false, stopReason: 'too late' });
});

test('the compact focus goes out as plain text, cut to what Claude Code reads; a notice goes to stderr', () => {
	const event = expected['compact.before']!;
	assert.deepEqual(claudeAdapter.render(event, result({ context: ['keep A', 'keep B'], notice: ['n'] })), { stdout: 'keep A\n\nkeep B', stderr: 'n', exitCode: 0 });
	assert.equal(claudeAdapter.render(event, result({ context: ['x'.repeat(20_000)] })).stdout?.length, 10_000);
	assert.deepEqual(claudeAdapter.render(event, result({})), { stdout: undefined, stderr: undefined, exitCode: 0 });
});

test('the text after /compact becomes the instructions of compact.before', () => {
	const payload = { hook_event_name: 'PreCompact', cwd: '/', trigger: 'manual', custom_instructions: 'keep the API notes' };
	assert.equal((claudeAdapter.toEvent('compact.before', payload) as { instructions?: string }).instructions, 'keep the API notes');
});

test('after a compaction only a notice is printed', () => {
	assert.deepEqual(json(expected['compact.after']!, { context: ['ignored'], notice: ['saved'] }), { systemMessage: 'saved' });
});


const hasJq = (() => {
	try {
		execFileSync('jq', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
})();

test('the Claude probe prints the session id for the wake marker, nothing without one', { skip: !hasJq && 'jq is not installed' }, () => {
	const probe = (payload: object) => execFileSync('bash', ['src/adapters/claude/context-probe.sh', 'session'], { input: JSON.stringify(payload), encoding: 'utf8' }).trim();
	assert.equal(probe({ session_id: '0f3e-9a', prompt: 'hi' }), '0f3e-9a');
	assert.equal(probe({ prompt: 'hi' }), '');
});
