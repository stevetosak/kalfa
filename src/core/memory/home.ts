// A Memory home: one private folder outside every repository, with its own
// git history (ADR 0002). `personal/` is the Personal layer; each project's
// layer is `projects/<host>/<owner>/<repo>/`, keyed by its `origin` URL, so
// every work tree and clone of a repository shares it. Which home a project's
// memory is in, and where that home lies, is homes.ts's to say: everything here
// takes a home, or a layer, which knows its own.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { KalfaError } from '../errors.ts';
import { dropEmptyFolders } from '../files-below.ts';
import { sleepSync } from '../sleep.ts';
import { type ChangedFile, conflictIn } from './home-conflict.ts';
import { formatFile, formatPath, formatWrites, homeFormat, newerFormat } from './home-format.ts';
import { changeWithin, LOCK_WAIT_MS, withHomeLock } from './home-lock.ts';
import { type Brought, isHeld, raisedTo, strayOldFiles, type WorkFolder } from './home-raise.ts';
import { type MemoryRecord, parseMemoryRecord, renderMemoryRecord } from './record.ts';

export type LayerName = 'personal' | 'project';

export interface Layer {
	name: LayerName;
	/** The Memory home that holds it. */
	home: string;
	/** The folder of its records. */
	dir: string;
	/** How messages name it: `personal`, `local personal`, or the project key. */
	label: string;
	/** On the Personal layer of the Local home, which stands beside the shared one (homes.ts). */
	local?: true;
	/** Why the session that sees it does not write to it, with the way out: it is in a home the session only reads. Every write refuses such a layer. */
	readOnly?: string;
	/** The Agent's name, on the layer of an Agent that the session host named for a folder no Agent owns (session-layers.ts). */
	agent?: string;
}

/** What `--layer` names: a kind of layer, or the layer of the session's Agent, which in the Agent's own repository is the project's. */
export type LayerChoice = LayerName | 'agent';

/** The `--layer` value that names `layer` in the session that sees it. */
export const layerChoiceOf = (layer: Layer): LayerChoice => (layer.agent ? 'agent' : layer.name);

/** How a message names a layer: `the Personal layer`, `the Project layer (key)` or `the layer of Agent work (key)`; a heading has no article. */
export function layerTitle(layer: Layer, { heading = false } = {}): string {
	const name = layer.name === 'personal' ? (layer.local ? 'local Personal layer' : 'Personal layer') : layer.agent ? `layer of Agent ${layer.agent} (${layer.label})` : `Project layer (${layer.label})`;
	return heading ? `${name[0]!.toUpperCase()}${name.slice(1)}` : `the ${name}`;
}

/** `host/owner/repo` from a git remote URL (scp-like, ssh://, https://); `undefined` when it has no such shape. */
export function keyFromRemote(url: string): string | undefined {
	let host: string | undefined;
	let path: string | undefined;
	const scp = /^(?:[^@/:]+@)?([^:/]+):(?!\/)(.+)$/.exec(url);
	if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
		[, host, path] = scp;
	} else {
		try {
			const parsed = new URL(url);
			host = parsed.hostname;
			path = parsed.pathname;
		} catch {
			return undefined;
		}
	}
	const segments = (path ?? '')
		.replace(/\.git\/?$/, '')
		.split('/')
		.filter(Boolean)
		.map((s) => s.toLowerCase());
	if (!host || segments.length < 2 || segments.some((s) => s === '.' || s === '..' || !/^[a-z0-9._-]+$/.test(s))) return undefined;
	return [host.toLowerCase(), ...segments].join('/');
}

/** The key of a project's layer: from its `origin` remote, else `local/<folder name>`. */
export function projectKey(root: string): string {
	const out = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' });
	const key = out.status === 0 ? keyFromRemote(out.stdout.trim()) : undefined;
	return key ?? `local/${basename(root).toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`;
}

export function personalLayer(home: string): Layer {
	return { name: 'personal', home, dir: join(home, 'personal'), label: 'personal' };
}

/** Whether `key` is a project key: `host/owner/repo` or `local/<folder>`, lower case, with no `.` or `..` segment. */
export function isProjectKey(key: string): boolean {
	const segments = key.split('/');
	return segments.length >= 2 && segments.every((s) => /^[a-z0-9._-]+$/.test(s) && s !== '.' && s !== '..');
}

/** A project's layer from its key, wherever the command runs. */
export function projectLayerOfKey(home: string, key: string): Layer {
	if (!isProjectKey(key)) throw new KalfaError(`'${key}' is not a project key`);
	return { name: 'project', home, dir: join(home, 'projects', ...key.split('/')), label: key };
}

/** The folder of the Notes in a layer (src/core/planner), and of booster's cards in a home that was not moved, which kalfa carries as they are (notes.ts). */
export const NOTES_FOLDER = 'notes';

/**
 * A note that its writer has not finished: booster writes one under a name with
 * a dot and then renames it. No commit and no move takes such a file.
 */
export function isUnfinishedNote(path: string): boolean {
	const folders = path.split('/');
	return folders.pop()!.startsWith('.') && folders.includes(NOTES_FOLDER);
}

/** The same for git, over the whole home; and the notes alone, and all but the notes. */
export const UNFINISHED = `:(exclude,glob)**/${NOTES_FOLDER}/**/.*`;
const NOTES = [`:(glob)**/${NOTES_FOLDER}/**`, UNFINISHED];
const NO_NOTES = ['.', `:(exclude,glob)**/${NOTES_FOLDER}/**`];

export const isNote = (path: string): boolean => dirname(path).split('/').includes(NOTES_FOLDER);

/** The folders a layer keeps beside its record files; a project folder with one of them, or with a record, is a layer. */
export const LAYER_FOLDERS: ReadonlySet<string> = new Set(['tasks', 'checkpoints', 'archive', 'active-days', 'deferred', 'rules', 'skills', NOTES_FOLDER]);

/** The parts of the shortest project key: `local/<folder>`, or a host, an owner and a repository, which can have the name of a layer's folder. */
export const shortestKey = (host: string | undefined): number => (host === 'local' ? 2 : 3);

/** Every layer of the Memory home: the Personal layer, then each project's layer in key order. */
export function allLayers(home: string): Layer[] {
	const layers = [personalLayer(home)];
	const walk = (dir: string, key: string[]) => {
		const entries = readdirSync(dir, { withFileTypes: true });
		if (key.length >= shortestKey(key[0]) && entries.some((e) => (e.isFile() && e.name.endsWith('.md')) || (e.isDirectory() && LAYER_FOLDERS.has(e.name)))) {
			layers.push(projectLayerOfKey(home, key.join('/')));
			return;
		}
		for (const entry of entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) walk(join(dir, entry.name), [...key, entry.name]);
	};
	const projects = join(home, 'projects');
	if (existsSync(projects)) walk(projects, []);
	return layers;
}

/** The folder of a layer's deferred items (the `planner` Module's list); scanLayer does not read it. */
export function deferredDir(layer: Layer): string {
	return join(layer.dir, 'deferred');
}

/** Every folder of the home that can hold cards, topics or deferred items; the notes of no project lie at its root. */
const workFolders = (home: string): WorkFolder[] => [
	{ dir: join(home, NOTES_FOLDER), holds: 'notes' },
	...allLayers(home).flatMap((layer): WorkFolder[] => [{ dir: join(layer.dir, NOTES_FOLDER), holds: 'notes' }, { dir: deferredDir(layer), holds: 'deferred' }]),
];

/** Whether the next write leaves the home at a number from before the Notes, so no Note can be written there. */
export const heldBeforeNotes = (home: string): boolean => isHeld(home, workFolders(home));

/** The cards, topics and deferred items that are in the form from before the Notes in a home that has Notes. */
export const oldFormFiles = (home: string): string[] => strayOldFiles(home, workFolders(home));

export function recordPath(layer: Layer, id: string): string {
	return join(layer.dir, `${id}.md`);
}

export interface LayerScan {
	records: MemoryRecord[];
	/** One message per file that is not a valid record; such a file is left out. */
	problems: string[];
}

/** Every record of the layer; a file that is not a valid record is reported and left out. */
export function scanLayer(layer: Layer): LayerScan {
	const scan: LayerScan = { records: [], problems: [] };
	if (!existsSync(layer.dir)) return scan;
	for (const name of readdirSync(layer.dir).filter((n) => n.endsWith('.md')).sort()) {
		const path = join(layer.dir, name);
		try {
			scan.records.push(parseMemoryRecord(readFileSync(path, 'utf8'), path, name.slice(0, -3)));
		} catch (error) {
			if (!(error instanceof KalfaError)) throw error;
			scan.problems.push(error.message);
		}
	}
	return scan;
}

/** Every record of the layer; refused when a file is not a valid record (a write must see the whole layer). */
export function readLayer(layer: Layer): MemoryRecord[] {
	const { records, problems } = scanLayer(layer);
	if (problems.length) throw new KalfaError(`${problems.join('; ')} (fix the file by hand, then try again)`);
	return records;
}

/**
 * The folder of a project's Task Records in its layer (src/core/task-store.ts).
 * A repository that still has its records itself has the copies of its closed
 * ones here.
 */
export const layerTasksDir = (layer: Layer): string => join(layer.dir, 'tasks');

/** The folder of the Task Records' Checkpoints in a project's layer: `<task>/<file>`. */
export const layerCheckpointsDir = (layer: Layer): string => join(layer.dir, 'checkpoints');

// The home's git runs with no hooks, no signing and its own identity, so a
// write never waits on a prompt or on the Operator's global git settings. A
// status takes no index lock to note what it saw: a session start runs it
// without the home's lock, beside the writes of others.
const GIT_OPTIONS = ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=kalfa', '-c', 'user.email=kalfa@localhost'];

/** How long a write waits for a git that kalfa's lock does not cover; with the lock's own wait it stays under a hook's 10 s. */
const INDEX_WAIT_MS = 2_000;
/** An index lock this old belongs to no git that still works: one that was killed left it. */
const INDEX_STALE_MS = 60_000;

/**
 * Waits until no other git holds the home's index: one run by hand, or the
 * last one of a kalfa that was killed, which ends by itself. Throws when it
 * stays; a lock file that a killed git left is removed.
 */
function freeIndex(home: string): void {
	const lock = join(home, '.git', 'index.lock');
	const end = Date.now() + INDEX_WAIT_MS;
	for (;;) {
		const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
		if (since === undefined) return;
		if (Date.now() - since > INDEX_STALE_MS) return rmSync(lock, { force: true });
		if (Date.now() >= end) throw new KalfaError(`Memory home: another git command works in it (${lock}), so this change was not written`);
		sleepSync(20);
	}
}

/** The most a command may print: a log of a home with years of writes. */
const MAX_OUTPUT = 256 * 1024 * 1024;

function git(home: string, args: string[], input?: string): string {
	const run = () => spawnSync('git', [...GIT_OPTIONS, ...args], { cwd: home, encoding: 'utf8', input, maxBuffer: MAX_OUTPUT });
	let out = run();
	if (out.status !== 0 && out.stderr?.includes('index.lock')) {
		freeIndex(home);
		out = run();
	}
	if (out.status !== 0) throw new KalfaError(`Memory home: git ${args[0]} failed: ${(out.stderr || out.error?.message || '').trim()}`);
	return out.stdout;
}

/** Creates the home and its git repository on first use. */
function ensureHome(home: string): void {
	mkdirSync(home, { recursive: true });
	if (!existsSync(join(home, '.git'))) git(home, ['init', '-q']);
}

/** Every file of the home that differs from its last commit, the new ones too. */
function changedFiles(home: string): ChangedFile[] {
	return git(home, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', '.', UNFINISHED])
		.split('\0')
		.filter(Boolean)
		.map((entry) => ({ code: entry.slice(0, 2), path: entry.slice(3) }));
}

/** What stands in the way of this kalfa in a home. */
export interface HomeProblem {
	/** `conflict`: a person has to end something there before anything is written. `newer`: the home has a newer format. `unreadable`: its format file cannot be read. */
	kind: 'conflict' | 'newer' | 'unreadable';
	text: string;
	files?: string[];
}

/** The problems of a home; what git itself refuses to say is thrown. */
export function problemsIn(home: string): HomeProblem[] {
	const conflict = existsSync(join(home, '.git')) ? conflictIn(home, changedFiles(home)) : undefined;
	const format = formatProblem(home);
	return [...(conflict ? [{ kind: 'conflict' as const, text: `nothing can be written: ${conflict.text}`, files: conflict.files }] : []), ...(format ? [format] : [])];
}

function formatProblem(home: string): HomeProblem | undefined {
	try {
		const text = newerFormat(homeFormat(home));
		return text === undefined ? undefined : { kind: 'newer', text };
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { kind: 'unreadable', text: error.message, files: [basename(formatPath(home))] };
	}
}

/** The same in words: a conflict that stops every write, or a format that is newer. For the session start and `kalfa setup doctor`. */
export function homeProblems(home: string): string[] {
	try {
		return problemsIn(home).map(({ text }) => text);
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		const format = formatProblem(home);
		return [error.message, ...(format ? [format.text] : [])];
	}
}

/** Puts the file that `make` writes at `path` in one step, so a read, which takes no lock, and a process that is killed leave no half file. The caller holds the home's lock. */
export function replaceFile(home: string, path: string, make: (whole: string) => void): void {
	const whole = join(home, '.git', 'kalfa-write');
	rmSync(whole, { force: true });
	make(whole);
	mkdirSync(dirname(path), { recursive: true });
	renameSync(whole, path);
}

/** How often git reads the notes when one changes meanwhile. Each time holds the home's lock some 15 ms longer, and others wait for it (LOCK_WAIT_MS). */
const NOTES_TRIES = 2;

/**
 * Stages the notes that booster changed. It writes them without the home's
 * lock, so one can change or go while git reads it: git then gives up, or keeps
 * the new text cut to the length of the old one. What git has is compared with
 * the files once more, and notes that do not hold still wait for the next
 * commit, so they never stop a write of kalfa.
 */
function stageNotes(home: string): void {
	for (let left = NOTES_TRIES; left > 0; left--) {
		try {
			git(home, ['add', '-A', '--', ...NOTES]);
			if (!git(home, ['diff', '--name-only', '--', ...NOTES])) return;
		} catch (error) {
			if (!(error instanceof KalfaError)) throw error;
		}
	}
	git(home, ['reset', '-q', '--', NOTES[0]!]);
}

/** Commits what changed since the last write without kalfa: by hand, or the notes of booster. */
function commitEdits(home: string, changed: readonly ChangedFile[]): void {
	if (!changed.length) return;
	if (changed.some(({ path }) => !isNote(path))) git(home, ['add', '-A', '--', ...NO_NOTES]);
	if (changed.some(({ path }) => isNote(path))) stageNotes(home);
	if (git(home, ['diff', '--cached', '--name-only'])) git(home, ['commit', '-q', '-m', 'hand edits']);
}

/** The homes that this process has written to. */
const writtenHomes = new Set<string>();

/** Whether this process has written to `home`, or to any home: for what has to follow a write. */
export const hasWritten = (home?: string): boolean => (home === undefined ? writtenHomes.size > 0 : writtenHomes.has(home));

export interface HomeChange {
	/** Files to write: absolute paths inside the home, with their text. */
	write?: { path: string; text: string }[];
	/** Files to bring in from outside the home, byte for byte and with their mode; `path` is inside it. */
	copy?: { path: string; from: string }[];
	/** Files to remove: absolute paths inside the home. */
	remove?: string[];
	/** Files that were copied to another home, where they are at `to`: removed, but for one that is no longer the same there, since booster writes its notes without the home's lock. */
	moved?: { path: string; to: string }[];
	/** The number that the home has afterwards: only the move to Notes and the way back say it. */
	format?: number;
}

/** Whether the file at `copy` holds what the one at `path` does. */
export const isCopied = (path: string, copy: string): boolean => existsSync(copy) && readFileSync(copy).equals(readFileSync(path));

/**
 * Writes and removes files in the Memory home and commits them as one change
 * with `message`. Changes made by hand since the last write are committed
 * first, on their own, so the history says who changed what; a merge that
 * stopped and conflict markers are no such changes, so they refuse the write
 * (home-conflict.ts). The first write of a kalfa with a newer format raises the
 * home's number in the same commit, where nothing holds it (home-raise.ts). It holds the home's lock;
 * a caller whose text comes from a file of the home takes the lock itself
 * before it reads (withHomeLock).
 */
export function commitHome(home: string, change: HomeChange, message: string): void {
	withHomeLock(home, () => commitLocked(home, change, message));
}

/** What was changed by hand since the last write; refused when a person has to end something there first. */
function handEdits(home: string): ChangedFile[] {
	freeIndex(home);
	const changed = changedFiles(home);
	const conflict = conflictIn(home, changed);
	if (conflict) throw new KalfaError(`Memory home: this change was not written: ${conflict.text}`);
	return changed;
}

/** Commits what was changed by hand in a home since its last write, as each write does first. Refused as a write is, after `waitMs` at the latest. A note that does not hold still can differ from the commit afterwards. */
export function commitHandEdits(home: string, waitMs = LOCK_WAIT_MS): void {
	changeWithin(home, waitMs, () => commitEdits(home, handEdits(home)));
}

/** The files that a change brings into the home. */
const broughtBy = (home: string, { write = [], copy = [] }: HomeChange): Brought[] => [
	...write.map(({ path, text }) => ({ path: relative(home, path), read: () => text })),
	...copy.map(({ path, from }) => ({ path: relative(home, path), read: () => readFileSync(from, 'utf8') })),
];

function commitLocked(home: string, change: HomeChange, message: string): void {
	ensureHome(home);
	const inside = (path: string) => {
		const rel = relative(home, path);
		if (!rel || rel.startsWith('..')) throw new KalfaError(`Memory home: ${path} is outside ${home}`);
		return rel;
	};
	const changed = handEdits(home);
	const format = change.format === undefined ? formatWrites(home, raisedTo(home, workFolders(home), broughtBy(home, change))) : [formatFile(home, change.format)];
	commitEdits(home, changed);
	const made = [
		...[...format, ...(change.write ?? [])].map(({ path, text }) => ({ path, make: (whole: string) => writeFileSync(whole, text) })),
		...(change.copy ?? []).map(({ path, from }) => ({ path, make: (whole: string) => copyFileSync(from, whole) })),
	];
	const written = made.map(({ path, make }) => {
		const rel = inside(path);
		replaceFile(home, path, make);
		return rel;
	});
	const gone = [...(change.remove ?? []).map((path) => ({ path, to: undefined })), ...(change.moved ?? [])];
	const removed = gone.flatMap(({ path, to }) => {
		const rel = inside(path);
		if (!existsSync(path) || (to !== undefined && !isCopied(path, to))) return [];
		rmSync(path);
		// Git keeps no empty folder either, so every clone of the home is alike.
		dropEmptyFolders(home, dirname(path));
		return [rel];
	});
	const paths = [...written, ...removed];
	if (paths.length) git(home, ['add', '-A', '--', ...paths]);
	// A confirm on the day of the last one changes no byte, but its proof still goes into the history.
	git(home, ['commit', '-q', '--allow-empty', '-m', message]);
	writtenHomes.add(home);
}

/** Which of `files` the home holds, or held at some time, at `path` (inside it) with the same bytes as the file `from`. What was only fetched into it does not count. */
export function heldBefore(home: string, files: readonly { path: string; from: string }[]): Set<string> {
	if (!files.length || !existsSync(join(home, '.git')) || !git(home, ['for-each-ref', '--count=1', 'refs/heads'])) return new Set();
	const log = git(home, ['log', 'HEAD', '--format=', '--raw', '--no-abbrev', '--no-renames', '-m', '-z']);
	const held = new Set([...log.matchAll(/:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\0([^\0]+)\0/g)].map(([, blob, path]) => `${blob} ${path}`));
	const blobs = git(home, ['hash-object', '--no-filters', '--stdin-paths'], files.map(({ from }) => `${from}\n`).join('')).split('\n');
	return new Set(files.flatMap(({ path }, i) => (held.has(`${blobs[i]} ${path}`) ? [path] : [])));
}

/** The home of the layers that one change writes; one commit is in one home. Refused for a layer that the session only reads. */
export function homeToWrite(layers: readonly Layer[]): string {
	const refused = layers.find((layer) => layer.readOnly);
	if (refused) throw new KalfaError(refused.readOnly!);
	const [home, ...others] = new Set(layers.map((layer) => layer.home));
	if (home === undefined || others.length) throw new Error('a change writes to the layers of one Memory home');
	return home;
}

/** Writes records and commits them with `message`; returns the records' paths. */
export function writeRecords(writes: { layer: Layer; record: Pick<MemoryRecord, 'id' | 'header' | 'body'> }[], message: string): string[] {
	const records = writes.map(({ layer, record }) => ({ path: recordPath(layer, record.id), text: renderMemoryRecord(record) }));
	commitHome(homeToWrite(writes.map(({ layer }) => layer)), { write: records }, message);
	return records.map((r) => r.path);
}

/** One commit of a home: its `date message` line, its message, and the files it changed, by their path in the home. */
export interface HomeCommit {
	line: string;
	message: string;
	files: string[];
}

/** The commits of a home, newest first; none in a home without a history. */
export function homeLog(home: string): HomeCommit[] {
	if (!existsSync(join(home, '.git'))) return [];
	const out = spawnSync('git', ['log', '--format=%x00%as %s', '--name-only'], { cwd: home, encoding: 'utf8' });
	if (out.status !== 0) return [];
	return out.stdout
		.split('\0')
		.filter(Boolean)
		.map((entry) => {
			const [line = '', ...files] = entry.split('\n').filter(Boolean);
			return { line, message: line.slice(11), files };
		});
}

/**
 * The history of `file` (its path in the home) in these commits: the ones that
 * changed it, or that confirmed the record `id` (a confirm on an unchanged file
 * is an empty commit, which a path filter does not show).
 */
export const commitsOf = (commits: readonly HomeCommit[], file: string, id?: string): HomeCommit[] =>
	commits.filter(({ message, files }) => files.includes(file) || (id !== undefined && message.startsWith(`confirm ${id}:`)));
