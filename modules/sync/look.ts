// Looks at the checkouts of this machine and makes the Code bundle of each one
// with unfinished code (ADR 0004). It runs where nobody waits for it. Only a
// checkout of a project that the sync list names at this moment is looked at, by
// the key of the checkout itself; what is kept of any other one goes. What stops
// one bundle stops no other one: the reason stays here, and the other machines
// hear only that there is work that did not go out.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { KalfaError } from '../../src/core/errors.ts';
import { currentBranch } from '../../src/core/git.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { isShared } from '../../src/core/memory/homes.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import { lastWrite, scanRecords } from '../../src/core/task-store.ts';
import { dropOldKept } from './apply-bundle.ts';
import { checkoutId, type CheckoutState, dropCheckout, hasTurnIn, noteCheckout, type StoredCheckout, storedCheckouts, takeTurn } from './checkout-store.ts';
import { type CodeBundle, type From, gitBundlePath, hasCode, isSameCode, readCodeBundle } from './code-bundle.ts';
import { gitIn } from './git-run.ts';
import type { HeldCode, OtherMachine } from './machines.ts';
import { makeCodeBundle } from './make-bundle.ts';
import { gitDirOf } from './move-worktree.ts';
import { forgetPicked, isAsPicked, type Picked, pickedOn } from './pickup-note.ts';

/** What the other machines get of a checkout: the manifest of its bundle and the file of its code, or that its code did not go out. */
export interface SentCheckout {
	id: string;
	manifest?: CodeBundle;
	/** None when origin has all of the work. */
	code?: string;
	held?: HeldCode;
}

/** The open Task on the branch, the one last written when there are more; none when its records cannot be read. */
function taskOn(root: string, branch: string | undefined, env: NodeJS.ProcessEnv): string | undefined {
	if (!branch) return undefined;
	const open = scanRecords(root, env).records.filter(({ header }) => header.status === 'open' && header.branch === branch);
	return open.sort((a, b) => lastWrite(b).getTime() - lastWrite(a).getTime())[0]?.id;
}

const fromOf = ({ machine, head, edits }: Picked): From => ({ machine, head, ...(edits && { edits }) });

/** Whether the machine that the code came from still has it, so it can move on to what the work became here. */
const isStillThere = (picked: Picked, others: readonly OtherMachine[]): boolean => !!others.find(({ name }) => name === picked.machine)?.code?.some(({ checkout, bundle }) => checkout === picked.checkout && !!bundle && isSameCode(bundle, picked));

async function stateOf(dir: string, root: string, project: string, env: NodeJS.ProcessEnv, others: readonly OtherMachine[]): Promise<CheckoutState> {
	const branch = currentBranch(root);
	const at = { path: root, project, ...(branch && { branch }) };
	try {
		const task = taskOn(root, branch, env);
		const gitDir = gitDirOf(gitIn(root));
		const picked = branch ? pickedOn(gitDir, branch) : undefined;
		const known = { ...at, ...(task && { task }), ...(picked && { picked }) };
		const evenPushed = !!picked && isStillThere(picked, others);
		dropOldKept(root);
		const result = await makeCodeBundle(root, dir, { task, ...(picked && { from: fromOf(picked) }), evenPushed });
		if (result.state === 'stopped') return { ...known, code: 'stopped', why: result.reason };
		if (result.state === 'nothing') {
			if (picked) forgetPicked(gitDir, branch!);
			return { ...at, code: 'done' };
		}
		// The machine that it came from has it. When that one is gone, this is the only one that can send it.
		const { head, edits } = result.bundle;
		const has = { head, ...(edits && { edits }) };
		if (isAsPicked(has, picked) && others.some(({ name }) => name === picked.machine)) return { ...known, code: 'picked', has };
		return { ...known, code: 'bundle', has };
	} catch (error) {
		// One checkout that kalfa cannot read is no reason to keep the others, or the mark of the machine, here.
		return { ...at, code: 'stopped', why: error instanceof KalfaError ? error.message : `a fault of kalfa itself: ${(error as Error).message}` };
	}
}

/** Looks at one checkout again; none when nothing is kept of it any more. */
async function look(home: string, { id, dir, path }: StoredCheckout, env: NodeJS.ProcessEnv, others: readonly OtherMachine[]): Promise<CheckoutState | undefined> {
	const project = existsSync(join(path, '.git')) && checkoutId(home, path) === id ? projectKey(mainCheckout(path)) : undefined;
	if (!project || !isShared(env, project)) {
		dropCheckout(dir);
		return undefined;
	}
	takeTurn(dir);
	const state = await stateOf(dir, path, project, env, others);
	noteCheckout(dir, state);
	return state;
}

function sentOf({ id, dir }: StoredCheckout, { project, branch, task, code }: CheckoutState): SentCheckout[] {
	if (code === 'stopped') return [{ id, held: { schema: 1, project, ...(branch && { branch }), ...(task && { task }) } }];
	if (code !== 'bundle') return [];
	const manifest = readCodeBundle(dir)!;
	return [{ id, manifest, ...(hasCode(manifest) && { code: gitBundlePath(dir) }) }];
}

/**
 * Looks at the checkouts where a turn ended and at those with unfinished code,
 * or at every one that is stored (`all`), after which the ones without go. Gives
 * what the other machines are to have, in the order of the names.
 */
export async function lookAtCheckouts(home: string, env: NodeJS.ProcessEnv, others: readonly OtherMachine[], all = false): Promise<SentCheckout[]> {
	const sent: SentCheckout[] = [];
	for (const checkout of storedCheckouts(home)) {
		if (checkout.state?.code === 'done' && !checkout.hasTurn && !all) continue;
		const state = await look(home, checkout, env, others);
		if (!state) continue;
		sent.push(...sentOf(checkout, state));
		if (state.code === 'done' && all && !hasTurnIn(checkout.dir)) dropCheckout(checkout.dir);
	}
	return sent;
}
