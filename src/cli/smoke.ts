// `kalfa setup doctor --smoke`: the clean-state smoke. It installs this kalfa into a
// throw-away HOME, uses it on a throw-away repository the way an Operator and a
// harness would, then takes it away again and checks that nothing is left.
// Every kalfa call is a new process that runs the built files through the
// links, so the smoke proves the bundle and the shim, not the source. Nothing
// outside the smoke folder changes; on a failure the folder is kept for a look.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { KalfaError } from '../core/errors.ts';
import { homeLinePath, homeLockPath } from '../core/memory/home-lock.ts';
import { programsOnPath } from '../core/path-lookup.ts';
import { sleepSync } from '../core/sleep.ts';
import type { Io } from './io.ts';
import { JSON_SCHEMA } from './json.ts';
import { LINKED } from './commands/link.ts';
import { version } from './version.ts';

const SETTINGS = '.claude/settings.local.json';
const PLAN_TITLE = 'Smoke plan';
const PERSONAL_RULE = 'Smoke personal rule.';
const PROJECT_FACT = 'Smoke project fact.';
const PROJECT_RULE = 'Smoke project rule.';
const PERSONAL_RULES = '.claude/rules/kalfa-personal/always.md';
/** The instruction file an earlier kalfa wrote with the Personal layer's index; retired with ADR 0003, so nothing writes it. */
const RETIRED_INSTRUCTIONS = '.claude/rules/kalfa-memory.md';
/** The Memory home kalfa memory creates, the Operator's data: kalfa setup uninstall keeps it. */
const MEMORY_HOME = '.local/share/kalfa/memory';
/** Which repository has its Task Records there (src/core/task-store.ts). */
const TASK_PLACES = '.local/share/kalfa/task-places';
const FINDING = 'Smoke finding from the Task.';
const TURN_FACT = 'Smoke fact of a turn on the first machine.';
/** How long what runs in the background may take on a slow machine. */
const BACKGROUND_WAIT_MS = 20_000;
const REMEMBERED = 'Smoke remembered finding.';
const ROOT_HUB = 'Smoke map of the project layer.';
const GOAL = 'smoke goal';

/** The Operator's own settings: an approval and a hook that kalfa must keep. */
/** The session report's summary line (src/modules/core.ts), and the count of the planner. */
const SUMMARY = /^kalfa: (planner: \d+ (deferred items?|open Notes?)|memory: \d+ (rules?|index lines?)|\d+ open Plans?|Task \S+ open|\d+ (other )?open Tasks?|continuing Task)/;

const OPERATOR_SETTINGS = {
	permissions: { allow: ['Bash(git status)'] },
	hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'operator-own-hook' }] }] },
};

/** The Operator's own user settings: a hook of another tool, a status line and a key that kalfa setup install must keep. */
const USER_SETTINGS = '.claude/settings.json';
const OPERATOR_USER_SETTINGS = {
	model: 'smoke-model',
	statusLine: { type: 'command', command: 'operator-status-line --short' },
	hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'other-tool-hook' }] }] },
};

const HOME_FILES: Record<string, string> = {
	[USER_SETTINGS]: `${JSON.stringify(OPERATOR_USER_SETTINGS)}\n`,
	// The machine's own Modules: their approvals go into the user settings.
	'.config/kalfa/config.yaml': 'schema: 1\nmodules: [smoke]\nmodules-off: [agents, memory, sync]\n',
};

const SMOKE_MODULE: Record<string, string> = {
	'smoke/module.yaml': "schema: 1\ndescription: The smoke test's Module.\ncommands:\n  allow: ['smoke-check *']\n",
	'smoke/skills/smoke-skill/SKILL.md': '---\nname: smoke-skill\ndescription: The smoke test skill.\n---\nBody.\n',
	'smoke/rules/always.md': 'A rule from the smoke Module.\n',
};

/** The skills of the core Module planner, which no list names. */
const CORE_SKILLS = ['defer', 'kalfa-status', 'where-was-i'];

const REPO_FILES: Record<string, string> = {
	'.gitignore': '.claude/\n',
	'AGENTS.md': '# Agents\n',
	'CLAUDE.md': 'Claude-only line.\n',
	'docs/plan.md': `---\ntype: plan\ntitle: ${PLAN_TITLE}\nstatus: active\n---\n- [ ] the first step\n`,
	[SETTINGS]: `${JSON.stringify(OPERATOR_SETTINGS)}\n`,
};

/** What booster reads of kalfa, each with the list its document has, and how long booster waits for one. */
const HOST_READS: Record<string, string> = {
	'task list': 'tasks',
	'plan list --all': 'plans',
	'defer list --layer project': 'items',
	'defer list --layer personal': 'items',
	'agent list': 'agents',
	'request list --all': 'requests',
};
const HOST_WAIT_MS = 10_000;

/** A program in booster's place, inside an app as on macOS, where it has to be started from: it writes down its arguments, knows the Projects of the file beside it, has no live session and starts each new one. */
const HOST_PROGRAM = `#!/bin/sh
case $0 in *.app/Contents/MacOS/booster) ;; *) echo "started as $0, not from its app" >&2; exit 1 ;; esac
here=\${0%/*}
{ printf '%s\\t' "$@"; echo; } >> "$here/calls"
case "$1 $2" in
'list -json') echo '[]' ;;
'project list') cat "$here/projects.json" ;;
'new -kind') echo started ;;
esac
`;

interface World {
	packageRoot: string;
	root: string;
	home: string;
	bin: string;
	repo: string;
	env: NodeJS.ProcessEnv;
	/** HOME's files before kalfa ran. */
	homeBefore?: Map<string, string>;
	/** The repository's files right after `kalfa setup init`, outside `.git/` and `.kalfa/`. */
	afterInit?: Map<string, string>;
}

class SmokeFailure extends Error {}

function expect(ok: unknown, what: string): asserts ok {
	if (!ok) throw new SmokeFailure(what);
}

function writeFiles(dir: string, files: Record<string, string>): void {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
}

/** Path → sha256 of every file under `dir` (a folder counts too), without the top-level entries in `skip`. */
function snapshot(dir: string, skip: string[] = []): Map<string, string> {
	const files = new Map<string, string>();
	const walk = (at: string) => {
		for (const entry of readdirSync(at, { withFileTypes: true })) {
			const path = join(at, entry.name);
			if (skip.includes(relative(dir, path))) continue;
			if (entry.isDirectory()) {
				files.set(relative(dir, path), 'folder');
				walk(path);
			} else files.set(relative(dir, path), createHash('sha256').update(readFileSync(path)).digest('hex'));
		}
	};
	walk(dir);
	return files;
}

function differences(before: Map<string, string>, after: Map<string, string>): string[] {
	const paths = new Set([...before.keys(), ...after.keys()]);
	return [...paths].sort().filter((path) => before.get(path) !== after.get(path)).map((path) => (!after.has(path) ? `${path} is gone` : !before.has(path) ? `${path} is new` : `${path} changed`));
}

interface Ran {
	status: number | null;
	stdout: string;
	stderr: string;
}

function exec(world: World, command: string, args: string[], options: { cwd?: string; input?: string; env?: NodeJS.ProcessEnv } = {}): Ran {
	const out = spawnSync(command, args, { cwd: options.cwd ?? world.repo, input: options.input ?? '', env: { ...world.env, ...options.env }, encoding: 'utf8' });
	if (out.error) throw new SmokeFailure(`${command} did not start: ${out.error.message}`);
	return { status: out.status, stdout: out.stdout, stderr: out.stderr };
}

/** Runs the linked `kalfa` from PATH and expects success; returns its stdout. */
function kalfa(world: World, args: string[], cwd?: string): string {
	const out = exec(world, 'kalfa', args, { cwd });
	expect(out.status === 0, `kalfa ${args.join(' ')} exited ${out.status}: ${out.stderr.trim()}`);
	return out.stdout;
}

/** What `kalfa setup doctor` says, without its columns and line ends. */
const doctor = (world: World, cwd?: string): string => kalfa(world, ['setup', 'doctor'], cwd).replace(/\s+/g, ' ');

const read = (world: World, path: string) => readFileSync(join(world.repo, path), 'utf8');
const userSettings = (world: World) => JSON.parse(readFileSync(join(world.home, USER_SETTINGS), 'utf8'));

/** Writes kalfa.yaml with `change` in it. */
function changeProject(world: World, change: Record<string, unknown>): void {
	writeFileSync(join(world.repo, 'kalfa.yaml'), stringify({ ...parse(read(world, 'kalfa.yaml')), ...change }));
	passSecond(world);
}

/** Waits for the second after the one kalfa.yaml was written in: the shim of bash 3.2 sees an event table as newer only from then on, and starts Node until it is. */
function passSecond(world: World): void {
	const written = Math.floor(statSync(join(world.repo, 'kalfa.yaml')).mtimeMs / 1000);
	sleepSync(Math.max(0, (written + 1) * 1000 - Date.now()));
}

/** The programs a hook needs on its PATH, with no Node among them: what a harness has that an app started, not a shell. */
function appPath(world: World): string {
	const dir = join(world.root, 'app-path');
	mkdirSync(dir);
	for (const program of ['bash', 'sh', 'cat', 'readlink', 'git']) {
		const [real] = programsOnPath(world.env, program);
		expect(real, `${program} is not on PATH`);
		writeFileSync(join(dir, program), `#!/bin/sh\nexec "${real}" "$@"\n`);
		chmodSync(join(dir, program), 0o755);
	}
	return dir;
}

/** The command kalfa setup install wrote for `hook`. */
function installedHook(world: World, hook: string): string {
	const groups: Array<{ hooks: Array<{ command: string }> }> = userSettings(world).hooks?.[hook] ?? [];
	const command = groups.flatMap((group) => group.hooks.map((h) => h.command)).find((c) => c.includes('kalfa-hook'));
	expect(command, `kalfa setup install wrote no ${hook} hook`);
	return command;
}

/** booster as a session finds it: a script on PATH that starts the program in the app. Returns the folder of the script and that of the program. */
function fakeHost(world: World, projects: Record<string, string>): { path: string; app: string } {
	const path = join(world.root, 'host-path');
	const app = join(world.root, 'booster.app', 'Contents', 'MacOS');
	writeFiles(app, { booster: HOST_PROGRAM, 'projects.json': JSON.stringify({ projects: Object.entries(projects).map(([name, dir]) => ({ name, dir })) }) });
	writeFiles(path, { booster: `#!/bin/sh\nexec "${join(app, 'booster')}" "$@"\n` });
	for (const dir of [path, app]) chmodSync(join(dir, 'booster'), 0o755);
	return { path, app };
}

/** The session report without the memory Module's recall block: its search hits may name any record, a rule record too. */
function withoutRecall(context: string): string {
	return context.split('\n\nRecall for ')[0]!;
}

function hookPayload(world: World, hook: string, extra: Record<string, unknown>): string {
	return JSON.stringify({ session_id: '00000000-0000-4000-8000-000000000000', transcript_path: join(world.home, 'transcript.jsonl'), cwd: world.repo, hook_event_name: hook, ...extra });
}

const steps: Array<{ name: string; run: (world: World) => void }> = [
	{
		name: 'install: kalfa setup link puts kalfa and kalfa-hook on PATH',
		run(world) {
			const linked = exec(world, process.execPath, [join(world.packageRoot, 'dist', LINKED.kalfa), 'link'], { cwd: world.home });
			expect(linked.status === 0, `kalfa setup link exited ${linked.status}: ${linked.stderr.trim()}`);
			expect(kalfa(world, ['--version'], world.home).trim() === version, 'kalfa on PATH is not this version');
			expect(doctor(world, world.home).includes(`install linked to this checkout (${join(world.bin, 'kalfa')})`), 'kalfa setup doctor does not see the link');
		},
	},
	{
		name: "install: kalfa setup install writes its hooks, the status-line tap and the approvals next to the Operator's own",
		run(world) {
			kalfa(world, ['setup', 'install'], world.home);
			const settings = userSettings(world);
			expect(settings.model === OPERATOR_USER_SETTINGS.model, 'the Operator key is not kept');
			expect(settings.hooks.SessionStart[0].hooks[0].command === 'other-tool-hook', "the other tool's hook is not kept first");
			for (const hook of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse']) installedHook(world, hook);
			expect(/status-tap operator-status-line --short$/.test(settings.statusLine.command), `the status line is ${settings.statusLine.command}`);
			const allowed: string[] = settings.permissions?.allow ?? [];
			expect(allowed.includes('Bash(smoke-check *)') && allowed.includes('Bash(kalfa defer list*)'), `the user approvals are ${JSON.stringify(settings.permissions)}`);
			expect(kalfa(world, ['setup', 'install'], world.home).includes('nothing to change'), 'a second kalfa setup install changed something');
		},
	},
	{
		name: 'a Task Record goes into the Memory home and leaves the repository as it is',
		run(world) {
			const before = snapshot(world.repo, ['.git']);
			const out = kalfa(world, ['planner', 'task', 'start', GOAL, '--done-when', 'it works']);
			const changed = differences(before, snapshot(world.repo, ['.git']));
			expect(!changed.length, `kalfa planner task start changed the repository: ${changed.join(', ')}`);
			expect(kalfa(world, ['planner', 'task', 'list']).includes(GOAL), `the Task is not in the list after: ${out.trim()}`);
		},
	},
	{
		name: 'init writes kalfa.yaml, the .kalfa/ ignore and the AGENTS.md import',
		run(world) {
			kalfa(world, ['setup', 'init', '--module', 'smoke']);
			expect(isDeepStrictEqual(parse(read(world, 'kalfa.yaml')), { schema: 1, modules: ['smoke'], plans: ['docs/**/*.md'] }), 'kalfa.yaml is not as expected');
			expect(read(world, '.gitignore').split('\n').includes('.kalfa/'), '.gitignore does not ignore .kalfa/');
			expect(read(world, 'CLAUDE.md').startsWith('@AGENTS.md\n'), 'CLAUDE.md does not import AGENTS.md');
			world.afterInit = snapshot(world.repo, ['.git', '.kalfa']);
			passSecond(world);
		},
	},
	{
		name: "build writes the Module's files and keeps the Operator's settings",
		run(world) {
			kalfa(world, ['setup', 'build']);
			for (const skill of ['smoke-skill', ...CORE_SKILLS]) expect(existsSync(join(world.repo, '.claude/skills', skill, 'SKILL.md')), `the skill ${skill} is not written`);
			expect(existsSync(join(world.repo, '.claude/rules/kalfa-smoke-always.md')), 'the rule is not written');
			const settings = JSON.parse(read(world, SETTINGS));
			expect(isDeepStrictEqual(settings.hooks, OPERATOR_SETTINGS.hooks), "the Operator's hook is not kept");
			const allowed: string[] = settings.permissions?.allow ?? [];
			expect(['Bash(git status)', 'Bash(smoke-check *)', 'Bash(kalfa defer list*)'].every((entry) => allowed.includes(entry)), `the approvals are ${JSON.stringify(settings.permissions)}`);
			expect(doctor(world).includes('build up to date'), 'kalfa setup doctor does not see the build as up to date');
		},
	},
	{
		name: 'hooks fire through kalfa-hook, and the fast path skips Node',
		run(world) {
			// The command that kalfa setup install wrote, run the way the harness runs it.
			const start = exec(world, 'sh', ['-c', installedHook(world, 'SessionStart')], { input: hookPayload(world, 'SessionStart', { source: 'startup' }) });
			expect(start.status === 0, `session.start exited ${start.status}: ${start.stderr.trim()}`);
			const output = JSON.parse(start.stdout || '{}');
			// The one-line summary for the Operator is expected; any other notice is a fault.
			const faults = String(output.systemMessage ?? '').split('\n').filter((line) => line && !SUMMARY.test(line));
			expect(!faults.length, `session.start gave a notice: ${faults.join(' / ')}`);
			const context = String(output.hookSpecificOutput?.additionalContext ?? '');
			expect(context.includes(PLAN_TITLE) && context.includes(GOAL), 'the session report does not name the Plan and the Task');
			expect(existsSync(join(world.repo, '.kalfa/events')), 'session.start did not write the event table');
			// No Module handles command.before, so the shim must answer without Node.
			const noNode = { KALFA_NODE: join(world.root, 'no-node') };
			const before = exec(world, 'kalfa-hook', ['claude', 'command.before'], { input: hookPayload(world, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }), env: noNode });
			expect(before.status === 0 && before.stdout === '', `command.before started Node (exit ${before.status}: ${before.stderr.trim()})`);
		},
	},
	{
		name: 'a hook whose PATH has no Node, as in a harness that an app started, runs the Node that kalfa setup install recorded',
		run(world) {
			const start = exec(world, '/bin/sh', ['-c', installedHook(world, 'SessionStart')], { input: hookPayload(world, 'SessionStart', { source: 'startup' }), env: { PATH: appPath(world) } });
			expect(start.status === 0 && start.stdout.includes(PLAN_TITLE), `session.start gave no session report (exit ${start.status}): ${start.stderr.trim()}`);
			expect(/hook programs Node: \S+ \(used when the PATH of a hook has none\)/.test(doctor(world)), 'kalfa setup doctor does not name the recorded Node');
		},
	},
	{
		name: 'memory: the memory Module turns on; kalfa memory writes records in the Memory home and refuses a rule; session.start holds the Personal and the project layer, and no instruction file is written',
		run(world) {
			const off = exec(world, 'kalfa', ['memory', 'list']);
			expect(off.status === 1 && off.stderr.includes('the Module memory is off here'), `kalfa memory ran with the memory Module off (exit ${off.status}): ${off.stderr.trim()}`);
			cpSync(join(world.packageRoot, 'modules', 'memory'), join(world.root, 'modules', 'memory'), { recursive: true });
			changeProject(world, { modules: [...parse(read(world, 'kalfa.yaml')).modules, 'memory'] });
			kalfa(world, ['setup', 'build']);
			const home = join(world.home, MEMORY_HOME);
			// A rule record as an older kalfa wrote it: no write makes one now (ADR 0003), and the rules step migrates it.
			writeFiles(home, { 'personal/smoke-personal-rule.md': `---\nschema: 1\ntype: rule\nstatus: active\nsummary: ${PERSONAL_RULE}\ncreated: 2026-11-01\nconfirmed: 2026-11-01\n---\n` });
			const refused = exec(world, 'kalfa', ['memory', 'add', '--type', 'rule', '--layer', 'personal', '--summary', 'Another rule.']);
			expect(refused.status !== 0 && refused.stderr.includes('kalfa rules add'), `kalfa memory add --type rule was not refused with where a rule goes (exit ${refused.status}): ${refused.stderr.trim()}`);
			kalfa(world, ['memory', 'add', '--type', 'fact', '--layer', 'project', '--summary', PROJECT_FACT]);
			// The smoke repository has no origin, so its layer is keyed by the folder name.
			expect(existsSync(join(home, 'projects', 'local', 'repo', 'smoke-project-fact.md')), 'the project record is not keyed local/repo');
			const log = exec(world, 'git', ['log', '-2', '--format=%s'], { cwd: home });
			expect(log.status === 0 && log.stdout.trim() === 'add fact smoke-project-fact (local/repo)\nhand edits', `the Memory home does not hold the hand edit and the write as two commits: ${log.stdout.trim()}`);
			kalfa(world, ['memory', 'confirm', 'smoke-personal-rule', 'read back in the smoke']);
			expect(kalfa(world, ['memory', 'show', 'smoke-personal-rule']).includes('confirm smoke-personal-rule: read back in the smoke'), 'show does not list the proof of the confirm');
			const start = exec(world, 'sh', ['-c', installedHook(world, 'SessionStart')], { input: hookPayload(world, 'SessionStart', { source: 'startup' }) });
			expect(start.status === 0, `session.start exited ${start.status}: ${start.stderr.trim()}`);
			const output = JSON.parse(start.stdout || '{}');
			const context = withoutRecall(String(output.hookSpecificOutput?.additionalContext ?? ''));
			expect(!existsSync(join(world.home, RETIRED_INSTRUCTIONS)), 'install or a kalfa memory write made the retired instruction file');
			expect(context.includes(PERSONAL_RULE) && context.includes(`[fact] ${PROJECT_FACT}`), 'session.start does not hold the Personal layer and the project layer');
			expect(String(output.systemMessage ?? '').includes('memory: 1 rule, 1 index line'), `the summary does not count the records: ${output.systemMessage}`);
		},
	},
	{
		name: 'rules: migrate moves the rule record into its Rule pack, kalfa rules and build write the Instruction files, session.start injects no rule',
		run(world) {
			expect(kalfa(world, ['rules', 'migrate']).includes('Personal rules written for claude'), 'migrate did not write the personal rule files');
			const personal = join(world.home, PERSONAL_RULES);
			expect(existsSync(personal) && readFileSync(personal, 'utf8').includes(PERSONAL_RULE), 'the personal rule file does not hold the moved rule');
			expect(!existsSync(join(world.home, RETIRED_INSTRUCTIONS)), 'kalfa rules migrate made the retired instruction file');
			kalfa(world, ['rules', 'add', '--layer', 'project', '--summary', PROJECT_RULE, '--path', 'src/**', '--id', 'smoke-project-rule']);
			const scoped = join(world.repo, '.claude', 'rules', 'kalfa-project', 'paths', 'smoke-project-rule.md');
			expect(existsSync(scoped) && readFileSync(scoped, 'utf8').startsWith('---\npaths:\n  - src/**\n---\n'), 'kalfa rules add did not build the path-scoped rule file');
			const start = exec(world, 'sh', ['-c', installedHook(world, 'SessionStart')], { input: hookPayload(world, 'SessionStart', { source: 'startup' }) });
			expect(start.status === 0, `session.start exited ${start.status}: ${start.stderr.trim()}`);
			const context = withoutRecall(String(JSON.parse(start.stdout || '{}').hookSpecificOutput?.additionalContext ?? ''));
			expect(!context.includes(PERSONAL_RULE) && !context.includes(PROJECT_RULE), 'session.start injects a rule that loads from its file');
			kalfa(world, ['rules', 'remove', 'smoke-project-rule', 'the smoke is done with it']);
			expect(!existsSync(scoped), 'kalfa rules remove left the rule file');
		},
	},
	{
		name: 'memory Module: Task close gives the Cleanup of the Remember finding, its record is written and the Task marked reconciled, search finds it, a Root Hub loads in place of the index lines, the first prompt recalls once, the shadow log holds each prompt\'s hits',
		run(world) {
			const parts = `**Done:** smoke work.\n\n**Remember:**\n- ${FINDING}\n\n**Next:** nothing.`;
			const section = exec(world, 'kalfa', ['planner', 'section', 'close', 'Smoke section'], { input: parts });
			expect(section.status === 0, `kalfa planner section close exited ${section.status}: ${section.stderr.trim()}`);
			const refused = exec(world, 'kalfa', ['planner', 'task', 'close']);
			expect(refused.status === 1 && refused.stderr.includes('Done when: it works'), `task close without an answer to the Done when line was not refused: ${refused.stderr.trim()}`);
			const ran = exec(world, 'kalfa', ['planner', 'task', 'close'], { input: '**Done when:** holds — the smoke ran.\n' });
			expect(ran.status === 0, `kalfa planner task close exited ${ran.status}: ${ran.stderr.trim()}`);
			const close = ran.stdout;
			const task = /`kalfa planner task reconciled --task (\S+)`/.exec(close)?.[1];
			expect(close.includes('Cleanup of Task') && close.includes(`: ${FINDING}`) && task !== undefined, `task close does not give the Cleanup of the finding: ${close.trim()}`);
			const home = join(world.home, MEMORY_HOME);
			const records = readdirSync(join(home, 'projects', 'local', 'repo', 'tasks'));
			expect(records.length === 1, `the Task Record is not in its project's layer: ${records.join(', ')}`);
			kalfa(world, ['memory', 'add', '--type', 'fact', '--layer', 'project', '--summary', REMEMBERED, '--source', `Task ${task}`]);
			kalfa(world, ['planner', 'task', 'reconciled', '--task', task!]);
			expect(/\nreconciled: \d{4}-\d{2}-\d{2}\n/.test(kalfa(world, ['planner', 'task', 'show', '--task', task!])), 'kalfa planner task reconciled did not mark the record');
			expect(kalfa(world, ['memory', 'search', 'remembered finding']).includes(REMEMBERED), 'search does not find the remembered record');
			expect(kalfa(world, ['memory', 'lint']).trim() === 'no findings', 'the lint has findings on fresh records');
			kalfa(world, ['memory', 'add', '--type', 'hub', '--layer', 'project', '--id', 'root', '--summary', ROOT_HUB]);
			const start = exec(world, 'sh', ['-c', installedHook(world, 'SessionStart')], { input: hookPayload(world, 'SessionStart', { source: 'startup' }) });
			expect(start.status === 0, `session.start exited ${start.status}: ${start.stderr.trim()}`);
			const context = String(JSON.parse(start.stdout || '{}').hookSpecificOutput?.additionalContext ?? '');
			expect(context.includes(`Root Hub of the Project layer (local/repo);`) && context.includes(ROOT_HUB), 'session.start does not load the project Root Hub');
			expect(!context.includes(`[fact] ${PROJECT_FACT}`), 'session.start still loads the index lines of a layer with a Root Hub');
			// The session's wake starts Node for its first prompt alone.
			const prompt = (env?: NodeJS.ProcessEnv) =>
				exec(world, 'sh', ['-c', installedHook(world, 'UserPromptSubmit')], { input: hookPayload(world, 'UserPromptSubmit', { prompt: 'where is the remembered finding' }), ...(env && { env }) });
			const first = prompt();
			const recall = String(JSON.parse(first.stdout || '{}').hookSpecificOutput?.additionalContext ?? '');
			expect(first.status === 0 && recall.startsWith('Recall for this prompt') && recall.includes(REMEMBERED), `the first prompt does not recall the remembered record (exit ${first.status}): ${recall || first.stderr.trim()}`);
			const next = prompt({ KALFA_NODE: join(world.root, 'no-node') });
			expect(next.status === 0 && next.stdout === '', `the second prompt started Node (exit ${next.status}: ${next.stderr.trim()})`);
			// The shadow log: the first prompt writes the event table again, the
			// second starts Node through its filter; neither injects anything.
			changeProject(world, { settings: { memory: { 'shadow-log': true } } });
			for (const run of [prompt(), prompt()]) expect(run.status === 0 && run.stdout === '', `a prompt with the shadow log on injected or failed (exit ${run.status}): ${run.stdout || run.stderr.trim()}`);
			const shadow = join(world.home, '.cache', 'kalfa', 'memory-shadow');
			const lines = existsSync(shadow) ? readdirSync(shadow).flatMap((file) => readFileSync(join(shadow, file), 'utf8').trimEnd().split('\n')) : [];
			const logged = lines.map((line) => JSON.parse(line) as { first: boolean; hits: { record?: string }[] });
			expect(logged.length === 2 && logged.every((l) => !l.first && l.hits.some((h) => h.record?.endsWith('/smoke-remembered-finding'))), `the shadow log does not hold the two prompts' hits: ${lines.join('\n')}`);
			const short = exec(world, 'sh', ['-c', installedHook(world, 'UserPromptSubmit')], { input: hookPayload(world, 'UserPromptSubmit', { prompt: 'go on' }), env: { KALFA_NODE: join(world.root, 'no-node') } });
			expect(short.status === 0 && short.stdout === '', `a prompt of two words started Node with the shadow log on (exit ${short.status}: ${short.stderr.trim()})`);
		},
	},
	{
		name: 'a session host such as booster: kalfa answers each of its reads in time with one JSON document and nothing else, finds it by the script on PATH, and names the folder of a worker as git does',
		run(world) {
			cpSync(join(world.packageRoot, 'modules', 'agents'), join(world.root, 'modules', 'agents'), { recursive: true });
			changeProject(world, { modules: [...parse(read(world, 'kalfa.yaml')).modules, 'agents'] });
			const home = join(world.home, MEMORY_HOME);
			writeFiles(home, { 'agents.yaml': stringify({ schema: 1, agents: { smoke: { store: 'local/repo' }, other: { store: 'local/other' } } }) });
			// The host's list has the repository by a name that is not the one on disk.
			symlinkSync(world.root, join(world.root, 'link'));
			const host = fakeHost(world, { repo: join(world.root, 'link', 'repo'), other: join(world.root, 'other') });
			const session = (role: string) => ({ PATH: [host.path, world.env.PATH].join(delimiter), BOOSTER_SESSION_ID: 'smoke', BOOSTER_SOCKET: join(world.root, 'socket'), KALFA_AGENT: 'smoke', KALFA_AGENT_ROLE: role });
			const inSession = (args: string[], input = '') => {
				const out = exec(world, 'kalfa', args, { input, env: session('main') });
				expect(out.status === 0, `kalfa ${args.join(' ')} exited ${out.status}: ${out.stderr.trim()}`);
				return out.stdout;
			};

			expect(inSession(['agents', 'request', 'new', '--to', 'other', '--summary', 'Smoke request'], 'What and why.').includes('started request session started of Agent other'), 'kalfa agents request new started no session in the host');
			const thread = join(home, 'requests', 'smoke-request.yaml');
			writeFileSync(thread, readFileSync(thread, 'utf8').replace(/^nudged: .*$/m, 'nudged: 2026-12-01T00:00:00.000Z'));
			expect(inSession(['request', 'nudge']).startsWith('smoke-request: started request session'), 'kalfa agents request nudge did not reach the host');

			for (const [command, list] of Object.entries(HOST_READS)) {
				const start = Date.now();
				const out = inSession([...command.split(' '), '--json']);
				expect(Date.now() - start < HOST_WAIT_MS, `kalfa ${command} --json took ${Date.now() - start} ms`);
				expect(out.indexOf('\n') === out.length - 1, `kalfa ${command} --json printed more than one line`);
				const document = JSON.parse(out);
				expect(document.schema === JSON_SCHEMA && Array.isArray(document[list]), `kalfa ${command} --json has no ${list} of schema ${JSON_SCHEMA}`);
			}

			for (const args of [['add', '.'], ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '-q', '-m', 'smoke']]) {
				const git = exec(world, 'git', args);
				expect(git.status === 0, `git ${args.join(' ')} failed: ${git.stderr.trim()}`);
			}
			inSession(['agents', 'worker', '--branch', 'feat/smoke', 'Smoke work', '--done-when', 'it works']);
			const calls = readFileSync(join(host.app, 'calls'), 'utf8').split('\n').map((line) => line.split('\t'));
			const start = calls.find((args) => args.includes('worker')) ?? [];
			const dir = start[start.indexOf('-dir') + 1] ?? '';
			expect(existsSync(dir) && realpathSync.native(dir) === dir, `the worker's folder is not named as on disk: ${dir}`);
			expect(exec(world, 'git', ['worktree', 'list', '--porcelain']).stdout.split('\n').includes(`worktree ${dir}`), `git does not list the worker's folder as ${dir}`);

			const started = exec(world, '/bin/sh', ['-c', installedHook(world, 'SessionStart')], { cwd: dir, input: hookPayload(world, 'SessionStart', { source: 'startup', cwd: dir }), env: session('worker') });
			const context = String(JSON.parse(started.stdout || '{}').hookSpecificOutput?.additionalContext ?? '');
			expect(started.status === 0 && context.includes('This session: Agent smoke ') && context.includes('worker session'), `the session start does not name the Agent and the role of the session (exit ${started.status}): ${started.stderr.trim()}`);
		},
	},
	{
		name: 'sync: a machine starts a Shared home on a remote, with the code that only these commands load, and a second one takes it from there; the end of a turn sends what it wrote, and the next session start on the other one has it',
		run(world) {
			cpSync(join(world.packageRoot, 'modules', 'sync'), join(world.root, 'modules', 'sync'), { recursive: true });
			const remote = join(world.root, 'remote.git');
			const made = exec(world, 'git', ['init', '-q', '--bare', remote]);
			expect(made.status === 0, `git init --bare failed: ${made.stderr.trim()}`);
			// Machines of their own, since the smoke's own one has to be clean at the end.
			const homeOf = (name: string) => join(world.root, name);
			const config = (name: string) => join(homeOf(name), '.config/kalfa/config.yaml');
			const machine = (name: string) => {
				writeFiles(homeOf(name), { '.config/kalfa/config.yaml': 'schema: 1\nmodules: []\n' });
				return (...args: string[]) => {
					const out = exec(world, 'kalfa', args, { env: { HOME: homeOf(name) } });
					expect(out.status === 0, `kalfa ${args.join(' ')} on ${name} exited ${out.status}: ${out.stderr.trim()}`);
					return out.stdout;
				};
			};
			/** The hook of `event` on a machine, as the harness runs it. */
			const hook = (name: string, event: string, extra: Record<string, unknown>) => {
				const out = exec(world, 'kalfa-hook', ['claude', event], { env: { HOME: homeOf(name) }, input: hookPayload(world, event === 'turn.end' ? 'Stop' : 'SessionStart', extra) });
				expect(out.status === 0, `${event} on ${name} exited ${out.status}: ${out.stderr.trim()}`);
				return out;
			};
			const init = ['sync', 'init', '--remote', remote, '--share', 'local/*', '--yes'];
			const [first, second] = [machine('first-machine'), machine('second-machine')];
			first('memory', 'add', '--type', 'fact', '--layer', 'project', '--summary', PROJECT_FACT);
			expect(first(...init).includes('1 commit went to the remote'), 'the first machine sent nothing');
			second(...init);
			for (const name of ['first-machine', 'second-machine']) {
				const settings = parse(readFileSync(config(name), 'utf8'));
				// No process of the smoke waits for idle minutes when it is over.
				settings.settings.sync['idle-minutes'] = 0;
				writeFileSync(config(name), stringify(settings));
			}
			expect(second('memory', 'list').includes(PROJECT_FACT), 'the second machine does not have the record of the first');
			second('memory', 'confirm', 'smoke-project-fact', 'seen on the second machine');
			second('sync', 'now');
			first('sync', 'now');
			expect(first('memory', 'show', 'smoke-project-fact').includes('seen on the second machine'), 'what the second machine wrote did not come to the first');

			hook('first-machine', 'session.start', { source: 'startup' });
			first('memory', 'add', '--type', 'fact', '--layer', 'project', '--summary', TURN_FACT);
			const tip = () => exec(world, 'git', ['--git-dir', remote, 'rev-parse', 'memory']).stdout;
			const before = tip();
			const { stdout, stderr } = hook('first-machine', 'turn.end', { stop_hook_active: false });
			expect(stdout === '' && stderr === '', `the end of a turn said something to the harness: ${stdout}${stderr}`);
			for (const end = Date.now() + BACKGROUND_WAIT_MS; tip() === before && Date.now() < end; ) sleepSync(100);
			expect(tip() !== before, `the end of a turn sent nothing in ${BACKGROUND_WAIT_MS / 1000} s`);
			// Its last sync was moments ago, and a session start does not ask again so soon.
			const state = join(homeOf('second-machine'), '.local/share/kalfa/memory-shared.sync/state.json');
			writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), tried: '2026-12-01T00:00:00.000Z' }));
			const report = String(JSON.parse(hook('second-machine', 'session.start', { source: 'startup' }).stdout || '{}').hookSpecificOutput?.additionalContext ?? '');
			expect(report.includes(TURN_FACT) && report.includes('Shared home: last synced'), 'the session start of the second machine does not have what the turn on the first one wrote');
			expect(/unfinished code/i.test(second('sync', 'pickup')), 'kalfa sync pickup does not say what the other machine has');
		},
	},
	{
		name: 'uninstall: no Modules, kalfa setup uninstall, then kalfa setup unlink, leave nothing behind',
		run(world) {
			changeProject(world, { modules: [] });
			// No list turns a core Module off, so its folder goes, as when the package is no more.
			rmSync(join(world.root, 'modules', 'planner'), { recursive: true });
			kalfa(world, ['setup', 'build']);
			// kalfa rewrites the settings file with its own JSON layout; compare its content.
			expect(isDeepStrictEqual(JSON.parse(read(world, SETTINGS)), OPERATOR_SETTINGS), "the settings file is not the Operator's own again");
			const left = differences(world.afterInit!, snapshot(world.repo, ['.git', '.kalfa'])).filter((d) => d !== `${SETTINGS} changed` && d !== 'kalfa.yaml changed');
			expect(!left.length, `the repository differs from right after init: ${left.join('; ')}`);
			kalfa(world, ['setup', 'uninstall'], world.home);
			expect(isDeepStrictEqual(userSettings(world), OPERATOR_USER_SETTINGS), "the user settings are not the Operator's own again");
			kalfa(world, ['setup', 'unlink'], world.home);
			// The bin and cache folders are the user's own; kalfa leaves them, empty. Its backups stay.
			const backup = new RegExp(`^${USER_SETTINGS.replace(/\./g, '\\.')}\\.bak-kalfa-\\S+ is new$`);
			const userFolders = ['.local', relative(world.home, world.bin), '.cache'].map((path) => `${path} is new`);
			// The Memory home holds the Operator's records, not kalfa's install: it stays, with the files of its lock and the place of each repository's Task Records in it.
			const memory = (d: string) => MEMORY_HOME.split('/').some((_, i, parts) => d === `${parts.slice(0, i + 1).join('/')} is new`) || d.startsWith(`${MEMORY_HOME}/`) || d === `${homeLockPath(MEMORY_HOME)} is new` || d.startsWith(homeLinePath(MEMORY_HOME)) || d.startsWith(TASK_PLACES);
			const home = differences(world.homeBefore!, snapshot(world.home)).filter((d) => !userFolders.includes(d) && d !== `${USER_SETTINGS} changed` && !backup.test(d) && !memory(d));
			expect(!home.length, `left in HOME: ${home.join(', ')}`);
		},
	},
];

/** PATH without the folders that hold another kalfa, so only the smoke's install answers. */
function cleanPath(path: string | undefined): string[] {
	return (path ?? '').split(delimiter).filter((dir) => dir && !Object.keys(LINKED).some((name) => existsSync(join(dir, name))));
}

function setUp(packageRoot: string): World {
	const root = mkdtempSync(join(tmpdir(), 'kalfa-smoke-'));
	const home = join(root, 'home');
	const repo = join(root, 'repo');
	const modules = join(root, 'modules');
	const bin = join(home, '.local', 'bin');
	mkdirSync(home);
	writeFiles(home, HOME_FILES);
	writeFiles(modules, SMOKE_MODULE);
	// The smoke's Module folder stands in for the package's, which holds the core Modules.
	cpSync(join(packageRoot, 'modules', 'planner'), join(modules, 'planner'), { recursive: true });
	writeFiles(repo, REPO_FILES);
	const env: NodeJS.ProcessEnv = { HOME: home, PATH: [bin, dirname(process.execPath), ...cleanPath(process.env.PATH)].join(delimiter), KALFA_MODULES_DIR: modules, GIT_CONFIG_NOSYSTEM: '1' };
	if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
	const world: World = { packageRoot, root, home, bin, repo, env, homeBefore: snapshot(home) };
	const init = exec(world, 'git', ['init', '-q', repo], { cwd: root });
	expect(init.status === 0, `git init failed: ${init.stderr.trim()}`);
	return world;
}

export function runSmoke(packageRoot: string, io: Io): number {
	for (const file of Object.values(LINKED)) {
		if (!existsSync(join(packageRoot, 'dist', file))) throw new KalfaError(`${join(packageRoot, 'dist', file)} does not exist; run npm run build`);
	}
	const world = setUp(packageRoot);
	io.out(`smoke: kalfa ${version} from ${packageRoot}, in ${world.root}`);
	for (const step of steps) {
		try {
			step.run(world);
			io.out(`ok    ${step.name}`);
		} catch (error) {
			io.out(`FAIL  ${step.name}: ${(error as Error).message}`);
			io.out(`smoke: failed; the smoke folder is kept: ${world.root}`);
			return 1;
		}
	}
	rmSync(world.root, { recursive: true, force: true });
	io.out(`smoke: all ${steps.length} steps passed`);
	return 0;
}
