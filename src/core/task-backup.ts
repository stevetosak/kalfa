// The backup of a move of Task Records (task-migration.ts): one folder per run
// in kalfa's data folder, beside the Memory home and never in it. `checkout/`
// has the files of `.kalfa/` that moved, with their times, and `home/` what the
// Memory home held in their places. `backup.yaml` comes last, so a folder
// without it is no backup. It stays after the move and after the way back: the
// Operator removes it.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stringify } from 'yaml';
import { z } from 'zod';
import { machineDataDir } from './machine-paths.ts';
import { isProjectKey } from './memory/home.ts';
import { MACHINE_NAME } from './settings.ts';
import { checkoutTag } from './task-store.ts';
import { readVersioned, type VersionedFormat } from './versioned-file.ts';
import { writeWholeLocked } from './whole-file.ts';

const backupSchema = z.strictObject({
	schema: z.literal(1),
	checkout: z.string().min(1),
	key: z.string().refine(isProjectKey),
	home: z.string().min(1),
	/** The name of the machine, which the sessions and the file of Active days got. */
	machine: z.string().regex(MACHINE_NAME),
	at: z.iso.datetime(),
	/** Each file of the home that the move wrote, by its path there, with the sha256 of its text: what is still that text goes back as it was. */
	wrote: z.record(z.string(), z.string()),
	/** Each file it took away from its place in the home. */
	removed: z.array(z.string()),
	/** When the move was taken back. */
	undone: z.iso.datetime().optional(),
});
const backupFormat: VersionedFormat<z.infer<typeof backupSchema>> = { name: 'backup of Task Records', current: 1, schema: backupSchema };

export interface Backup extends Omit<z.infer<typeof backupSchema>, 'schema'> {
	dir: string;
}

const FILE = 'backup.yaml';

/** The folders of a layer that the Task Records of a repository fill. */
export const RECORD_FOLDERS = ['tasks', 'checkpoints', 'archive', 'active-days'] as const;

const backupsDir = (env: NodeJS.ProcessEnv, main: string): string => join(machineDataDir(env), 'task-backups', checkoutTag(main));

export const hashOf = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** The copy of a file of `.kalfa/`, and that of a file of the home, in the backup. */
export const fromCheckout = ({ dir }: Pick<Backup, 'dir'>, file: string): string => join(dir, 'checkout', file);
export const fromHome = ({ dir }: Pick<Backup, 'dir'>, file: string): string => join(dir, 'home', file);

/** When a file was last written, in seconds as utimesSync takes them: a Date would cut off what is below a millisecond. */
export const timeOf = (path: string): number => statSync(path).mtimeMs / 1000;

function write({ dir, ...backup }: Backup): void {
	writeWholeLocked(join(dir, FILE), stringify({ schema: 1, ...backup }));
}

/** Copies the files, each by its path below `checkout` and `home`, and writes the backup down. */
export function makeBackup(env: NodeJS.ProcessEnv, from: Omit<Backup, 'dir' | 'undone'>, files: { checkoutDir: string; checkout: readonly string[]; home: readonly string[] }): Backup {
	const dir = join(backupsDir(env, from.checkout), from.at.replace(/[:.]/g, '-'));
	const backup: Backup = { ...from, dir };
	// Private, as the home is.
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const copy = (source: string, to: string) => {
		mkdirSync(dirname(to), { recursive: true });
		copyFileSync(source, to);
		utimesSync(to, timeOf(source), timeOf(source));
	};
	for (const file of files.checkout) copy(join(files.checkoutDir, file), fromCheckout(backup, file));
	for (const file of files.home) copy(join(from.home, file), fromHome(backup, file));
	write(backup);
	return backup;
}

export function readBackup(dir: string): Backup | undefined {
	const read = readVersioned(join(dir, FILE), backupFormat);
	if (!read) return undefined;
	const { schema: _, ...backup } = read;
	return { ...backup, dir };
}

/** The last backup of `main` that was not taken back: the one of its move, or of one that stopped before its end. */
export function lastBackup(env: NodeJS.ProcessEnv, main: string): Backup | undefined {
	const dir = backupsDir(env, main);
	const runs = existsSync(dir) ? readdirSync(dir).sort().reverse() : [];
	return runs.flatMap((run) => readBackup(join(dir, run)) ?? []).find((backup) => !backup.undone);
}

export const markUndone = (backup: Backup): void => write({ ...backup, undone: new Date().toISOString() });

/** Whether the file at `path` is still what the move wrote there. */
export const isAsWritten = ({ home, wrote }: Backup, file: string): boolean => {
	const path = join(home, file);
	return Object.hasOwn(wrote, file) && existsSync(path) && hashOf(readFileSync(path)) === wrote[file];
};
