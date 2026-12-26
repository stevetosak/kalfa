// The herdr Module's commands. `kalfa herdr continue` starts the successor of
// this session on an open Task (see successor.ts); the `successor` skill asks
// the Operator before it runs it, and exit 3 means a usage limit is near and
// nothing started. `kalfa herdr board` shows every agent session across the Herdr
// workspaces and closes the finished ones (see board.ts). `kalfa herdr space open`
// opens a repository's Workspace from a Preset, and with `--task` a worktree
// for that Task (see space.ts); `kalfa herdr space new` asks for the same values in
// a form (see space-form.ts).
import type { Adapter } from '../../src/adapters/adapter.ts';
import { type Command, type CommandGroup, commandGroup, type ModuleCommands, parseCommandArgs, UsageError } from '../../src/cli/command.ts';
import type { Io } from '../../src/cli/io.ts';
import { openRecord, taskId } from '../../src/cli/commands/task.ts';
import { printList, printText, say } from '../../src/cli/output.ts';
import { requireProject } from '../../src/cli/project.ts';
import { KalfaError } from '../../src/core/errors.ts';
import type { HomeSyncOf } from '../../src/core/home-sync.ts';
import { placeOfProject } from '../../src/core/memory/homes.ts';
import { loadProject } from '../../src/core/project.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { checkLimits, type LimitVerdict, limitsPath } from '../../src/core/usage-limits.ts';
import { type GitRun, gitRun } from '../../src/core/worktree.ts';
import { boardList, cleanWorkspaces, diskLookups, finishedWorkspaces, readSnapshot, type Snapshot } from './board.ts';
import { errorText, type HerdrExec, herdrCli } from './launcher.ts';
import { inquirerPrompter, type Prompter } from '../../src/cli/prompter.ts';
import { type FirstPrompt, type ModelChoice, openSpace, resolveRepo, type SpaceContext, type SpaceRequest, spaceSettings } from './space.ts';
import { openPopup, PLUGIN_PANES } from './plugin.ts';
import { askSpace, FORM_STARTS, type FormStart, spaceOpenCommand } from './space-form.ts';
import { continueTask, defaultLauncher, type Launcher } from './successor.ts';

export const LIMIT_EXIT = 3;

export interface HerdrCommandDeps {
	launcher?: (adapter: Adapter, env: NodeJS.ProcessEnv) => Launcher;
	limits?: (env: NodeJS.ProcessEnv) => LimitVerdict;
	/** Brings in a Task that only another machine has. */
	homeSyncOf?: HomeSyncOf;
}

/** The harness named by --harness, else the one this command runs in. */
function harness(adapters: ReadonlyMap<string, Adapter>, env: NodeJS.ProcessEnv, flag: string | undefined): Adapter {
	if (flag) {
		const named = adapters.get(flag);
		if (!named) throw new KalfaError(`no Adapter for harness '${flag}' (known: ${[...adapters.keys()].join(', ')})`);
		return named;
	}
	const found = [...adapters.values()].find((a) => a.detect(env));
	if (!found) throw new KalfaError('kalfa cannot tell which harness to start; name it with --harness <name>');
	return found;
}

/** The branch of the herdr Module. */
export function herdrCommand(adapters: ReadonlyMap<string, Adapter>, deps: HerdrCommandDeps = {}): ModuleCommands {
	return commandGroup({ name: 'herdr', summary: 'Agent sessions and workspaces in Herdr', commands: [boardCommand(adapters), spaceCommand(adapters), continueCommand(adapters, deps)] });
}

function continueCommand(adapters: ReadonlyMap<string, Adapter>, deps: HerdrCommandDeps): Command {
	return {
		name: 'continue',
		audience: 'agent',
		summary: 'Start the next session on an open Task',
		usage: '[--task <id>] [--harness <name>] [--name <session name>] [--model <model>] [--force]',
		about: 'The exit code is 3 when a usage limit is near and nothing started.',
		options: [['--force', 'starts anyway']],
		async run(args, io) {
			const { values } = parseCommandArgs(args, {
				task: { type: 'string' },
				harness: { type: 'string' },
				name: { type: 'string' },
				model: { type: 'string' },
				force: { type: 'boolean' },
			});
			const project = requireProject(io);
			const record = await openRecord(project, taskId(project, values.task, io.env), io.env, deps.homeSyncOf);
			const adapter = harness(adapters, io.env, values.harness);
			const result = continueTask({
				task: record.id,
				cwd: project.root,
				name: values.name,
				model: values.model,
				force: values.force,
				launcher: (deps.launcher ?? defaultLauncher)(adapter, io.env),
				limits: () => (deps.limits ?? ((env) => checkLimits(limitsPath(env))))(io.env),
			});
			if (!result.launched) {
				io.err(`kalfa herdr: ${result.reason}. Nothing started; the Task waits in its record.`);
				return LIMIT_EXIT;
			}
			say(io, result.output);
			say(io, `Usage: ${result.note}.`);
			return 0;
		},
	};
}

export interface BoardCommandDeps {
	exec?: HerdrExec;
	now?: () => number;
}

/** `kalfa herdr board`: every agent session across the Herdr workspaces; `--clean` lists the finished workspaces, `--clean --yes` closes them. */
export function boardCommand(adapters: ReadonlyMap<string, Adapter>, deps: BoardCommandDeps = {}): Command {
	return {
		name: 'board',
		audience: 'person',
		summary: 'Every agent session in Herdr, with its Task and state',
		old: [{ name: 'board' }],
		usage: '[--clean [--yes]]',
		options: [
			['--clean', 'the workspaces whose Tasks are all closed'],
			['--yes', 'closes them, with the sessions in them'],
		],
		async run(args, io) {
			const { values } = parseCommandArgs(args, { clean: { type: 'boolean' }, yes: { type: 'boolean' } });
			if (values.yes && !values.clean) throw new UsageError('--yes goes with --clean');
			const exec = deps.exec ?? herdrCli;
			let snapshot: Snapshot;
			try {
				snapshot = readSnapshot(exec);
			} catch (error) {
				throw new KalfaError(`kalfa herdr board reads its sessions from Herdr, and herdr failed: ${errorText(error)}`);
			}
			const lookups = diskLookups(adapters, io.env, (deps.now ?? Date.now)(), loadProject(io.cwd));
			const finished = finishedWorkspaces(snapshot, lookups);
			if (values.clean) say(io, ...cleanWorkspaces(exec, snapshot, finished, values.yes === true));
			else printList(io, boardList(snapshot, lookups, finished));
			return 0;
		},
	};
}

export interface SpaceCommandDeps {
	exec?: HerdrExec;
	git?: GitRun;
	/** The form's questions; the terminal's when absent. */
	prompter?: Prompter;
}

/** The answer @inquirer/prompts gives when the Operator presses Ctrl+C. */
const cancelled = (error: unknown) => error instanceof Error && error.name === 'ExitPromptError';

/** The exit code of a form the Operator cancelled (as for SIGINT), so a popup closes at once. */
export const CANCEL_EXIT = 130;

/** `--model <model>` (every agent tab) and `--model <tab>=<model>` (one tab, by its label or Adapter). */
export function parseModels(values: readonly string[] | undefined): ModelChoice | undefined {
	if (!values?.length) return undefined;
	const choice: { all?: string; tabs: Record<string, string> } = { tabs: {} };
	for (const value of values) {
		const at = value.indexOf('=');
		if (at < 0) {
			if (choice.all) throw new UsageError(`two models for every agent tab: ${choice.all} and ${value}`);
			choice.all = value;
			continue;
		}
		const [tab, model] = [value.slice(0, at).trim(), value.slice(at + 1).trim()];
		if (!tab || !model) throw new UsageError(`--model ${value}: give <tab>=<model> or <model>`);
		choice.tabs[tab] = model;
	}
	return choice;
}

/** `--prompt "<text>"` or `--no-prompt`; neither keeps the default. */
function parseFirstPrompt(text: string | undefined, none: boolean | undefined): FirstPrompt {
	if (none && text !== undefined) throw new UsageError('--prompt and --no-prompt exclude each other');
	if (none) return 'none';
	if (text === undefined) return 'default';
	if (!text.trim()) throw new UsageError('--prompt needs text; --no-prompt starts the agent with no prompt');
	return { text };
}

/** The harness this command runs in, if any. */
export const currentHarness = (adapters: ReadonlyMap<string, Adapter>, env: NodeJS.ProcessEnv) => [...adapters.values()].find((a) => a.detect(env))?.name;

/** `kalfa herdr space open <repo>`: the repository's Workspace from a Preset; with `--task`, a worktree, a branch and a Task Record. `kalfa herdr space new`: the same, from a form. */
export function spaceCommand(adapters: ReadonlyMap<string, Adapter>, deps: SpaceCommandDeps = {}): CommandGroup {
	const contextOf = (io: Io): SpaceContext => {
		const project = loadProject(io.cwd);
		const settings = spaceSettings(loadSettings(io.env), project);
		return { settings, adapters, harness: currentHarness(adapters, io.env), exec: deps.exec ?? herdrCli, git: deps.git ?? gitRun, env: io.env, place: placeOfProject(io.env, project) };
	};
	const fromForm: Command = {
		name: 'new',
		audience: 'person',
		summary: 'Open a Task or a Workspace, through a form',
		usage: '[--mode new|open] [--hold-on-error]',
		about: 'It asks for each value of kalfa herdr space open with a default, shows that command, and opens the space after a yes.',
		options: [
			['--mode', 'new: a new Task; open: an open Task or the Workspace; without it the form asks'],
			['--hold-on-error', 'an error waits for Enter, for a popup'],
		],
		run: async (args, io) => spaceForm(args, io, contextOf(io), deps.prompter),
	};
	const popup: Command = {
		name: 'popup',
		audience: 'program',
		summary: 'Open the form in a popup of Herdr',
		usage: `<${PLUGIN_PANES.join('|')}>`,
		about: 'The action of the Herdr plugin: it opens that popup pane in the folder of the Workspace.',
		async run(args, io) {
			const [pane, ...extra] = args;
			if (!pane || extra.length) throw new UsageError(`kalfa herdr space popup takes one pane: ${PLUGIN_PANES.join(' or ')}`);
			say(io, openPopup(deps.exec ?? herdrCli, io.env, io.cwd, pane));
			return 0;
		},
	};
	const open: Command = {
		name: 'open',
		audience: 'person',
		summary: 'Open the Workspace of a repository, or of a Task',
		usage: [
			'<repo> [--preset <name>] [--model [<tab>=]<model>]… [--prompt "<text>" | --no-prompt]',
			'<repo> --task <branch> ["<goal>" --done-when "<finish line>" [--plan <path>] [--base <ref>]] [--preset <name>] [--model …] [--prompt … | --no-prompt]',
		],
		options: [
			['<repo>', 'a path, or a bare name that is looked up in settings.herdr.space-dirs; an open Workspace is only focused, unless --preset is given'],
			['--task', 'a worktree in <repo>.worktrees/<task> next to the repository; a new Task needs its goal and --done-when'],
			['--base', "the start of a new branch; origin's default branch when not given"],
			['--model', '<model> for every agent tab, <tab>=<model> for the tab with that label, or that Adapter where it has no label'],
			['--prompt', 'the first agent tab starts on this text; when not given, on the successor prompt for a Task, else on none'],
			['--no-prompt', 'the first agent tab starts on no prompt'],
		],
		async run(args, io) {
			const context = contextOf(io);
			const { values, positionals } = parseCommandArgs(
				args,
				{
					preset: { type: 'string' },
					task: { type: 'string' },
					'done-when': { type: 'string' },
					plan: { type: 'string' },
					base: { type: 'string' },
					model: { type: 'string', multiple: true },
					prompt: { type: 'string' },
					'no-prompt': { type: 'boolean' },
				},
				true,
			);
			const [repo, ...goalWords] = positionals;
			if (!repo) throw new UsageError('name the repository: a path (. for this one) or a bare name from space-dirs');
			const goal = goalWords.join(' ').trim();
			const doneWhen = values['done-when']?.replace(/\s+/g, ' ').trim();
			if (!values.task && (goal || doneWhen || values.plan || values.base)) throw new UsageError('a goal, --done-when, --plan and --base go with --task');

			const request: SpaceRequest = {
				main: resolveRepo(repo, io.cwd, context.settings['space-dirs'], io.env),
				preset: values.preset,
				task: values.task ? { branch: values.task, goal: goal || undefined, doneWhen: doneWhen || undefined, plan: values.plan, base: values.base } : undefined,
				models: parseModels(values.model),
				firstPrompt: parseFirstPrompt(values.prompt, values['no-prompt']),
			};
			say(io, ...openSpace(request, context));
			return 0;
		},
	};
	return commandGroup({ name: 'space', old: 'space', commands: [fromForm, open, popup] });
}

/** `kalfa herdr space new`: the form's answers, the matching command, and the space after a yes. */
async function spaceForm(args: string[], io: Io, context: SpaceContext, given: Prompter | undefined): Promise<number> {
	const { values } = parseCommandArgs(args, { mode: { type: 'string' }, 'hold-on-error': { type: 'boolean' } });
	const start = values.mode;
	if (start !== undefined && !(FORM_STARTS as readonly string[]).includes(start)) throw new UsageError(`--mode ${start}: give ${FORM_STARTS.join(' or ')}`);
	if (!given && !(process.stdin.isTTY && process.stdout.isTTY)) throw new KalfaError('kalfa herdr space new asks questions and needs a terminal; use kalfa herdr space open with flags');
	const prompter = given ?? inquirerPrompter;
	try {
		const request = await askSpace(prompter, { settings: context.settings, harness: context.harness, git: context.git, cwd: io.cwd, env: io.env }, start as FormStart | undefined);
		const command = spaceOpenCommand(request, io.env);
		printText(io, `The same with flags:\n  ${command}`);
		if (!(await prompter.confirm('Open this space?', { default: true }))) {
			say(io, 'Nothing opened.');
			return 0;
		}
		say(io, ...openSpace(request, context));
		return 0;
	} catch (error) {
		if (cancelled(error)) {
			io.err('Cancelled; nothing opened.');
			return CANCEL_EXIT;
		}
		if (!values['hold-on-error']) throw error;
		// A popup closes when its command exits: any error stays until the Operator has read it.
		io.err(`kalfa herdr space: ${error instanceof Error ? error.message : String(error)}`);
		await prompter.input('Press Enter to close').catch(() => '');
		return 1;
	}
}
