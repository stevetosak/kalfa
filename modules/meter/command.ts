// `kalfa meter usage`: where the usage went, from the session records of this
// machine (report.ts), with the Resets of Auto mode. It reads machine data, so
// it runs anywhere, with or without the Module on in a repository.
// `kalfa meter auto [off]`: the agent turns Auto mode on for its own session,
// only when the Operator asks for an autonomous run. `kalfa meter reset
// [--wait]`: the agent asks for a Reset at a logical point that is no
// Section or Task close. `kalfa meter reset-wait` is the detached waiter that
// a logical point starts (reset.ts).
import type { Adapter } from '../../src/adapters/adapter.ts';
import { type Command, parseCommandArgs, UsageError } from '../../src/cli/command.ts';
import type { Io } from '../../src/cli/io.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { currentBranch } from '../../src/core/git.ts';
import { loadProject } from '../../src/core/project.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { readRecord, taskIdOf } from '../../src/core/task-record.ts';
import { startReset } from './handlers.ts';
import { driverOf, hostOf } from './host.ts';
import { report } from './report.ts';
import { readResets, resetJobSchema, runReset, sleepSync, spawnWaiter } from './reset.ts';
import { readState, stateDir, writeState } from './state.ts';

const DAY_MS = 86_400_000;

/** The harnesses to read: the one named, else the one this runs in, else every one that keeps usage. */
function sources(adapters: ReadonlyMap<string, Adapter>, env: NodeJS.ProcessEnv, flag: string | undefined): Adapter[] {
	if (flag) {
		const named = adapters.get(flag);
		if (!named?.usage) throw new KalfaError(`no Adapter with usage for harness '${flag}'`);
		return [named];
	}
	const withUsage = [...adapters.values()].filter((a) => a.usage);
	const current = withUsage.find((a) => a.detect(env));
	return current ? [current] : withUsage;
}

export function meterCommand(adapters: ReadonlyMap<string, Adapter>, now = () => Date.now()): Command {
	return {
		summary: 'meter Module: where the usage went (API-equivalent dollars), from the sessions on this machine',
		usage: 'kalfa meter usage [--since YYYY-MM-DD | --days <n>] [--project <text>] [--top <n>] [--harness <name>]   (default: the last 7 days)\n       kalfa meter auto [off]   (Auto mode for this session; only when the Operator asks for an autonomous run)\n       kalfa meter reset [--wait]   (Auto mode: reset this session when the turn ends, at a logical point that is no Section or Task close; it goes on by itself, or with --wait waits for the Operator)',
		async run(args, io) {
			const [sub, ...rest] = args;
			if (sub === 'auto') return auto(adapters, rest, io);
			if (sub === 'reset-wait') return resetWait(rest, io);
			if (sub === 'reset') return reset(adapters, rest, io, now);
			if (sub !== 'usage') throw new UsageError(sub ? `unknown subcommand '${sub}'` : 'give a subcommand');
			const { values } = parseCommandArgs(rest, {
				since: { type: 'string' },
				days: { type: 'string' },
				project: { type: 'string' },
				top: { type: 'string' },
				harness: { type: 'string' },
			});
			const since = values.since ? Date.parse(`${values.since}T00:00:00`) : now() - Number(values.days ?? 7) * DAY_MS;
			if (Number.isNaN(since)) throw new UsageError(`--since takes YYYY-MM-DD, not ${values.since}`);
			const top = Number(values.top ?? 15);
			if (!Number.isInteger(top) || top < 1) throw new UsageError(`--top takes a whole number, not ${values.top}`);
			const resetLog = readResets(stateDir(io.env)).filter((e) => e.at >= since && (!values.project || e.repo.includes(values.project)));
			for (const adapter of sources(adapters, io.env, values.harness)) {
				const sessions = adapter.usage!.sessions(io.env, since).filter((s) => !values.project || s.project.includes(values.project));
				io.out(`${adapter.name}, since ${values.since ?? new Date(since).toISOString().slice(0, 16).replace('T', ' ')}${values.project ? `, projects matching "${values.project}"` : ''}.\n`);
				io.out(report(sessions, top, undefined, resetLog));
			}
			return 0;
		},
	};
}

/** `kalfa meter auto [off]`: the agent's switch for its own session. */
function auto(adapters: ReadonlyMap<string, Adapter>, args: string[], io: Io): number {
	const [arg, ...extra] = args;
	if (extra.length || (arg !== undefined && arg !== 'off')) throw new UsageError('kalfa meter auto takes nothing, or off');
	const session = [...adapters.values()].find((a) => a.detect(io.env))?.currentSession?.(io.env);
	if (!session) throw new KalfaError('kalfa meter auto: the harness does not say which session this is, so Auto mode cannot be set; the Operator can type /meter auto');
	if (arg !== 'off' && !hostOf(io.env)) throw new KalfaError('kalfa meter auto: a session host (booster or Herdr) types the Reset of Auto mode, and no host runs this session');
	const dir = stateDir(io.env);
	writeState(dir, session, { ...readState(dir, session), auto: arg !== 'off' });
	io.out(arg === 'off' ? 'Auto mode off for this session: the meter only notes the context size again.' : 'Auto mode on for this session: from 100k `kalfa section close --switch` resets it when the turn ends (/clear, then continue). `kalfa meter auto off` or /meter on ends it.');
	return 0;
}

/** The detached waiter of one Reset; its result goes to resets.jsonl. */
function resetWait(args: string[], io: Io): number {
	const job = resetJobSchema.parse(JSON.parse(args[0] ?? 'null'));
	const entry = runReset(job, { driver: driverOf(job.host), dir: stateDir(io.env), now: () => Date.now(), sleep: sleepSync });
	io.out(JSON.stringify(entry));
	return entry.kind === 'reset' ? 0 : 1;
}

const REFUSED = {
	'no-session': 'the harness does not say which session this is',
	'auto-off': 'Auto mode is off for this session',
	'no-host': 'no session host (booster or Herdr) runs this session',
	small: 'the context is below 100k, where a Reset saves nothing',
	pending: 'a Reset of this session already waits for the turn to end',
} as const;

/** `kalfa meter reset [--wait]`: the agent's Reset at a logical point that is no Section or Task close. */
function reset(adapters: ReadonlyMap<string, Adapter>, args: string[], io: Io, now: () => number): number {
	// --go-on was the autonomous run's switch before every Reset went on by itself (2026-12-10); it still parses.
	const { values } = parseCommandArgs(args, { wait: { type: 'boolean' }, 'go-on': { type: 'boolean' } });
	if (values.wait && values['go-on']) throw new UsageError('--wait cannot go with --go-on');
	const adapter = [...adapters.values()].find((a) => a.detect(io.env));
	const sessionId = adapter?.currentSession?.(io.env);
	const project = loadProject(io.cwd);
	const branch = project && currentBranch(project.root);
	const record = branch ? readRecord(project.root, taskIdOf(branch)) : undefined;
	const { refused } = startReset(
		{
			env: io.env,
			settings: loadSettings(io.env),
			project,
			usage: adapter?.usage,
			sessionId,
			transcript: sessionId ? adapter?.usage?.transcriptOf(io.env, sessionId) : undefined,
			cwd: io.cwd,
			task: record?.id ?? '',
			trigger: 'command',
			goOn: !values.wait,
		},
		{ spawn: spawnWaiter, now },
	);
	if (refused) throw new KalfaError(`kalfa meter reset: no Reset: ${REFUSED[refused]}`);
	io.out(values.wait ? "This session resets (/clear) when your turn ends and waits; the Operator's next prompt loads the Task's Handoff." : 'This session resets when your turn ends: /clear, then "continue". End your turn now.');
	return 0;
}
