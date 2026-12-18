// What the memory Module searches (ADR 0002): the Memory records and the
// work that is no Task yet of what a session sees (the Notes of ADR 0006; in a
// home from before them the deferred items alone), the
// Task Records (the ones beside the open work, and the archive in the Memory
// home), the repository's tracked Markdown and the old archives.
// Each file becomes one or more chunks: a record, an item or a Note is one chunk, a Task Record
// one per Section, a Markdown file one per heading (long ones split again).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { globSync } from 'tinyglobby';
import { KalfaError } from '../../src/core/errors.ts';
import { deferredDir, layerTasksDir } from '../../src/core/memory/home.ts';
import { sessionContext } from '../../src/core/memory/session-layers.ts';
import { parseMemoryRecord } from '../../src/core/memory/record.ts';
import type { Project } from '../../src/core/project.ts';
import { parseRecord } from '../../src/core/task-record.ts';
import { archiveOf, markdownIn, readPlace, tasksLayer, taskStore } from '../../src/core/task-store.ts';
import { isClosed, nameOfNote } from '../../src/core/planner/note.ts';
import { formOf, notePathsIn, readNoteFile } from '../../src/core/planner/note-files.ts';
import { sessionPlaces } from '../../src/core/planner/note-places.ts';
import { parseItem } from '../planner/deferred.ts';

export const SOURCE_KINDS = ['memory', 'deferred', 'note', 'task', 'doc', 'archive'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export interface SourceFile {
	path: string;
	kind: SourceKind;
	/** For display: the path from the repository root, or the record's layer. */
	label: string;
	/** The path a reference names: from the repository root inside it, else absolute. */
	refPath: string;
	mtimeMs: number;
	size: number;
	/** A Task Record that left the Short-term window, or the copy of one, so it ranks with the archive. */
	archived?: boolean;
}

export interface Chunk {
	/** Unique in one index: the file and the chunk's number in it. */
	id: string;
	kind: SourceKind;
	title: string;
	text: string;
	/** Where to read it in full: `path:line`, or the kalfa command that shows it. */
	ref: string;
	/** For a Task Record chunk: the Task's id. */
	task?: string;
	/** For a Memory record chunk: its id and its layer's label, so a search can mark it used. */
	record?: RecordRef;
	/** A Memory record, a deferred item or a Note that is closed (it no longer holds), or an archived Task Record: it ranks with the archive. */
	closed?: boolean;
	/** The one machine a Memory record holds on. */
	machine?: string;
	/** The day (`YYYY-MM-DD`) a Memory record was last confirmed, or a Task Record last written; its use day starts here. */
	touched?: string;
}

/** A Memory record by its id and the label of its layer (`personal`, or the project key). */
export interface RecordRef {
	id: string;
	layer: string;
}

/** A Markdown file larger than this is not indexed (a generated page, a dump). */
const MAX_FILE_BYTES = 512 * 1024;
/** A chunk longer than this is split at a blank line. */
export const MAX_CHUNK_CHARS = 2000;

export interface SourceScope {
	project: Project | undefined;
	env: NodeJS.ProcessEnv;
	/** Archive globs from the repository root. */
	archives: readonly string[];
}

function statOf(path: string): { mtimeMs: number; size: number } | undefined {
	const stat = statSync(path, { throwIfNoEntry: false });
	return stat?.isFile() ? { mtimeMs: stat.mtimeMs, size: stat.size } : undefined;
}

const dayOf = (time: number) => new Date(time).toLocaleDateString('sv-SE');

function trackedMarkdown(root: string): string[] {
	const out = spawnSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' });
	if (out.status !== 0) throw new KalfaError(`git ls-files failed in ${root}: ${(out.stderr || out.error?.message || '').trim()}`);
	return out.stdout.split('\0').filter(Boolean);
}

/** Every file the index is made from, in a stable order; its stats are the index's fingerprint. */
export function listSources(scope: SourceScope): SourceFile[] {
	const files: SourceFile[] = [];
	const seen = new Set<string>();
	const root = scope.project?.root;
	const add = (path: string, kind: SourceKind, label: string, archived = false) => {
		if (seen.has(path)) return;
		const stat = statOf(path);
		if (!stat || stat.size > MAX_FILE_BYTES) return;
		seen.add(path);
		const inRepo = root !== undefined && !relative(root, path).startsWith('..');
		files.push({ path, kind, label, refPath: inRepo ? relative(root, path) : path, ...stat, ...(archived ? { archived } : {}) });
	};
	const { layers, projectLayer } = sessionContext(scope.env, scope.project);
	for (const layer of layers) {
		for (const name of markdownIn(layer.dir)) add(join(layer.dir, name), 'memory', layer.label);
		for (const name of markdownIn(deferredDir(layer))) add(join(deferredDir(layer), name), 'deferred', layer.label);
	}
	for (const place of sessionPlaces(scope.env, scope.project)) if (formOf(place.home) === 2) for (const path of notePathsIn(place)) add(path, 'note', place.label);

	const project = scope.project;
	if (!project || !projectLayer) return files;
	for (const { dir, name, archived } of taskFiles(project.root, scope.env)) {
		const path = join(dir, name);
		const inHome = relative(projectLayer.dir, path);
		add(path, 'task', inHome.startsWith('..') ? relative(project.root, path) : `memory home: ${inHome}`, archived);
	}
	for (const path of trackedMarkdown(project.root)) add(join(project.root, path), 'doc', path);
	const archives = scope.archives.length ? globSync([...scope.archives], { cwd: project.root, dot: true, absolute: true, onlyFiles: true }) : [];
	for (const path of archives.sort()) add(path, 'archive', relative(project.root, path));
	return files;
}

/**
 * The files of the repository's Task Records: the ones in Short-term memory,
 * and the archive. While the checkout still has its records itself, or has not
 * written one yet, the layer's `tasks/` holds copies, and the checkout's record
 * is the newer one of two.
 */
function taskFiles(root: string, env: NodeJS.ProcessEnv): { dir: string; name: string; archived: boolean }[] {
	const { main, layer, tasks } = taskStore(root, env);
	const home = layer ?? tasksLayer(env, main);
	const own = layer && !readPlace(env, main) ? [] : markdownIn(tasks);
	return [
		...own.map((name) => ({ dir: tasks, name, archived: false })),
		...[layerTasksDir(home), archiveOf(home).tasks].flatMap((dir) => markdownIn(dir).filter((name) => !own.includes(name)).map((name) => ({ dir, name, archived: true }))),
	];
}

interface MarkdownPiece {
	headings: string[];
	line: number;
	text: string;
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/;
const FENCE = /^[ \t]*(```|~~~)/;

/** Splits lines into pieces of at most `max` characters, at a blank line where it can. */
function splitLong(lines: string[], firstLine: number, max: number): { line: number; text: string }[] {
	const pieces: { line: number; text: string }[] = [];
	let start = 0;
	while (start < lines.length) {
		let end = start;
		let size = 0;
		let lastBlank = -1;
		while (end < lines.length && (end === start || size + lines[end]!.length + 1 <= max)) {
			size += lines[end]!.length + 1;
			if (!lines[end]!.trim() && end > start) lastBlank = end;
			end++;
		}
		if (end < lines.length && lastBlank > start) end = lastBlank;
		const text = lines.slice(start, end).join('\n').trim();
		if (text) pieces.push({ line: firstLine + start, text });
		start = end;
	}
	return pieces;
}

/** A Markdown text as pieces under their heading path; a heading inside a code fence is text. */
export function markdownPieces(text: string, max = MAX_CHUNK_CHARS): MarkdownPiece[] {
	const lines = text.replace(/\r\n/g, '\n').split('\n');
	const pieces: MarkdownPiece[] = [];
	let headings: string[] = [];
	// By level, so a file without a level-1 heading still nests right.
	const levels: (string | undefined)[] = [];
	let body: string[] = [];
	let bodyLine = 1;
	let fence: string | undefined;
	const flush = () => {
		for (const piece of splitLong(body, bodyLine, max)) pieces.push({ headings, ...piece });
	};
	lines.forEach((line, index) => {
		const fenceMark = FENCE.exec(line)?.[1];
		if (fenceMark && (!fence || fence === fenceMark)) fence = fence ? undefined : fenceMark;
		const heading = fence || fenceMark ? undefined : HEADING.exec(line);
		if (!heading) {
			body.push(line);
			return;
		}
		flush();
		const level = heading[1]!.length;
		levels.length = level - 1;
		levels[level - 1] = heading[2]!;
		headings = levels.filter((h): h is string => h !== undefined);
		// A heading alone still finds its section; its body follows.
		body = [line];
		bodyLine = index + 1;
	});
	flush();
	return pieces;
}

function memoryChunks(file: SourceFile, text: string): Chunk[] {
	const id = basename(file.path, '.md');
	const record = parseMemoryRecord(text, file.path, id);
	if (record.header.status === 'superseded') return [];
	const { status, machine } = record.header;
	const marks = [...(status === 'proposed' || status === 'closed' ? [status] : []), ...(machine ? [`on ${machine}`] : [])];
	const mark = marks.length ? ` (${marks.join(', ')})` : '';
	return [
		{
			id: `${file.path}#0`,
			kind: 'memory',
			title: `${record.header.type}${mark}: ${record.header.summary}`,
			text: record.body,
			ref: `kalfa memory show ${id} (${file.label})`,
			record: { id, layer: file.label },
			closed: status === 'closed',
			...(machine ? { machine } : {}),
			touched: record.header.confirmed,
		},
	];
}

function deferredChunks(file: SourceFile, text: string): Chunk[] {
	const id = basename(file.path, '.md');
	const { header, body } = parseItem(text, file.path, id);
	const mark = header.status === 'open' ? '' : ` (${header.status})`;
	return [
		{
			id: `${file.path}#0`,
			kind: 'deferred',
			title: `deferred${mark}: ${header.summary}`,
			text: [header.condition ? `When: ${header.condition}` : '', body].filter(Boolean).join('\n'),
			ref: `kalfa defer show ${id} (${file.label})`,
			closed: header.status !== 'open',
		},
	];
}

/** A topic is no work, so it is no hit. */
function noteChunks(file: SourceFile, text: string): Chunk[] {
	const read = readNoteFile(text, file.path);
	if (!('note' in read)) return [];
	const { id, state, words = [], body, goal, doneWhen, condition, closed } = read.note;
	const parts = [condition && `When: ${condition}`, ...words.map((one) => one.text), body, goal && `Goal: ${goal}`, doneWhen && `Done when: ${doneWhen}`, closed?.result && `Result: ${closed.result}`];
	return [
		{
			id: `${file.path}#0`,
			kind: 'note',
			title: `Note (${state}): ${nameOfNote(read.note)}`,
			text: parts.filter(Boolean).join('\n'),
			ref: `kalfa planner note show ${id} (${file.label})`,
			closed: isClosed(state),
		},
	];
}

function taskChunks(file: SourceFile, text: string): Chunk[] {
	const id = basename(file.path, '.md');
	const record = parseRecord(text, file.path, id);
	const parts = (map: Map<string, string>) => [...map].map(([name, body]) => `${name}: ${body}`).join('\n');
	const blocks = [...record.sections.map((s) => ({ title: s.title, parts: s.parts })), ...(record.close ? [{ title: 'Close', parts: record.close }] : [])];
	const lines = text.split('\n');
	return blocks.map((block, n) => {
		const heading = block.title === 'Close' ? '## Close' : `## Section: ${block.title}`;
		const line = lines.findIndex((l) => l.trim() === heading) + 1 || 1;
		return {
			id: `${file.path}#${n}`,
			kind: 'task' as const,
			title: `Task ${id} (${record.header.goal}): ${block.title}`,
			text: parts(block.parts),
			ref: `${file.refPath}:${line}`,
			task: id,
			...(file.archived ? { closed: true } : {}),
			touched: record.header.updated ? dayOf(Date.parse(record.header.updated)) : dayOf(file.mtimeMs),
		};
	});
}

function markdownChunks(file: SourceFile, text: string): Chunk[] {
	return markdownPieces(text).map((piece, n) => ({
		id: `${file.path}#${n}`,
		kind: file.kind,
		title: [file.label, ...piece.headings].join(' › '),
		text: piece.text,
		ref: `${file.refPath}:${piece.line}`,
	}));
}

/** The chunks of one file; a file kalfa cannot read as its kind gives none and is named in `problems`. */
export function chunksOf(file: SourceFile, problems: string[]): Chunk[] {
	try {
		const text = readFileSync(file.path, 'utf8');
		if (file.kind === 'memory') return memoryChunks(file, text);
		if (file.kind === 'deferred') return deferredChunks(file, text);
		if (file.kind === 'note') return noteChunks(file, text);
		if (file.kind === 'task') return taskChunks(file, text);
		return markdownChunks(file, text);
	} catch (error) {
		if (!(error instanceof KalfaError) && (error as NodeJS.ErrnoException).code === undefined) throw error;
		problems.push((error as Error).message);
		return [];
	}
}
