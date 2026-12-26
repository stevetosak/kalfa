// What carries the Shared home between the Operator's machines, as the Core
// sees it (ADR 0004): the Core knows this interface alone, and the sync Module
// is behind it. A session start asks for it before it reads a layer, a rule or
// a Task Record, the one place where a Module runs ahead of the Core. A command
// asks for it when the Task that it names is not here (task-arrival.ts).
import type { Settings } from './settings.ts';

/** Unfinished code on another of the Operator's machines, which `kalfa sync pickup <branch>` brings here. */
export interface CodeElsewhere {
	machine: string;
	/** The key of its project. */
	project: string;
	branch: string;
}

/** The sync of this machine in words, for a session start and `kalfa setup doctor`. */
export interface SyncView {
	/** When a sync last came to its end, what waits here, and what stands in the way, for the agent. */
	line: string;
	/** The same in a few words, for the Operator's summary; none while something stands in the way, which the line says. */
	short?: string;
	/** The unfinished code of this machine that does not go to the others, with the reason, one line each. */
	held?: string[];
	/** What each of the Operator's other machines last said of itself, and the unfinished code there that is not here, one line each; none while there is no other. */
	machines?: string[];
	/** That code, for what is said of a Task whose branch is not here. */
	code?: CodeElsewhere[];
	/** The Tasks of workers and orchestrators that closed on another machine since the last session here. */
	closed?: string[];
}

/** The session that starts. */
export interface ArrivingSession {
	/** The project it is in, when that is a Shared one. */
	project?: string;
	/** Whether the Operator talks to it, so it hears what closed elsewhere. */
	withOperator: boolean;
}

export interface HomeSync {
	/** Takes in what the other machines sent, in the time that a session start has. It gives a fault as words and never throws one. */
	arrive(session: ArrivingSession): Promise<SyncView>;
	/** The same for a command that misses something here, but not again right after the last try. It gives what stands in the way, as the line of the view; none when all that they sent is here. */
	receive(): Promise<string | undefined>;
	/** What is known on this machine, without a sync. */
	view(): SyncView;
}

/** The sync of a machine with these settings, whose code is loaded only then; none on one that does not sync. */
export type HomeSyncOf = (env: NodeJS.ProcessEnv, settings: Settings) => Promise<HomeSync | undefined>;
