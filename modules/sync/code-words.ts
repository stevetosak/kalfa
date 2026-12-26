// What a machine says of unfinished code (ADR 0004): of the code on the other
// machines that is not here yet, with the command that brings it, and of the code
// here that could not go out, with the reason. All of it comes from this
// machine's own files, so a session start asks no remote for it.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CodeHeldJson } from '../../src/cli/json.ts';
import type { CodeElsewhere } from '../../src/core/home-sync.ts';
import { isShared, twoHomes } from '../../src/core/memory/homes.ts';
import { ago } from '../../src/core/recap.ts';
import { reasonLine } from './block-here.ts';
import { type CheckoutState, storedCheckouts } from './checkout-store.ts';
import { type CodeBundle, hasCode, isSameCode } from './code-bundle.ts';
import { type Machines, machinesOf, type OtherCode } from './machines.ts';

/** The unfinished code of one checkout, with the machine it is on. */
export type CodeThere = OtherCode & { machine: string };

/** What the last looks at the checkouts here found, of the Shared projects alone. */
const statesHere = (env: NodeJS.ProcessEnv): CheckoutState[] => storedCheckouts(twoHomes(env)!.shared).flatMap(({ state }) => (state && isShared(env, state.project) ? [state] : []));

/** Whether a checkout here has this code already, or went on from it. */
const isHere = (machine: string, checkout: string, bundle: CodeBundle, here: readonly CheckoutState[]): boolean =>
	here.some(({ has, picked }) => (has && isSameCode(has, bundle)) || (picked?.machine === machine && picked.checkout === checkout && isSameCode(picked, bundle)));

/** Whether what another machine says of a checkout is news here. Work that is all on origin is news only for the checkout that it went on from. */
function isNews({ machine, checkout, bundle, held }: CodeThere, env: NodeJS.ProcessEnv, here: readonly CheckoutState[]): boolean {
	const project = (bundle ?? held)?.project;
	if (project && !isShared(env, project)) return false;
	if (!bundle) return true;
	if (!hasCode(bundle)) return here.some(({ has }) => has && bundle.from && isSameCode(has, bundle.from));
	return !isHere(machine, checkout, bundle, here);
}

/** The unfinished code of the other machines that is not here, by machine and then the newest first; none on a machine that does not sync. */
export function codeThere(env: NodeJS.ProcessEnv, machines: Machines | undefined = machinesOf(env)): CodeThere[] {
	if (!machines) return [];
	const here = statesHere(env);
	return machines.others.flatMap(({ name, code = [] }) => code.map((found) => ({ ...found, machine: name }))).filter((found) => isNews(found, env, here));
}

/** The branches that another machine has unfinished code of, for the lines on a Task whose branch is not here. */
export const codeElsewhere = (there: readonly CodeThere[]): CodeElsewhere[] => there.flatMap(({ machine, bundle }) => (bundle && hasCode(bundle) ? [{ machine, project: bundle.project, branch: bundle.branch }] : []));

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** `app, branch feat/x (Task feat-x)`. */
export function placeWords({ project, branch, task }: { project: string; branch?: string; task?: string }): string {
	const on = branch ? `branch ${branch}` : 'on no branch';
	return `${project.slice(project.lastIndexOf('/') + 1)}, ${on}${task ? ` (Task ${task})` : ''}`;
}

/** `2 commits and edits`. */
export const codeWords = ({ commits, edits }: Pick<CodeBundle, 'commits' | 'edits'>): string => [commits ? `${plural(commits, 'commit')} that origin does not have` : '', edits ? 'edits' : ''].filter(Boolean).join(' and ');

/** How many files of the checkout there are not in the bundle, as the end of a line. */
function leftThere({ untracked, 'left-out': leftOut }: CodeBundle): string {
	const unknown = untracked.names.length + untracked.more;
	return [unknown ? `; ${plural(unknown, 'file')} that git does not know ${unknown === 1 ? 'is' : 'are'} there alone` : '', leftOut.length ? `; the content of ${plural(leftOut.length, 'file')} is not in it` : ''].join('');
}

/** What another machine has of a checkout, in one line, with the command. */
export function codeLine({ machine, bundle, held, problem }: CodeThere, now: Date): string {
	if (held) return `Unfinished code on ${machine} that did not go out: ${placeWords(held)}. kalfa sync away on ${machine} says why.`;
	if (!bundle) return `Unfinished code on ${machine} cannot be read here: ${problem}`;
	const command = `kalfa sync pickup ${bundle.branch}`;
	if (!hasCode(bundle)) return `The work here on ${placeWords(bundle)} went on on ${machine}, and origin has all of it. To bring the checkout here up to it: ${command}`;
	return `Unfinished code on ${machine}: ${placeWords(bundle)}: ${codeWords(bundle)}, as of ${ago(new Date(bundle.made), now)}${leftThere(bundle)}. To go on with it here: ${command}`;
}

/** The checkouts here whose unfinished code could not go out at the last look. One that is gone since has none. */
export const codeHeld = (env: NodeJS.ProcessEnv): CodeHeldJson[] =>
	statesHere(env).flatMap(({ code, project, path, branch, task, why }) => (code === 'stopped' && existsSync(join(path, '.git')) ? [{ project, path, branch, task, reason: reasonLine(why!) }] : []));

export const heldLine = (held: CodeHeldJson): string => `Unfinished code here that does not go to the other machines: ${placeWords(held)}, in ${held.path}: ${held.reason}.`;

/** The same as a line each. */
export const heldHere = (env: NodeJS.ProcessEnv): string[] => codeHeld(env).map(heldLine);
