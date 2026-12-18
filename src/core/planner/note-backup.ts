// The backup of a move to Notes (ADR 0006): one folder per home and move in
// kalfa's data folder, beside the Memory homes and never in one, so it stays on
// this machine. It has each old file as it was, byte for byte, and what it
// became. `move.json` is written before the home is touched, so a run that was
// killed is known to the next one. Nothing deletes a backup.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { machineDataDir } from '../machine-paths.ts';
import { readVersioned, type VersionedFormat } from '../versioned-file.ts';
import { writeWholeLocked } from '../whole-file.ts';

const movedFile = z.strictObject({
	/** The old file, by its path in the home. */
	old: z.string().min(1),
	/** The file that it became, which can be the same. */
	note: z.string().min(1),
	/** The copy of the old file, by its path in the backup. */
	copy: z.string().min(1),
	/** The version of the Note as the move wrote it: while it has that one, nobody changed it. */
	version: z.string().min(1),
});
export type MovedFile = z.infer<typeof movedFile>;

const backupSchema = z.strictObject({
	schema: z.literal(1),
	home: z.string().min(1),
	/** `moving` and `returning` are a run that did not come to its end, `returned` a move that was taken back. */
	state: z.enum(['moving', 'moved', 'returning', 'returned']),
	files: z.array(movedFile),
	/** The machines that the Operator named for the move: booster's name, then kalfa's. */
	machines: z.record(z.string(), z.string()),
	/** The versions of the Notes that the way back started from, by their paths in the home. */
	returning: z.record(z.string(), z.string()).optional(),
});
const backupFormat: VersionedFormat<z.infer<typeof backupSchema>> = { name: 'backup of a move to Notes', current: 1, schema: backupSchema };

export interface NoteBackup extends Omit<z.infer<typeof backupSchema>, 'schema'> {
	dir: string;
}

const FILE = 'move.json';

const backupsDir = (env: NodeJS.ProcessEnv): string => join(machineDataDir(env), 'note-backups');

/** The backup of the move of this home that was not taken back; none when there is no such move. */
export function openBackup(env: NodeJS.ProcessEnv, home: string): NoteBackup | undefined {
	const all = backupsDir(env);
	if (!existsSync(all)) return undefined;
	const dirs = readdirSync(all).sort().reverse().map((name) => join(all, name));
	for (const dir of dirs.filter((dir) => existsSync(join(dir, FILE)))) {
		const { schema: _, ...backup } = readVersioned(join(dir, FILE), backupFormat)!;
		if (backup.home === home && backup.state !== 'returned') return { dir, ...backup };
	}
	return undefined;
}

export function writeBackup({ dir, ...backup }: NoteBackup): void {
	writeWholeLocked(join(dir, FILE), `${JSON.stringify({ schema: 1, ...backup }, undefined, 2)}\n`);
}

const stampOf = (at: Date): string => at.toISOString().replace(/[:.]/g, '-');

function copyInto(dir: string, from: string, to: string): string {
	const copy = join(dir, to);
	mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
	copyFileSync(from, copy);
	return to;
}

export interface Run {
	files: readonly Omit<MovedFile, 'copy'>[];
	/** The files that booster keeps on this machine. */
	boardFiles: readonly string[];
	machines: ReadonlyMap<string, string>;
}

/**
 * Copies the files that a run is to move into the backup of this home, with those
 * that booster keeps on this machine, and writes the run down. A run that goes on
 * after a killed one, or after a move that is there, adds to the same backup, in a
 * folder of its own, so no copy is ever written over.
 */
export function backUp(env: NodeJS.ProcessEnv, home: string, open: NoteBackup | undefined, { files, boardFiles, machines }: Run, now: Date): NoteBackup {
	const dir = open?.dir ?? join(backupsDir(env), `${stampOf(now)}-${basename(home)}`);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const run = stampOf(now);
	const copied = files.map((file) => ({ ...file, copy: copyInto(dir, join(home, file.old), join(run, 'home', file.old)) }));
	for (const path of boardFiles) copyInto(dir, path, join(run, 'booster', basename(path)));
	const isNew = new Set(copied.map(({ note }) => note));
	const backup: NoteBackup = { dir, home, state: 'moving', files: [...(open?.files ?? []).filter(({ note }) => !isNew.has(note)), ...copied], machines: { ...open?.machines, ...Object.fromEntries(machines) } };
	writeBackup(backup);
	return backup;
}

export const copyOf = ({ dir }: NoteBackup, { copy }: MovedFile): string => join(dir, copy);

/** Whether the old file is still what the backup has. */
export const isAsBefore = (backup: NoteBackup, file: MovedFile): boolean => {
	const path = join(backup.home, file.old);
	return existsSync(path) && readFileSync(path).equals(readFileSync(copyOf(backup, file)));
};
