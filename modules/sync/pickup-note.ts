// What `kalfa sync pickup` keeps in the git folder of a checkout: for each branch the
// code of another machine that it put on there last, and the move that it is in
// the middle of. A worktree has a git folder of its own, so its note goes with
// it. The note of a move is written before the first file changes and goes with
// the last step, so a pickup that was killed is known by it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeWhole } from '../../src/core/whole-file.ts';
import { type Code, codeSchema, fromSchema, isSameCode } from './code-bundle.ts';

export const pickedSchema = z.strictObject({
	...fromSchema.shape,
	/** The checkout on that machine, by the name it has there (checkout-store.ts). */
	checkout: z.string().min(1),
});
/** Code that came from another machine. */
export type Picked = z.infer<typeof pickedSchema>;

const moveSchema = z.strictObject({
	branch: z.string().min(1),
	/** What was there. */
	old: codeSchema,
	/** What comes. */
	to: pickedSchema,
});
export type Move = z.infer<typeof moveSchema>;

const noteSchema = z.strictObject({ move: moveSchema.optional(), branches: z.record(z.string(), pickedSchema) });
type PickupNote = z.infer<typeof noteSchema>;

const notePath = (gitDir: string): string => join(gitDir, 'kalfa-pickup.json');

function readNote(gitDir: string): PickupNote {
	let text: string;
	try {
		text = readFileSync(notePath(gitDir), 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { branches: {} };
		throw error;
	}
	return noteSchema.parse(JSON.parse(text));
}

const writeNote = (gitDir: string, note: PickupNote): void => writeWhole(notePath(gitDir), `${JSON.stringify(note, undefined, '\t')}\n`);

/** What pickup last put on the branch here. */
export const pickedOn = (gitDir: string, branch: string): Picked | undefined => readNote(gitDir).branches[branch];

/** Whether anything of another machine is on a branch of this checkout, or on its way there. */
export function hasPicked(gitDir: string): boolean {
	const { move, branches } = readNote(gitDir);
	return !!move || Object.keys(branches).length > 0;
}

/** The move that began in this checkout and did not end. One that the branch went away from by hand is over: the files are the Operator's again. */
export function moveIn(gitDir: string, at: { branch?: string; head: string }): Move | undefined {
	const { move } = readNote(gitDir);
	return move && move.branch === at.branch && [move.old.head, move.to.head].includes(at.head) ? move : undefined;
}

export const noteMove = (gitDir: string, move: Move): void => writeNote(gitDir, { ...readNote(gitDir), move });

/** The code of `picked` is on the branch now, and no move is under way. */
export function notePicked(gitDir: string, branch: string, picked: Picked): void {
	const { branches } = readNote(gitDir);
	writeNote(gitDir, { branches: { ...branches, [branch]: picked } });
}

/** The branch has nothing more to do with the code of another machine. */
export function forgetPicked(gitDir: string, branch: string): void {
	const { [branch]: gone, ...branches } = readNote(gitDir).branches;
	if (gone) writeNote(gitDir, { ...readNote(gitDir), branches });
}

/** Whether the checkout still has what pickup put on it. */
export const isAsPicked = (code: Code, picked: Picked | undefined): picked is Picked => picked !== undefined && isSameCode(code, picked);
