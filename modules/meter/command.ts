// `kalfa meter usage`: where the usage went, from the session records of this
// machine (report.ts), with the Resets of Auto mode. It reads machine data, so
// it runs anywhere, with or without the Module on in a repository.
// `kalfa meter auto [off]`: the agent turns Auto mode on for its own session,
// only when the Operator asks for an autonomous run. `kalfa meter reset`:
// the agent asks for a Reset at a logical point that is no Section or Task
// close. `kalfa meter reset-wait` is the detached waiter that
// a logical point starts (reset.ts).
import type { Adapter } from '../../src/adapters/adapter.ts';
import { type Command, commandGroup, type ModuleCommands, parseCommandArgs, UsageError } from '../../src/cli/command.ts';
import type { Io } from '../../src/cli/io.ts';
import { printHeading, printItems, printTable, printTitle, say } from '../../src/cli/output.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { ownTaskId } from '../../src/core/own-task.ts';
import { loadProject } from '../../src/core/project.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { sleepSync } from '../../src/core/sleep.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { startReset } from './handlers.ts';
import { driverOf, hostOf } from './host.ts';
import { type Part, report } from './report.ts';
import { readResets, resetJobSchema, runReset, spawnWaiter } from './reset.ts';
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

function printPart(io: Io, { title, lines = [], rows = [], items = [] }: Part): void {
	printHeading(io, title);
	if (lines.length) say(io, ...lines);
	printTable(io, rows, [1, 2, 3]);
	printItems(io, items);
}

export function meterCommand(adapters: ReadonlyMap<string, Adapter>, now = () => Date.now()): ModuleCommands {
	const usage: Command = {
		name: 'usage',
		audience: 'person',
		summary: 'Where the usage went, in API-equivalent dollars',
		runsOff: true,
		usage: '[--since YYYY-MM-DD | --days <n>] [--project <text>] [--top <n>] [--harness <name>]',
		options: [
			['--since, --days', 'the period; the last 7 days when not given'],
			['--project', 'only the projects whose folder has this text'],
			['--top', 'how many sessions to list; 15 when not given'],
		],
		async run(args, io) {
			const { values } = parseCommandArgs(args, {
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
				printTitle(io, `Usage · ${adapter.name} · since ${values.since ?? new Date(since).toISOString().slice(0, 16).replace('T', ' ')}${values.project ? ` · projects matching "${values.project}"` : ''}`);
				for (const part of report(sessions, top, undefined, resetLog)) printPart(io, part);
			}
			return 0;
		},
	};
	return commandGroup({
		name: 'meter',
		summary: 'The context size, the usage limits, and where the usage went',
		commands: [
			usage,
			{ name: 'auto', audience: 'agent', summary: 'Turn Auto mode on or off for this session', usage: '[off]', about: 'Only when the Operator asks for an autonomous run.', run: async (args, io) => auto(adapters, args, io) },
			{ name: 'reset', audience: 'agent', summary: 'Reset this session when the turn ends', usage: '', about: 'For Auto mode, at a logical point that is no Section or Task close. The work goes on by itself.', run: async (args, io) => reset(adapters, args, io, now) },
			{ name: 'reset-wait', audience: 'program', summary: 'Wait for the end of the turn, then reset', usage: '<job>', runsOff: true, run: async (args, io) => resetWait(args, io) },
		],
	});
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
	say(io, arg === 'off' ? 'Auto mode off for this session: the meter only notes the context size again.' : 'Auto mode on for this session: from 100k `kalfa planner section close --switch` resets it when the turn ends (/clear, then continue). `kalfa meter auto off` or /meter on ends it.');
	return 0;
}

/** The detached waiter of one Reset; its result goes to resets.jsonl. */
function resetWait(args: string[], io: Io): number {
	const job = resetJobSchema.parse(JSON.parse(args[0] ?? 'null'));
	const entry = runReset(job, { driver: driverOf(job.host), dir: stateDir(io.env), now: () => Date.now(), sleep: sleepSync });
	io.out(JSON.stringify(entry));
	return entry.kind === 'failed' ? 1 : 0;
}

const REFUSED = {
	'no-session': 'the harness does not say which session this is',
	'auto-off': 'Auto mode is off for this session',
	'no-host': 'no session host (booster or Herdr) runs this session',
	small: 'the context is below 100k, where a Reset saves nothing',
	pending: 'a Reset of this session already waits for the turn to end',
} as const;

/** `kalfa meter reset`: the agent's Reset at a logical point that is no Section or Task close. */
function reset(adapters: ReadonlyMap<string, Adapter>, args: string[], io: Io, now: () => number): number {
	// Older flags that still parse and change nothing: --go-on (every Reset went on by itself from 2026-12-10) and
	// --wait (it made the Reset wait for the Operator until 2026-12-11; sessions started before then still pass it).
	parseCommandArgs(args, { wait: { type: 'boolean' }, 'go-on': { type: 'boolean' } });
	const adapter = [...adapters.values()].find((a) => a.detect(io.env));
	const sessionId = adapter?.currentSession?.(io.env);
	const project = loadProject(io.cwd);
	const task = project && ownTaskId(project.root, io.env);
	const record = task ? readRecord(project.root, task, io.env) : undefined;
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
		},
		{ spawn: spawnWaiter, now },
	);
	if (refused) throw new KalfaError(`kalfa meter reset: no Reset: ${REFUSED[refused]}`);
	say(io, 'This session resets when your turn ends: /clear, then "continue". End your turn now.');
	return 0;
}
