// What the commands of `kalfa sync` say and ask (ADR 0004): how a machine starts to sync, a
// sync at once with the repair of a merge that waits, and the bundle for two
// machines without a network between them. The work is in init.ts and sync.ts.
// kalfa loads this file only for these commands, since what it needs would make
// every hook start slower.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Adapter } from '../../src/adapters/adapter.ts';
import { parseCommandArgs, UsageError } from '../../src/cli/command.ts';
import type { Io } from '../../src/cli/io.ts';
import { plural, printText, say } from '../../src/cli/output.ts';
import type { Prompter } from '../../src/cli/prompter.ts';
import type { HostOf } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { checkoutsOf } from '../../src/core/git.ts';
import { personalLayer, scanLayer } from '../../src/core/memory/home.ts';
import { homesWith, twoHomes, type TwoHomes } from '../../src/core/memory/homes.ts';
import type { Share, SharedLayer } from '../../src/core/memory/share.ts';
import { leavingNotes } from '../../src/core/planner/leaving-notes.ts';
import { scanPack } from '../../src/core/rules/pack.ts';
import { loadSettings, MACHINE_NAME, MACHINE_NAME_FORM, settingsPath } from '../../src/core/settings.ts';
import { listShares, syncListProblems } from '../../src/core/sync-list.ts';
import { MOVE_RECORDS } from '../../src/core/task-checkouts.ts';
import { BACKGROUND } from './apart.ts';
import { runApart } from './background.ts';
import { noteTurn } from './checkout-store.ts';
import { heldHere } from './code-words.ts';
import { homeGit } from './home-git.ts';
import { belongsTo, connect, fetchHome, hasSharedHome, type Import, importHome, importRest, leftInLocal, makeSharedHome, planRest, projectsIn, type ThreadsOf, takeHome } from './init.ts';
import { forgetMachine, sendMachine } from './machine-ref.ts';
import { machineLine, machinesOf } from './machines.ts';
import { sideOf } from './merge.ts';
import { CLEAN_FILE, secretsFound } from './outgoing.ts';
import { askWithoutLogin, type AskWithoutLogin } from './private-remote.ts';
import { BRANCH, RemoteHome } from './remote-home.ts';
import { parseRemote } from './remote.ts';
import { configuredTarget, type SyncTarget, syncTarget } from './settings.ts';
import { knownHostsPath } from './sync-folder.ts';
import { dropRepair, exportHome, faultLines, importBundle, OTHER_SYNC_MS, syncHome, type SyncResult } from './sync.ts';

export interface SyncDeps {
	threadsOf: ThreadsOf;
	/** The repositories of this machine whose project is on the list while its Task Records are not in its layer, one line each. */
	outsideOf: (list: readonly string[]) => string[];
	/** The project the command runs in; none outside a repository. */
	project?: string;
	/** The main checkouts of the Shared projects that kalfa knows here; the session host has `hostMs` for its part of them. */
	sharedCheckouts: (hostMs?: number) => string[];
	/** Brings the harnesses' rule files to the Personal layer as it is now; gives what went wrong. */
	writeRules: () => string[];
	/** Asks the Operator for what the options do not say; none without a terminal. */
	prompter?: Prompter;
	ask?: AskWithoutLogin;
	/** Who knows the sessions of this machine; booster when not given. */
	hostOf?: HostOf;
	/** Sends what waits, with the code of this checkout, in a process of its own (startApart) when not given. */
	startSend?: (checkout: string) => void;
	/** The harnesses, whose files a new worktree gets. */
	adapters?: ReadonlyMap<string, Adapter>;
}

export type Run = (args: string[], io: Io, deps: SyncDeps) => Promise<number>;

const sentence = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;
const indent = (text: string) => text.replace(/^(?=.)/gm, '  ');

// A sync and what it says.

/** A text that is no longer than this is shown whole, a longer one by the lines that differ. */
const WHOLE_LINES = 60;

function bothTexts(dir: string, path: string): string[] {
	const git = homeGit(dir);
	const sides = [sideOf(git, path, 2), sideOf(git, path, 3)];
	const [ours, theirs] = sides;
	if (ours !== undefined && theirs !== undefined && sides.some((text) => text!.split('\n').length > WHOLE_LINES)) {
		return ['What differs (- this machine, + the other one):', indent(git.run(['diff', `:2:${path}`, `:3:${path}`]).split('\n').slice(4).join('\n').trimEnd())];
	}
	return [['On this machine:', ours], ['On the other one:', theirs]].flatMap(([side, text]) => [side!, indent(text?.trimEnd() ?? '(removed)')]);
}

function stopLines({ stop }: SyncResult): string[] {
	const { dir, files, at } = stop!;
	return [
		`A merge waits for a person since ${at}. The live files are as they were, and every session goes on with them; nothing is sent before it is done.`,
		...files.flatMap(({ path, kind, why }, i) => ['', `${i + 1}. ${path}: ${why}`, ...(kind === 'conflict' ? bothTexts(dir, path) : [])]),
		'',
		`To repair it, join the texts with the Operator in the worktree ${dir}: edit each file there so that it keeps what both sides say, then`,
		`  git -C '${dir}' add <file>      (git rm <file> for one that is to go)`,
		'Then run kalfa sync now again: it checks the result, takes in what was written meanwhile, and finishes.',
		'To start again from both texts: kalfa sync drop',
	];
}

/** That commits were joined, and where the ones before are: the value is gone from what leaves, not from this machine. */
const joinedLines = ({ joined }: SyncResult): string[] =>
	joined
		? [`${joined === 1 ? '1 commit that waited was made anew' : `${joined} commits that waited are one now`}, without what the secret scan found there. git keeps the old text on this machine for a month or more, where no sync sends it, so nothing more is to be done here`]
		: [];

/** What a sync did, for the Operator. */
export function resultLines(result: SyncResult): string[] {
	const { outcome, reason, wayOut, changed, sent, waiting, lastSynced } = result;
	const came = changed.length ? `${plural(changed.length, 'file')} of the Shared home changed here` : undefined;
	const since = `${waiting ? `${plural(waiting, 'commit')} ${waiting === 1 ? 'waits' : 'wait'} here. ` : ''}Last sync: ${lastSynced ?? 'none yet'}`;
	switch (outcome) {
		case 'synced':
			return [`The Shared home is in step${came || sent ? `: ${[came, sent && `${plural(sent, 'commit')} went to the remote`].filter(Boolean).join(', ')}` : ''}`];
		case 'stopped':
			return stopLines(result);
		case 'failed':
			return [`The sync did not come to its end: ${reason}`, `The next one goes on. ${since}`];
		case 'refused':
			return [`The sync needs something first: ${reason}`, ...(wayOut ? [wayOut] : []), since];
		case 'busy':
			return ['Another sync is at work, so this one left the work to it'];
		case 'recent':
		case 'idle':
		case 'off':
			return ['Nothing was synced'];
	}
}

/** The rules of the Personal layer are files of the harnesses too, so these follow a sync that changed them; else the next session would start with the old ones and not know it. */
export function followRules({ changed }: SyncResult, io: Io, writeRules: () => string[]): void {
	if (!changed.some((path) => /^personal\/(?:rules|skills)\//.test(path))) return;
	for (const problem of writeRules()) io.err(`kalfa sync: ${problem}`);
}

export function report(io: Io, result: SyncResult): number {
	const ok = result.outcome === 'synced';
	const lines = [...joinedLines(result), ...resultLines(result)];
	if (ok || result.outcome === 'stopped') say(io, ...lines);
	else io.err(lines.join('\n'));
	return ok ? 0 : 1;
}

/**
 * After a sync that a person started: sends what this machine says of itself
 * too, with the unfinished code of every checkout of the repositories `mains`.
 * It is heard of only when that did not go out. Gives whether the others have it.
 */
export async function sendState({ outcome, sent }: SyncResult, io: Io, { hostOf, ask }: Pick<SyncDeps, 'hostOf' | 'ask'>, mains: readonly string[] = []): Promise<boolean> {
	const home = twoHomes(io.env)!.shared;
	for (const { path } of mains.flatMap(checkoutsOf)) if (existsSync(path)) noteTurn(home, path);
	// A remote that was not reached a moment ago is not tried again: the next end of a turn does it.
	if (outcome === 'failed') return false;
	const state = await sendMachine(io.env, { hostOf, ask, branchSent: sent > 0, fetch: outcome !== 'synced', waitMs: OTHER_SYNC_MS });
	if (state.outcome === 'held') io.err(`What this machine says of itself did not go to the others: ${[state.reason, state.wayOut].filter(Boolean).join(' ')}`);
	if (state.outcome === 'busy') io.err('Another process sends what this machine says of itself, so this one left it to that');
	return state.outcome === 'sent' || state.outcome === 'same';
}

const now: Run = async (args, io, deps) => {
	const { ask, writeRules } = deps;
	parseCommandArgs(args, {});
	const offline = !syncTarget(io.env);
	const result = await syncHome(io.env, { finish: true, offline, waitMs: OTHER_SYNC_MS, ask });
	if (result.outcome === 'off') throw new KalfaError('this machine does not sync: kalfa sync init shows how it starts');
	followRules(result, io, writeRules);
	if (offline && result.outcome === 'synced') {
		say(io, [...joinedLines(result), 'This machine has no remote, so nothing was sent or fetched: kalfa sync init connects it, kalfa sync export writes a bundle'].join('\n'));
		return 0;
	}
	await sendState(result, io, deps, deps.sharedCheckouts());
	const code = report(io, result);
	for (const line of heldHere(io.env)) io.err(line);
	return code;
};

/** What the events start in a process of its own (apart.ts). */
const background: Run = async (args, io, { writeRules, hostOf }) => {
	const { values } = parseCommandArgs(args, { idle: { type: 'boolean' } });
	await runApart(io.env, values.idle ? 'idle' : 'now', { after: (result) => followRules(result, io, writeRules), hostOf });
	return 0;
};

const drop: Run = async (args, io) => {
	parseCommandArgs(args, {});
	say(io, (await dropRepair(io.env)) ? 'The repair is gone; the next sync merges again from both texts. A bundle that was to be merged has to be imported again' : 'No merge waits for a repair');
	return 0;
};

/** The one file that the command names, from the folder it runs in. */
function fileOf(args: string[], io: Io): string {
	const { positionals } = parseCommandArgs(args, {}, true);
	if (positionals.length !== 1) throw new UsageError('give one file');
	return resolve(io.cwd, positionals[0]!);
}

const exportFile: Run = async (args, io) => {
	const file = fileOf(args, io);
	if (existsSync(file)) throw new KalfaError(`${file} is there already`);
	await exportHome(io.env, file);
	say(io, `The Shared home is in ${file}, whole and readable. Carry it to the other machine, run kalfa sync import <file> there, and remove it`);
	return 0;
};

const importFile: Run = async (args, io, { writeRules }) => {
	await importBundle(io.env, fileOf(args, io));
	const result = await syncHome(io.env, { offline: true, waitMs: OTHER_SYNC_MS });
	followRules(result, io, writeRules);
	return report(io, result);
};

// How a machine starts.

const KEY_FILE = '~/.ssh/kalfa-memory';
const atHome = (path: string) => (path.startsWith('~/') ? `${homedir()}${path.slice(1)}` : path);

const keyHelp = (key: string): string[] => [
	'The remote needs a key of its own, which opens nothing else. kalfa makes no key. To make it, without a passphrase, since no one is there to type it:',
	`  ssh-keygen -t ed25519 -N '' -C kalfa-memory -f ${key}`,
	`Then give the private repository the public half, ${key}.pub, with write access. On GitHub: Settings of the repository, Deploy keys, Add deploy key, Allow write access.`,
];

/** The owners of the projects, as patterns, with how many each has. A project without a remote is on one machine only. */
function owners(projects: readonly string[]): Map<string, string[]> {
	const found = new Map<string, string[]>();
	for (const key of projects) {
		if (key.startsWith('local/')) continue;
		const pattern = `${dirname(key)}/*`;
		found.set(pattern, [...(found.get(pattern) ?? []), key]);
	}
	return found;
}

const names = (keys: readonly string[]): string => keys.map((key) => key.slice(key.lastIndexOf('/') + 1)).join(', ');

/** Asks for the patterns of the sync list: each owner with a yes or a no, then more of them as text. */
async function askList(prompter: Prompter, projects: readonly string[]): Promise<string[]> {
	const list: string[] = [];
	for (const [pattern, keys] of owners(projects)) if (await prompter.confirm(`Share the projects of ${pattern} (${names(keys)}), and new ones there?`, { default: false })) list.push(pattern);
	const problem = (text: string) => syncListProblems([...list, ...text.split(/\s+/).filter(Boolean)])[0] ?? true;
	const more = await prompter.input('More patterns, with a blank between them; one that starts with ! keeps a project on this machine', { default: '', validate: problem });
	return [...list, ...more.split(/\s+/).filter(Boolean)];
}

/** What of a layer moves, by its kind, with the records and the rules of the Personal one by name: all of them go to every machine. */
function layerLines(home: string, { name, label, files }: SharedLayer): string[] {
	const counts = new Map<string, number>();
	for (const file of files) {
		const kind = file.includes('/') ? file.slice(0, file.indexOf('/')) : 'records';
		counts.set(kind, (counts.get(kind) ?? 0) + 1);
	}
	const line = `  ${name === 'personal' ? 'the Personal layer' : label}: ${[...counts].map(([kind, n]) => `${kind} ${n}`).join(', ')}`;
	if (name !== 'personal') return [line];
	const layer = personalLayer(home);
	const moved = (path: string) => files.includes(path);
	const records = scanLayer(layer).records.filter(({ id }) => moved(`${id}.md`));
	const rules = scanPack(layer).rules.filter(({ id }) => moved(`rules/${id}.md`) || moved(`skills/${id}/SKILL.md`));
	return [line, ...records.map(({ id, header }) => `    record ${id}: ${header.summary}`), ...rules.map(({ id, text, description }) => `    rule ${id}: ${description ?? text.split('\n')[0]}`)];
}

function importLines(homes: TwoHomes, share: Share, project: string | undefined): string[] {
	const { layers, registry, threads } = share;
	const stays = projectsIn(homes.local).filter((key) => !listShares(homes.list, key));
	// A session in a Shared project does not hear of a Local one.
	const named = project === undefined || !listShares(homes.list, project);
	return [
		...(layers.length ? layers.flatMap((layer) => layerLines(homes.local, layer)) : ['  no records: the Memory home has none']),
		...(registry ? [`  Agents: ${registry.names.join(', ')}`] : []),
		...(threads.length ? [`  ${plural(threads.length, 'request thread')}`] : []),
		`${stays.length === 1 ? '1 project stays' : `${stays.length} projects stay`} on this machine${named && stays.length ? `: ${stays.join(', ')}` : ''}`,
		...leavingNotes(homes, share),
	];
}

/** What stands in the way of an import, or that nothing does. */
const checkLines = ({ findings, faults }: Import): string[] => [
	...(faults.length ? [`These files cannot be read: ${faultLines(faults)}`] : []),
	findings.length ? sentence(`${secretsFound(findings)}. ${CLEAN_FILE}`) : 'The secret scan found nothing in it',
];

const OUTSIDE = 'The Task Records of these projects are not in the Memory home';
const IN_EACH = `In each repository: ${MOVE_RECORDS}`;

/** What the remote says: no branch yet, the Shared home of another machine, or why it cannot be asked. */
type RemoteState = { first: boolean; hostKey?: string } | { fault: string };

async function askRemote(homes: TwoHomes, target: SyncTarget, ask: AskWithoutLogin): Promise<RemoteState> {
	const { remote } = target;
	const hosts = knownHostsPath(homes.shared);
	if (remote.web && (await ask(remote.web, 10_000)) === 'open') throw new KalfaError(`${remote.web} answers a read without a login, so it is not private: make it private first`);
	let branches: string[];
	try {
		branches = await new RemoteHome(homedir(), target, hosts).branches();
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { fault: error.message };
	}
	if (branches.length && !branches.includes(BRANCH)) throw new KalfaError(`the remote holds something else: it has the branches ${branches.join(', ')} and none named ${BRANCH}; give an empty private repository that is for the Shared home alone`);
	const hostKey = remote.host ? spawnSync('ssh-keygen', ['-lf', hosts], { encoding: 'utf8' }).stdout?.trim() : undefined;
	return { first: !branches.length, hostKey: hostKey || undefined };
}

interface Choice {
	remote?: string;
	key?: string;
	share: string[];
}

/** The target that the options, the settings or the answers give; what is missing is said, not guessed. */
async function chooseTarget({ remote, key }: Choice, prompter: Prompter | undefined): Promise<{ target?: SyncTarget; missing: string[] }> {
	const valid = (text: string) => {
		try {
			parseRemote(text.trim());
			return true;
		} catch (error) {
			return (error as Error).message;
		}
	};
	const url = remote ?? (await prompter?.input('The private repository for the Shared home, as an ssh URL', { validate: valid }))?.trim();
	if (!url) return { missing: ['--remote <url>: the private repository for the Shared home, as an ssh URL (git@<host>:<owner>/<repository>.git). Make an empty one that is for this alone', `--key <file>: the file of its key, ${KEY_FILE} for example`, ...keyHelp(atHome(key ?? KEY_FILE))] };
	const parsed = parseRemote(url);
	if (!parsed.host) return { target: { remote: parsed }, missing: [] };
	const file = key ?? (await prompter?.input('The file of its ssh key', { default: KEY_FILE }))?.trim();
	if (!file) return { missing: [`--key <file>: the file of the remote's key, ${KEY_FILE} for example`, ...keyHelp(atHome(KEY_FILE))] };
	const path = resolve(atHome(file));
	if (!existsSync(path)) return { missing: [`the key ${path}, which is not there`, ...keyHelp(path)] };
	return { target: { remote: parsed, key: path }, missing: [] };
}

const quoted = (text: string) => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text}'`);

/** The command that does what was shown. */
const yesCommand = (list: readonly string[], target: SyncTarget): string =>
	['kalfa sync init', `--remote ${quoted(target.remote.url)}`, ...(target.key ? [`--key ${quoted(target.key)}`] : []), ...list.map((pattern) => `--share ${quoted(pattern)}`), '--yes'].join(' ');

const asideLine = (aside: string | undefined): string[] => (aside ? [`A Shared home that no session used, since there was no sync list, lies in ${aside} now`] : []);

/** The Module is on from now on, and what it needs in the settings of the harnesses comes with the next install. */
const INSTALL_NEXT = 'Now run kalfa setup install: it brings the hooks up to date, with the one at the end of a turn that sends what waits, and lets an agent run kalfa sync now, kalfa sync away and kalfa sync pickup without a question';

const init: Run = async (args, io, { threadsOf, outsideOf, project, prompter, writeRules, hostOf, ask = askWithoutLogin }) => {
	const { values } = parseCommandArgs(args, { remote: { type: 'string' }, key: { type: 'string' }, share: { type: 'string', multiple: true }, 'copy-to': { type: 'string' }, yes: { type: 'boolean' } });
	const choice: Choice = { remote: values.remote, key: values.key, share: values.share ?? [] };
	const known = loadSettings(io.env)['sync-list'];
	const settled = configuredTarget(io.env);
	const path = settingsPath(io.env);
	const sync = async () => {
		const result = await syncHome(io.env, { waitMs: OTHER_SYNC_MS, ask });
		// The Personal layer that loads in every project is another one now, whatever this sync changed.
		for (const problem of writeRules()) io.err(`kalfa sync: ${problem}`);
		await sendState(result, io, { hostOf, ask });
		const code = report(io, result);
		say(io, INSTALL_NEXT);
		return code;
	};
	const problems = choice.share.length ? syncListProblems(choice.share) : [];
	if (problems.length) throw new UsageError(problems.join('; '));
	if (known && choice.share.some((pattern) => !known.includes(pattern))) throw new KalfaError(`this machine has a sync list already (${known.join(', ')}): change it in ${path}, or share one more project with kalfa sync add in its repository`);

	if (values['copy-to'] !== undefined) return copyTo(resolve(io.cwd, atHome(values['copy-to'])), io, { list: known ?? choice.share, threadsOf, project });

	if (settled && known) {
		if ((choice.remote && parseRemote(choice.remote).url !== settled.remote.url) || (choice.key && resolve(atHome(choice.key)) !== settled.key)) throw new KalfaError(`this machine has a remote already, ${settled.remote.url}: change it in ${path}`);
		if (!values.yes) {
			say(io, `This machine is set up for ${settled.remote.url}${syncTarget(io.env) ? '. To sync now: kalfa sync now' : ', but the Module is off in its settings. To turn it on and sync: kalfa sync init --yes'}`);
			return 0;
		}
		connect(io.env, known, settled);
		return sync();
	}

	const { target, missing } = settled ? { target: settled, missing: [] } : await chooseTarget(choice, values.yes ? undefined : prompter);
	const homesOf = (list: readonly string[]) => homesWith(io.env, list);
	const remote = target && (await askRemote(homesOf(known ?? []), target, ask));
	const fault = remote && 'fault' in remote ? remote.fault : undefined;
	if (fault && values.yes) throw new KalfaError(`the remote cannot be read, so nothing was changed: ${fault}`);
	const started = known !== undefined && hasSharedHome(homesOf(known));
	const second = remote && 'first' in remote && !remote.first && !started;
	// What the remote's home knows helps to choose the list, so it comes first.
	const fetched = second ? await fetchHome(homesOf(known ?? []), target!) : undefined;

	let list = known ?? choice.share;
	const projects = [...new Set([...projectsIn(homesOf(list).local), ...(fetched ? projectsIn(fetched) : [])])].sort();
	if (!list.length && prompter && !values.yes) list = await askList(prompter, projects);
	if (!list.length) missing.push('--share <pattern>: the projects to share, once for each pattern; --share \'!<project>\' keeps one on this machine. Known here:', ...[...owners(projects)].map(([pattern, keys]) => `  --share '${pattern}'   ${names(keys)}`));
	const homes = homesOf(list);
	const outside = outsideOf(list);

	if (remote && 'first' in remote && remote.hostKey) say(io, `The key of the host, taken at the first connection: ${remote.hostKey}. Compare it with the one on the host's own page`);
	if (fault) say(io, `The remote cannot be read: ${fault}`);
	if (values.yes && (missing.length || !target)) throw new KalfaError(`nothing was changed. Still missing:\n${missing.join('\n')}`);

	if (!values.yes) {
		let stops = false;
		if (list.length && second) say(io, secondLines(homes, project, outside).join('\n'));
		else if (list.length) {
			const found = started ? await planRest(homes, threadsOf) : await makeInPassing(homes, threadsOf);
			stops = found.findings.length + found.faults.length + outside.length > 0;
			say(io, [started ? 'Still to move from the Local home to the Shared one:' : 'This machine is the first. From its Memory home to a new Shared one:', ...importLines(homes, found.share, project), ...checkLines(found), ...(outside.length ? [`${OUTSIDE}, so they would not go along:`, ...outside.map((line) => `  ${line}`), IN_EACH] : [])].join('\n'));
		}
		if (stops) say(io, 'Nothing was changed, and kalfa sync init moves nothing before that is put right or its project is off the list');
		else if (missing.length) say(io, ['Still missing:', ...missing].join('\n'));
		else {
			say(io, `Nothing was changed yet.${second ? '' : ' What is in the Shared home goes to every machine that syncs and stays in its history. To read it whole first, add --copy-to <folder>.'} To do it:`);
			printText(io, `  ${yesCommand(list, target!)}`);
		}
		return 0;
	}

	if (fetched) {
		const { aside } = takeHome(io.env, homes, fetched, target!);
		say(io, [`The Shared home of the remote is in ${homes.shared}`, ...asideLine(aside), ...secondLines(homes, project, outside).slice(1)].join('\n'));
		return sync();
	}
	if (outside.length) throw new KalfaError(`nothing was moved. ${OUTSIDE}, so they would not go along: ${outside.join('; ')}. ${IN_EACH}`);
	if (started) {
		if (!(remote as { first: boolean }).first && !(await belongsTo(homes, target!))) {
			throw new KalfaError(`the remote holds the Shared home of another machine, and this machine has one of its own in ${homes.shared} since its sync list was written; nothing joins the two. To take the remote's, move that folder away and run this again`);
		}
		const share = await importRest(homes, threadsOf);
		connect(io.env, list, target!);
		say(io, `Moved to the Shared home: ${plural(share.layers.length, 'layer')}`);
		return sync();
	}
	const { share, aside } = await importHome(io.env, homes, threadsOf);
	connect(io.env, list, target!);
	say(io, [`The Shared home is in ${homes.shared}. Moved there:`, ...asideLine(aside), `  ${share.layers.map(({ name, label }) => (name === 'personal' ? 'the Personal layer' : label)).join(', ') || 'nothing yet'}`, 'The history of it stays in the Local home, on this machine'].join('\n'));
	return sync();
};

/** What the first machine's import would take, from a home that is made for it and removed again. */
async function makeInPassing(homes: TwoHomes, threadsOf: ThreadsOf): Promise<Import> {
	const dir = mkdtempSync(join(tmpdir(), 'kalfa-sync-'));
	try {
		return await makeSharedHome(homes, join(dir, 'home'), threadsOf);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** What another machine gets, and what of its own stays. */
function secondLines(homes: TwoHomes, project: string | undefined, outside: readonly string[]): string[] {
	const left = leftInLocal(homes);
	const named = project === undefined || listShares(homes.list, project) ? left : [];
	return [
		'The remote has the Shared home of another machine. It becomes the Shared home here, with its Personal layer in every project.',
		'The Memory home of this machine stays whole as its Local home, with its own Personal layer, which holds in its Local projects alone.',
		...(left.length ? [`${plural(left.length, 'project')} on the list ${left.length === 1 ? 'has' : 'have'} memory in the Local home, which ${left.length === 1 ? 'its' : 'their'} sessions do not read: run kalfa sync add in ${left.length === 1 ? 'its repository' : 'each repository'}${named.length ? `: ${named.join(', ')}` : ''}`] : []),
		...(outside.length ? [`${OUTSIDE}, so they stay on this machine until they move there. ${IN_EACH}`, ...outside.map((line) => `  ${line}`)] : []),
	];
}

/** Makes the Shared home as a copy to read; nothing uses it. */
async function copyTo(dir: string, io: Io, { list, threadsOf, project }: { list: readonly string[]; threadsOf: ThreadsOf; project?: string }): Promise<number> {
	if (!list.length) throw new UsageError('--copy-to needs the projects to share (--share <pattern>)');
	const homes = homesWith(io.env, list);
	if (loadSettings(io.env)['sync-list'] && hasSharedHome(homes)) throw new KalfaError(`this machine has its Shared home already: read it in ${homes.shared}`);
	if (existsSync(dir) && readdirSync(dir).length) throw new KalfaError(`${dir} is not empty`);
	const made = await makeSharedHome(homes, dir, threadsOf);
	say(io, [`A copy of what the Shared home would hold is in ${dir}; nothing uses it, and nothing else was changed:`, ...importLines(homes, made.share, project), ...checkLines(made)].join('\n'));
	return 0;
}

/** How long a command waits for the remote to take a ref away. */
const FORGET_MS = 30_000;

/** Takes what a machine says of itself off the remote: for one that is gone or has another name now. */
const forget: Run = async (args, io) => {
	const { values, positionals } = parseCommandArgs(args, { yes: { type: 'boolean' } }, true);
	const [name] = positionals;
	if (positionals.length !== 1 || !MACHINE_NAME.test(name!)) throw new UsageError(`give the name of one machine; ${MACHINE_NAME_FORM}`);
	const known = machinesOf(io.env);
	if (!known) throw new KalfaError('this machine does not sync, so it knows no other one');
	if (!values.yes) {
		const machine = known.twin?.name === name ? known.twin : known.others.find((other) => other.name === name);
		say(io, [machine ? machineLine(machine) : `No machine ${name} is known here`, `Nothing was changed. kalfa sync forget ${name} --yes takes what it says of itself off the remote, for a machine that is gone or has another name now. Its memory stays, and a machine that is still there says it again with its next prompt`].join('\n'));
		return 0;
	}
	await forgetMachine(io.env, name!, FORGET_MS);
	say(io, `What ${name} said of itself is off the remote`);
	return 0;
};

/** The commands by their word; `kalfa sync now` alone syncs at once. */
export const syncCommands: Record<string, Run> = { '': now, init, drop, forget, export: exportFile, import: importFile, [BACKGROUND]: background };
