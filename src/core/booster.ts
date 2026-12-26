// booster's command line, as kalfa calls it: the meter's Reset drives a session
// through it (modules/meter/host.ts), and `kalfa setup doctor` reads its Project list
// to check that each repository has one owner (ADR 0005).
import { execFileSync } from 'node:child_process';
import { KalfaError } from './errors.ts';

export type BoosterExec = (args: string[]) => string;

/** booster, which gets no answer out after `timeout` ms; it can wait for its core for as long as it likes without one. */
export const boosterWithin =
	(timeout?: number): BoosterExec =>
	(args) =>
		execFileSync('booster', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout });

export const boosterCli: BoosterExec = boosterWithin();

/** One project of booster's Project list. */
export interface BoosterProject {
	name: string;
	dir: string;
}

/** booster's Project list; `undefined` when booster is not installed. */
export function boosterProjects(exec: BoosterExec = boosterCli): BoosterProject[] | undefined {
	let out: string;
	try {
		out = exec(['project', 'list', '-json']);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
		throw new KalfaError(`booster project list failed: ${(error as Error).message}`);
	}
	let data: unknown;
	try {
		data = JSON.parse(out);
	} catch {
		throw new KalfaError('booster project list -json printed no JSON');
	}
	const projects = (data as { projects?: unknown }).projects;
	if (!Array.isArray(projects)) throw new KalfaError('booster project list -json has no projects list');
	return projects.flatMap((p: { name?: unknown; dir?: unknown }) => (typeof p.name === 'string' && typeof p.dir === 'string' ? [{ name: p.name, dir: p.dir }] : []));
}
