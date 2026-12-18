// The threads that go along when projects become Shared ones (`kalfa sync add`,
// `kalfa sync init`): a thread lies in the home of both its Agents (ADR 0004), so one moves
// when neither of them is the Agent of a Local project any more. The sync list
// says which Agent that is, not the registry it is in: of two projects that the
// list shares, one moves first, and the thread with it.
import { relative } from 'node:path';
import { ownersOf, readRegistry } from '../../src/core/agents.ts';
import { KalfaError } from '../../src/core/errors.ts';
import type { TwoHomes } from '../../src/core/memory/homes.ts';
import { listShares } from '../../src/core/sync-list.ts';
import { isLive, scanThreads, threadPath } from './threads.ts';

/**
 * The threads of the Local home that move with the projects `keys`, by their path
 * in the home. A live thread with the Agent of a Local project stops the share:
 * afterwards one of its two sides could not read it.
 */
export function threadsToShare({ shared, local, list }: TwoHomes, keys: readonly string[]): string[] {
	const here = readRegistry(local);
	const own = keys.flatMap((key) => ownersOf(here, key)).map((agent) => agent.name);
	const listed = here.filter((agent) => agent.store && listShares(list, agent.store)).map((agent) => agent.name);
	const sharedNames = new Set([...readRegistry(shared).map((agent) => agent.name), ...own, ...listed]);
	const { threads, problems } = scanThreads([local]);
	if (problems.length) throw new KalfaError(`nothing was moved: ${problems.join('; ')}`);
	const stays = (name: string) => !sharedNames.has(name);
	const parted = threads.filter((t) => isLive(t) && [t.from.agent, t.to].some((name) => own.includes(name)) && (stays(t.from.agent) || stays(t.to)));
	if (parted.length) {
		throw new KalfaError(`nothing was moved: a live request thread cannot lie between a Shared and a Local project: ${parted.map((t) => `${t.id} (${t.from.agent} → ${t.to})`).join(', ')}; end each one first (kalfa agents request done or drop)`);
	}
	return threads.filter((t) => !stays(t.from.agent) && !stays(t.to)).map((t) => relative(local, threadPath(local, t.id)));
}
