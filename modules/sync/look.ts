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
import type { TaskRecord } from '../../src/core/task-record.ts';
import { lastWrite, scanRecords } from '../../src/core/task-store.ts';
import { dropOldKept } from './apply-bundle.ts';
import { checkoutId, type CheckoutState, dropCheckout, hasTurnIn, noteCheckout, noteTurn, type StoredCheckout, storedCheckouts, takeTurn } from './checkout-store.ts';
import { type CodeBundle, type From, gitBundlePath, hasCode, isSameCode, readCodeBundle } from './code-bundle.ts';
import { gitIn } from './git-run.ts';
import { type Glance, glanceAt } from './glance.ts';
import { type Deadline, timeLeft } from './limited-git.ts';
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

const fromOf = ({ machine, head, edits }: Picked): From => ({ machine, head, ...(edits && { edits }) });

/** Whether the machine that the code came from still has it, so it can move on to what the work became here. */
const isStillThere = (picked: Picked, others: readonly OtherMachine[]): boolean => !!others.find(({ name }) => name === picked.machine)?.code?.some(({ checkout, bundle }) => checkout === picked.checkout && !!bundle && isSameCode(bundle, picked));

/** What of the machine a look asks for, once for all the checkouts of a repository. */
class Machine {
	readonly home: string;
	readonly env: NodeJS.ProcessEnv;
	readonly others: readonly OtherMachine[];
	private readonly projects = new Map<string, string | undefined>();
	private readonly tasks = new Map<string, readonly TaskRecord[]>();

	constructor(home: string, env: NodeJS.ProcessEnv, others: readonly OtherMachine[]) {
		this.home = home;
		this.env = env;
		this.others = others;
	}

	/** The project of the checkout at `root`, when it is a Shared one. */
	sharedProject(root: string): string | undefined {
		const main = mainCheckout(root);
		if (!this.projects.has(main)) {
			const key = projectKey(main);
			this.projects.set(main, isShared(this.env, key) ? key : undefined);
		}
		return this.projects.get(main);
	}

	/** The open Task on the branch, the one last written when there are more; none when its records cannot be read. */
	taskOn(root: string, branch: string | undefined): string | undefined {
		if (!branch) return undefined;
		const main = mainCheckout(root);
		if (!this.tasks.has(main)) this.tasks.set(main, scanRecords(root, this.env).records.filter(({ header }) => header.status === 'open'));
		const open = this.tasks.get(main)!.filter(({ header }) => header.branch === branch);
		return open.sort((a, b) => lastWrite(b).getTime() - lastWrite(a).getTime())[0]?.id;
	}
}

/** The full look. `mark`: what the quick one before it found. */
async function stateOf(dir: string, root: string, project: string, machine: Machine, mark: string | undefined): Promise<CheckoutState> {
	const { others } = machine;
	const branch = currentBranch(root);
	const at = { path: root, project, ...(branch && { branch }) };
	const marked = { ...at, ...(mark && { mark }) };
	try {
		const task = machine.taskOn(root, branch);
		const gitDir = gitDirOf(gitIn(root));
		const picked = branch ? pickedOn(gitDir, branch) : undefined;
		const known = { ...marked, ...(task && { task }), ...(picked && { picked }) };
		const evenPushed = !!picked && isStillThere(picked, others);
		dropOldKept(root);
		const result = await makeCodeBundle(root, dir, { task, ...(picked && { from: fromOf(picked) }), evenPushed });
		if (result.state === 'stopped') return { ...known, code: 'stopped', why: result.reason };
		if (result.state === 'nothing') {
			if (picked) forgetPicked(gitDir, branch!);
			return { ...marked, code: 'done' };
		}
		// The machine that it came from has it. When that one is gone, this is the only one that can send it.
		const { head, edits } = result.bundle;
		const has = { head, ...(edits && { edits }) };
		if (isAsPicked(has, picked) && others.some(({ name }) => name === picked.machine)) return { ...known, code: 'picked', has };
		return { ...known, code: 'bundle', has };
	} catch (error) {
		// One checkout that kalfa cannot read is no reason to keep the others, or the mark of the machine, here. It has no mark, so the next send looks again.
		return { ...at, code: 'stopped', why: error instanceof KalfaError ? error.message : `a fault of kalfa itself: ${(error as Error).message}` };
	}
}

/** Whether something holds; not where its files cannot be read, since only a full look says why. */
function holds(check: () => boolean): boolean {
	try {
		return check();
	} catch (error) {
		if (error instanceof KalfaError) return false;
		throw error;
	}
}

const isBundleThere = (dir: string): boolean => holds(() => readCodeBundle(dir) !== undefined);

/** Whether what the last look left is still all there is to say: nothing changed in the checkout since, nor the Task that it works on. */
function isAsLeft({ dir, path, state }: StoredCheckout, project: string, { mark, branch, isFinished }: Glance, machine: Machine): boolean {
	if (state?.mark !== mark || state.project !== project || (state.code === 'bundle' && !isBundleThere(dir))) return false;
	return isFinished || state.code === 'done' || holds(() => state.task === machine.taskOn(path, branch));
}

/** What a push needs at the least, so no look begins with less time than this left. */
export const PUSH_MS = 1_000;

/**
 * Looks at one checkout again, and in full only where the quick look says that
 * there is something to see. Without the time for it, it counts as the last look
 * found it, if there was one, and the mark of its turn stays for the next send.
 */
async function look(checkout: StoredCheckout, project: string, machine: Machine, until: Deadline): Promise<CheckoutState | undefined> {
	const { dir, path, hasTurn, state: before } = checkout;
	const isLate = () => timeLeft(until) < PUSH_MS;
	if (isLate()) return before;
	// Before the look, so a turn that ends during it leaves a new mark.
	takeTurn(dir);
	const glance = await glanceAt(path);
	if (glance && isAsLeft(checkout, project, glance, machine)) return before;
	if (!glance?.isFinished && isLate()) {
		if (hasTurn) noteTurn(machine.home, path);
		return before;
	}
	const state: CheckoutState = glance?.isFinished ? { path, project, branch: glance.branch!, mark: glance.mark, code: 'done' } : await stateOf(dir, path, project, machine, glance?.mark);
	noteCheckout(dir, state);
	return state;
}

function sentOf({ id, dir }: StoredCheckout, { project, branch, task, code }: CheckoutState): SentCheckout[] {
	if (code === 'stopped') return [{ id, held: { schema: 1, project, ...(branch && { branch }), ...(task && { task }) } }];
	if (code !== 'bundle') return [];
	const manifest = readCodeBundle(dir)!;
	return [{ id, manifest, ...(hasCode(manifest) && { code: gitBundlePath(dir) }) }];
}

export interface Looks {
	/** Every checkout that is stored, after which the ones without unfinished code go. */
	all?: boolean;
	/** When the send has to be done. */
	until?: Deadline;
}

/**
 * Looks at the checkouts where a turn ended and at those with unfinished code,
 * or at every one that is stored. Gives what the other machines are to have, in
 * the order of the names.
 */
export async function lookAtCheckouts(home: string, env: NodeJS.ProcessEnv, others: readonly OtherMachine[], { all = false, until = Infinity }: Looks = {}): Promise<SentCheckout[]> {
	const machine = new Machine(home, env, others);
	const isThere = ({ id, path }: StoredCheckout) => existsSync(join(path, '.git')) && checkoutId(home, path) === id;
	const asked = storedCheckouts(home).flatMap((checkout) => {
		if (checkout.state?.code === 'done' && !checkout.hasTurn && !all) return [];
		const project = isThere(checkout) ? machine.sharedProject(checkout.path) : undefined;
		if (project) return [{ checkout, project }];
		dropCheckout(checkout.dir);
		return [];
	});
	const looks = await sideBySide(asked, ({ checkout, project }) => look(checkout, project, machine, until));
	return asked.flatMap(({ checkout }, at) => {
		const state = looks[at];
		if (!state) return [];
		const sent = state.code !== 'bundle' || isBundleThere(checkout.dir) ? sentOf(checkout, state) : [];
		if (state.code === 'done' && all && !hasTurnIn(checkout.dir)) dropCheckout(checkout.dir);
		return sent;
	});
}

/** How many checkouts are looked at side by side: enough that forty quick looks take part of a second, and few enough to leave the machine to the Operator. */
const AT_ONCE = 4;

/** What `work` gives for each of `items`, in their order. */
async function sideBySide<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
	const done: R[] = [];
	const left = items.entries();
	const next = async (): Promise<void> => {
		for (const [at, item] of left) done[at] = await work(item);
	};
	await Promise.all(Array.from({ length: AT_ONCE }, next));
	return done;
}
