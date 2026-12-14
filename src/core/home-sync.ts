// What carries the Shared home between the Operator's machines, as the Core
// sees it (ADR 0004): the Core knows this interface alone, and the sync Module
// is behind it. A session start asks for it before it reads a layer, a rule or
// a Task Record, the one place where a Module runs ahead of the Core.
import type { Settings } from './settings.ts';

/** The sync of this machine in words, for a session start and `kalfa doctor`. */
export interface SyncView {
	/** When a sync last came to its end, what waits here, and what stands in the way, for the agent. */
	line: string;
	/** The same in a few words, for the Operator's summary; none while something stands in the way, which the line says. */
	short?: string;
}

export interface HomeSync {
	/** Takes in what the other machines sent, in the time that a session start has. It gives a fault as words and never throws one. */
	arrive(): Promise<SyncView>;
	/** What is known on this machine, without a sync. */
	view(): SyncView;
}

/** The sync of a machine with these settings, whose code is loaded only then; none on one that does not sync. */
export type HomeSyncOf = (env: NodeJS.ProcessEnv, settings: Settings) => Promise<HomeSync | undefined>;
