// Active days (ADR 0003): the days with a commit or a session start in a
// repository. The age of a closed Task counts in them, so the days a project
// lies idle do not age its Tasks. git holds the commit days; kalfa records the
// session start days beside the Task Records (task-store.ts), one local date
// (YYYY-MM-DD) per line: in `active-days/` of the project's layer, one file per
// machine, so that no two machines write one file, and all of them are read. A
// repository whose records are still in `.kalfa/` has the file there. Two
// sessions that start at the same moment can both write the day; readers take
// each day once.
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KalfaError } from './errors.ts';
import { commitDays } from './git.ts';
import { thisMachine } from './machine-name.ts';
import { commitHome, type Layer } from './memory/home.ts';
import { stateDir, statePath } from './private-dir.ts';
import { changeStore, listRecords, type TaskStore, taskStore } from './task-store.ts';

const ACTIVE_DAYS = 'active-days';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** How long a session start waits for the home's lock to record its day. */
const MARK_WAIT_MS = 250;

const pad = (n: number) => String(n).padStart(2, '0');

/** The local date of `time`, as YYYY-MM-DD. */
export const localDay = (time: Date): string => `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;

/** The folder of a layer with the session start days of each machine, in a file of its name. */
export const layerDaysDir = (layer: Layer): string => join(layer.dir, ACTIVE_DAYS);

/** The days of a checkout whose Task Records are in its private folder. */
export const checkoutDays = (root: string): string => statePath(root, ACTIVE_DAYS);

/** The days in a file, sorted and each once. */
export const daysIn = (path: string): string[] => (existsSync(path) ? [...new Set(readFileSync(path, 'utf8').split('\n').filter((day) => DAY.test(day)))].sort() : []);

/** Checks the text of a file of days that came from another machine; a read passes over what is no day. */
export function checkDays(text: string, path: string): void {
	const other = text.split('\n').find((line) => line && !DAY.test(line));
	if (other !== undefined) throw new KalfaError(`${path}: '${other}' is no day (YYYY-MM-DD)`);
}

export const daysText = (days: readonly string[]): string => `${[...new Set(days)].sort().join('\n')}\n`;

/** The session start days recorded for a repository, on every machine. A repository that started in the home can have days in its private folder from before. */
function sessionDays({ main, layer }: TaskStore): string[] {
	const dir = layer && layerDaysDir(layer);
	return [...daysIn(checkoutDays(main)), ...(dir && existsSync(dir) ? readdirSync(dir).flatMap((machine) => daysIn(join(dir, machine))) : [])];
}

/**
 * Records that a session started on the local day of `now`, once per day. The
 * days are there to age Task Records, so a repository of the home that has none
 * records no day, also when copies of closed ones from another clone are there.
 * It never throws and waits only a moment for the home's lock: the session
 * report matters more than one day's record, and the commit days still count.
 */
export function markActiveDay(root: string, env: NodeJS.ProcessEnv, now = new Date()): void {
	try {
		const day = localDay(now);
		const store = taskStore(root, env);
		if (sessionDays(store).includes(day)) return;
		if (!store.layer) return appendFileSync(join(stateDir(root), ACTIVE_DAYS), `${day}\n`);
		const machine = thisMachine(env);
		if (!machine || !listRecords(root, env).length) return;
		changeStore(
			root,
			env,
			({ layer }) => {
				// A migration back that ran meanwhile; the next start records the day.
				if (!layer) return;
				const path = join(layerDaysDir(layer), machine);
				commitHome(layer.home, { write: [{ path, text: daysText([...daysIn(path), day]) }] }, `active day ${day} on ${machine} (${layer.label})`);
			},
			MARK_WAIT_MS,
		);
	} catch {
		// No private folder, or no write: that day's record is lost.
	}
}

/**
 * The Active days of the repository at `root`, sorted and each once: the
 * recorded session start days and the local days of its commits on every
 * branch. With `since` (YYYY-MM-DD), only that day and the later ones.
 */
export function activeDays(root: string, env: NodeJS.ProcessEnv, since?: string): string[] {
	const days = new Set([...sessionDays(taskStore(root, env)), ...commitDays(root, since)]);
	return [...days].filter((day) => DAY.test(day) && (since === undefined || day >= since)).sort();
}
