// The checkouts of this machine whose unfinished code goes to the others: a
// folder for each in the folder of the sync, with its last Code bundle and what
// came of the last look at it (look.ts). The end of a turn only leaves a mark
// there, so the process that sends knows where the turn was, also when another
// one is at work when it starts. A folder has the name that the checkout has for
// the other machines, which says nothing of its path.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { realPath } from '../../src/core/same-path.ts';
import { writeWhole } from '../../src/core/whole-file.ts';
import { codeSchema } from './code-bundle.ts';
import { pickedSchema } from './pickup-note.ts';
import { codeDir, ownRef, readJson, writeJson } from './sync-folder.ts';

const stateSchema = z.object({
	/** The root of the checkout. */
	path: z.string(),
	/** Its project, by the key. */
	project: z.string(),
	branch: z.string().optional(),
	/** The open Task on that branch. */
	task: z.string().optional(),
	/**
	 * `bundle`: it has unfinished code, and the bundle of it is here. `stopped`:
	 * it has, and no bundle can be made of it (`why`). `picked`: it still has what
	 * came from another machine. `done`: nothing there is unfinished.
	 */
	code: z.enum(['bundle', 'stopped', 'picked', 'done']),
	why: z.string().optional(),
	/** The code it had; none when nothing was unfinished or no bundle could be made. */
	has: codeSchema.optional(),
	/** What `kalfa sync pickup` last put on that branch. */
	picked: pickedSchema.optional(),
	/** What the quick look before it found (glance.ts); none when it has to be looked at in full again. */
	mark: z.string().optional(),
});
/** What came of the last look at a checkout. */
export type CheckoutState = z.infer<typeof stateSchema>;

export interface StoredCheckout {
	/** The name that the checkout has for the other machines. */
	id: string;
	/** Its folder here. */
	dir: string;
	path: string;
	/** Whether a turn ended there since the last look. */
	hasTurn: boolean;
	/** None before the first look. */
	state?: CheckoutState;
}

/** The form of a checkout's name: it becomes a part of a ref. */
export const CHECKOUT_ID = /^[0-9a-f]{12}$/;

/** The name of the checkout at `root`: made with the machine's own id, so a path that someone guesses proves nothing. */
export const checkoutId = (home: string, root: string): string => createHash('sha256').update(`${ownRef(home).id}\n${realPath(root)}`).digest('hex').slice(0, 12);

const turnPath = (dir: string): string => join(dir, 'turn');
const statePath = (dir: string): string => join(dir, 'checkout.json');

/** Notes that a turn ended in the checkout at `root`, so the next send looks at it. */
export const noteTurn = (home: string, root: string): void => writeWhole(turnPath(join(codeDir(home), checkoutId(home, root))), root);

/** The folder of the checkout at `root`, made when it is not there. */
export function checkoutDir(home: string, root: string): string {
	const dir = join(codeDir(home), checkoutId(home, root));
	mkdirSync(dir, { recursive: true });
	return dir;
}

function stored(home: string, id: string): StoredCheckout | undefined {
	const dir = join(codeDir(home), id);
	const state = readJson(statePath(dir), stateSchema);
	const hasTurn = hasTurnIn(dir);
	const path = state?.path ?? (hasTurn ? readFileSync(turnPath(dir), 'utf8') : undefined);
	return path === undefined ? undefined : { id, dir, path, hasTurn, ...(state && { state }) };
}

/** Every checkout that a look is or was needed for. */
export function storedCheckouts(home: string): StoredCheckout[] {
	const dir = codeDir(home);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((id) => CHECKOUT_ID.test(id))
		.sort()
		.flatMap((id) => stored(home, id) ?? []);
}

export const hasTurnIn = (dir: string): boolean => existsSync(turnPath(dir));
/** Whether a turn ended in some checkout since the last look at it. */
export const hasTurns = (home: string): boolean => storedCheckouts(home).some(({ hasTurn }) => hasTurn);

/** Takes the mark of a turn away: before the look, so a turn that ends during it leaves a new one. */
export const takeTurn = (dir: string): void => rmSync(turnPath(dir), { force: true });

export const noteCheckout = (dir: string, state: CheckoutState): void => writeJson(statePath(dir), state);

export const dropCheckout = (dir: string): void => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
