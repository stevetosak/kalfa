// What waits for a person on this machine, as every place says it: the line of a
// session start, the error of a command that misses a Task (view.ts), and the
// document for another program (state-document.ts). It comes from this machine's
// own files, without a sync.
import { KalfaError } from '../../src/core/errors.ts';
import { homeFormat, newerFormat } from '../../src/core/memory/home-format.ts';
import { oneLine } from '../../src/core/one-line.ts';
import { commitOf, homeGit } from './home-git.ts';
import { newerAt } from './merge.ts';
import { REMOTE_REF } from './remote-home.ts';
import { readState, type Stop, type SyncState } from './sync-folder.ts';
import { stopWords } from './sync.ts';
import { type Block, firstBlock } from './trouble.ts';

/** A reason can hold what git said, or name every file that cannot be read. */
const REASON_MAX = 300;
export const reasonLine = (text: string): string => oneLine(text, REASON_MAX);

/** What a person does about a merge that waits. */
export const JOIN = 'kalfa sync now shows both texts and what to do';

export const stopBlock = (stop: Stop): Block => ({ kind: 'merge', reason: stopWords(stop), wayOut: JOIN, files: stop.files.map(({ path }) => path).sort(), since: stop.at });

/** Whether the home here, or the one on the remote as it was last seen, is in a format that is too new for this kalfa. */
function isTooNew(home: string): boolean {
	const git = homeGit(home);
	try {
		return newerFormat(homeFormat(home)) !== undefined || (commitOf(git, REMOTE_REF) !== undefined && newerAt(git, REMOTE_REF) !== undefined);
	} catch (error) {
		if (error instanceof KalfaError) return true;
		throw error;
	}
}

/** What the last sync noted, without a format that was too new for the kalfa of then: an update ends that at once, and not with the next sync. */
export function stateHere(home: string): SyncState {
	const state = readState(home);
	const { blocks = {}, fault } = state;
	const old = [blocks.home, blocks.take].filter((block) => block?.kind === 'old-kalfa');
	if (!old.length || isTooNew(home)) return state;
	const still = (block: Block | undefined) => (old.includes(block) ? undefined : block);
	return { ...state, fault: old.some((block) => block!.reason === fault) ? undefined : fault, blocks: { ...blocks, home: still(blocks.home), take: still(blocks.take) } };
}

/** The block of the branch, the one that holds up the most first. A merge that waits is not in it: it has its own file. */
export const branchBlock = ({ blocks }: SyncState): Block | undefined => firstBlock(blocks);
