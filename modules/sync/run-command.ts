// `kalfa sync run` and `kalfa sync state`, the two that a program calls (ADR
// 0004): booster runs the first by itself, often and before the machine sleeps,
// and shows what both answer. A run receives and sends, and leaves what waits for
// a person as it is: only `kalfa sync now` finishes a repair or joins commits. The
// memory goes first and the code after it, so a short limit loses the code.
import { existsSync } from 'node:fs';
import { parseCommandArgs, UsageError } from '../../src/cli/command.ts';
import type { Io } from '../../src/cli/io.ts';
import { jsonOption, printJson, type SyncStateJson } from '../../src/cli/json.ts';
import { say } from '../../src/cli/output.ts';
import { hostWithin } from '../../src/core/agent-host.ts';
import { checkoutsOf } from '../../src/core/git.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { noteTurn } from './checkout-store.ts';
import { heldLine } from './code-words.ts';
import { followRules, type Run, type SyncDeps } from './command.ts';
import { sendMachine } from './machine-ref.ts';
import { syncState } from './state-document.ts';
import { syncHome } from './sync.ts';

/** The most that a run without a limit of its own takes, as one in the background does. */
const RUN_MS = 2 * 60_000;
/** What the start of kalfa and the answer take, inside the limit. */
const ANSWER_MS = 400;
/** How long a run without a limit waits for a lock: a look at it, as `kalfa sync state` takes, is over by then, and a sync is not. */
const LOOK_MS = 100;
/** The most that the session host has for an answer. */
const HOST_MS = 2_000;

function limitOf(text: string | undefined): number | undefined {
	if (text === undefined) return undefined;
	const seconds = Number(text);
	if (!(seconds >= 1)) throw new UsageError(`--limit is a number of seconds from 1 on, not '${text}'`);
	return seconds * 1000;
}

interface Asked {
	/** Look at every checkout of the Shared projects here, also where no turn ended. */
	code: boolean;
	/** How long it may take, the wait for another sync included. Without it that one is not waited for. */
	limitMs?: number;
}

/** What a run did, beside how the sync stands after it. */
type Did = Required<Pick<SyncStateJson, 'changed' | 'sent' | 'busy'>>;

async function runOnce(io: Io, { ask, writeRules, sharedCheckouts, hostOf }: SyncDeps, { code, limitMs }: Asked): Promise<Did> {
	const until = Date.now() + (limitMs === undefined ? RUN_MS : limitMs - ANSWER_MS);
	const left = () => Math.max(1, until - Date.now());
	const waitMs = () => (limitMs === undefined ? LOOK_MS : left());
	const result = await syncHome(io.env, { limitMs: left(), waitMs: waitMs(), ask });
	followRules(result, io, writeRules);
	const { outcome, trouble, changed, sent } = result;
	// A remote that was not reached a moment ago is not tried again, and without right settings there is none.
	if (['busy', 'off', 'failed'].includes(outcome) || trouble?.kind === 'settings') return { changed, sent, busy: outcome === 'busy' };
	const hostMs = () => Math.min(HOST_MS, left());
	if (code) {
		const home = twoHomes(io.env)!.shared;
		for (const { path } of sharedCheckouts(hostMs()).flatMap(checkoutsOf)) if (existsSync(path)) noteTurn(home, path);
	}
	const said = await sendMachine(io.env, { hostOf: hostOf ?? hostWithin(hostMs()), ask, branchSent: sent > 0, fetch: outcome !== 'synced', limitMs: left(), waitMs: waitMs(), codeMs: 0 });
	return { changed, sent, busy: said.outcome === 'busy' };
}

function print(io: Io, isJson: boolean | undefined, state: SyncStateJson): number {
	if (isJson) printJson(io, { ...state });
	else say(io, [words(state), ...(state['code-held'] ?? []).map(heldLine)].join('\n'));
	return 0;
}

function words({ syncs, state, block, reason, waiting }: SyncStateJson): string {
	if (!syncs) return 'This machine does not sync: kalfa sync init shows how it starts';
	const why = block ? [block.reason, block['way-out']].filter(Boolean).join('. ') : reason;
	return `The sync is ${state}${waiting ? `, ${waiting} waiting` : ''}${why ? `: ${why}` : ''}`;
}

export const run: Run = async (args, io, deps) => {
	const { values } = parseCommandArgs(args, { ...jsonOption, code: { type: 'boolean' }, limit: { type: 'string' } });
	const asked = { code: values.code ?? false, limitMs: limitOf(values.limit) };
	let did: Did | undefined;
	try {
		did = await runOnce(io, deps, asked);
	} catch (error) {
		// A fault of kalfa itself. The sync noted it, so the document says it too.
		io.err((error as Error).stack ?? String(error));
	}
	const state = syncState(io.env, did?.busy);
	return print(io, values.json, state.syncs && did ? { ...state, changed: did.changed, sent: did.sent } : state);
};

export const state: Run = async (args, io) => {
	const { values } = parseCommandArgs(args, jsonOption);
	return print(io, values.json, syncState(io.env));
};
