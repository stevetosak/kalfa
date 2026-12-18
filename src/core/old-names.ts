// How often each old name of a command ran on this machine in the last days
// (ADR 0007): the old names end when no machine uses one any more. A use is
// one byte in a file for its day and name, so two processes that count at the
// same moment lose nothing, and the arguments are never written.
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { localDay } from './active-days.ts';
import { machineCacheDir } from './machine-paths.ts';

/** For how many days a use is kept and shown. */
export const OLD_NAME_DAYS = 14;

export interface OldNameUse {
	name: string;
	count: number;
	/** The day of the last use. */
	last: string;
}

const usesDir = (env: NodeJS.ProcessEnv): string => join(machineCacheDir(env), 'old-names');

function firstDay(now: Date): string {
	const first = new Date(now);
	first.setDate(first.getDate() - OLD_NAME_DAYS + 1);
	return localDay(first);
}

const foldersIn = (dir: string): string[] => {
	try {
		return readdirSync(dir).sort();
	} catch {
		return [];
	}
};

/** Counts one use of `name`. The command runs all the same where the count cannot be written. */
export function countOldName(env: NodeJS.ProcessEnv, name: string, now = new Date()): void {
	const dir = usesDir(env);
	const today = join(dir, localDay(now));
	try {
		if (mkdirSync(today, { recursive: true })) {
			for (const day of foldersIn(dir)) if (day < firstDay(now)) rmSync(join(dir, day), { recursive: true, force: true });
		}
		appendFileSync(join(today, name), '.');
	} catch {
		// A count is no reason to stop the work.
	}
}

/** The old names that ran here in the last days, by name. */
export function oldNamesUsed(env: NodeJS.ProcessEnv, now = new Date()): OldNameUse[] {
	const uses = new Map<string, OldNameUse>();
	for (const day of foldersIn(usesDir(env)).filter((name) => name >= firstDay(now))) {
		for (const name of foldersIn(join(usesDir(env), day))) {
			const count = (uses.get(name)?.count ?? 0) + statSync(join(usesDir(env), day, name)).size;
			uses.set(name, { name, count, last: day });
		}
	}
	return [...uses.values()].sort((a, b) => a.name.localeCompare(b.name));
}
