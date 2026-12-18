// The fast path: the `kalfa-hook` shim starts Node only when a handler can run.
// The events of the Core and the core Modules are built into the shim, each with
// the filter of the core Modules for it, if it has one. The Module events are in an
// event table: in a repository with `kalfa.yaml`, `.kalfa/events` (the
// machine's Modules and the project's); elsewhere the machine table in the
// cache folder (the machine's Modules alone). A table is rewritten when it is
// older than a file it is made from. One line per
// event, the name alone (always run), or the name, a tab and a regex that the
// raw payload must match (the Modules' filters joined; see ModuleDefinition),
// then optionally a tab and the context size from which Node runs anyway (the
// smallest `minContext`; the regex is empty when only that counts).
// An event a Module handles only on a wake here (`wakeOnly`) is in no table:
// the shim starts Node for it when the session's wake marker exists
// (core/wake.ts). A prompt also starts Node while a result waits for the session
// (core/waiting-results.ts), whatever the table says.
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CORE_EVENTS, type CoreEventName } from './events.ts';
import { type GateContext, handlesEvent, isWakeOnly, type ModuleDefinition } from './modules.ts';
import { machineCacheDir } from './machine-paths.ts';
import { privateDir } from './private-dir.ts';

export const EVENT_TABLE = 'events';

/** The Module's handler runs without a wake: the shim starts Node for it on its own. */
function shimRuns(module: ModuleDefinition, name: CoreEventName, context: GateContext | undefined): boolean {
	return handlesEvent(module, name, context) && !isWakeOnly(module, name, context);
}

/** The events a handler runs for here without a wake; `context` applies the Modules' `when` gates. */
export function handledEvents(modules: Iterable<ModuleDefinition>, context?: GateContext): CoreEventName[] {
	const list = [...modules];
	return CORE_EVENTS.filter((name) => list.some((m) => shimRuns(m, name, context)));
}

/** One event table line: the event, and its conditions unless a Module that handles it has none. */
function tableLine(name: CoreEventName, modules: ModuleDefinition[], context: GateContext | undefined): string {
	const handling = modules.filter((m) => shimRuns(m, name, context));
	if (handling.some((m) => m.filters?.[name] === undefined && m.minContext?.[name] === undefined)) return name;
	const filters = handling.flatMap((m) => (m.filters?.[name] === undefined ? [] : [`(${m.filters[name]})`]));
	const sizes = handling.flatMap((m) => (m.minContext?.[name] === undefined ? [] : [m.minContext[name]]));
	const line = `${name}\t${filters.join('|')}`;
	return sizes.length ? `${line}\t${Math.min(...sizes)}` : line;
}

/** The lines of an event table for `modules`, one per event that a handler runs for without a wake. */
export function eventTable(modules: Iterable<ModuleDefinition>, context?: GateContext): string[] {
	const list = [...modules];
	return handledEvents(list, context).map((name) => tableLine(name, list, context));
}

function writeTable(path: string, modules: Iterable<ModuleDefinition>, context: GateContext | undefined): string {
	writeFileSync(path, eventTable(modules, context).map((line) => `${line}\n`).join(''));
	return path;
}

/** Writes the repository's event table; returns its path. */
export function writeEventTable(root: string, modules: Iterable<ModuleDefinition>, context?: GateContext): string {
	return writeTable(join(privateDir(root), EVENT_TABLE), modules, context);
}

export function machineEventTablePath(env: NodeJS.ProcessEnv): string {
	return join(machineCacheDir(env), EVENT_TABLE);
}

/** Writes the machine's event table (the machine's Modules alone); returns its path. */
export function writeMachineEventTable(env: NodeJS.ProcessEnv, modules: Iterable<ModuleDefinition>, context?: GateContext): string {
	const path = machineEventTablePath(env);
	mkdirSync(join(path, '..'), { recursive: true });
	return writeTable(path, modules, context);
}

/**
 * The shim's rule: a table counts only when it exists and is newer than every
 * source that exists. Newer by whole seconds, because bash 3.2 (macOS) compares
 * no finer: a table of the same second as its source would start Node on every
 * event, and Node must then write it again instead of taking it for fresh.
 */
export function isTableFresh(table: string, sources: string[]): boolean {
	const mtime = (path: string) => {
		const ms = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
		return ms === undefined ? undefined : Math.floor(ms / 1000);
	};
	const at = mtime(table);
	if (at === undefined) return false;
	return sources.every((source) => {
		const sourceAt = mtime(source);
		return sourceAt === undefined || at > sourceAt;
	});
}
