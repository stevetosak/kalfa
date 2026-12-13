// The session host: the program that owns an agent session's terminal
// (booster; Herdr before it). The host's id of a session stays the same
// across /clear, while the harness's own session id changes, so it names
// "this session" across a Reset: the line of work (line-of-work.ts), a result
// that waits for a session (waiting-results.ts) and the Reset (the meter
// Module) are keyed by it. booster also keeps it when its core starts again and
// resumes the session; a session that ended gets no successor with its id.
// Task Records and request threads can come from another machine (ADR 0004), so
// the name of a session has its machine too: this machine's host knows only its
// own sessions, and one of another machine that it does not list has not ended.
import { z } from 'zod';
import { thisMachine } from './machine-name.ts';
import { MACHINE_NAME } from './settings.ts';

/** A session in its host, as a request thread and a Task Record name it: the host's name, its own id of the session (a booster session id, a Herdr pane), and the machine it runs on; none in a name from before 2026-12-13. */
export const hostSessionSchema = z.strictObject({ host: z.enum(['booster', 'herdr']), id: z.string().min(1), machine: z.string().regex(MACHINE_NAME).optional() });
export type HostSession = z.infer<typeof hostSessionSchema>;
export type HostName = HostSession['host'];

/** The name of the session `id` of this machine's `host`. */
export function sessionHere(host: HostName, id: string, env: NodeJS.ProcessEnv): HostSession {
	const machine = thisMachine(env);
	return { host, id, ...(machine && { machine }) };
}

/** booster's session, from the environment booster gives the session. */
export const boosterSession = (env: NodeJS.ProcessEnv): HostSession | undefined => (env.BOOSTER_SESSION_ID && env.BOOSTER_SOCKET ? sessionHere('booster', env.BOOSTER_SESSION_ID, env) : undefined);

/** Herdr's pane, from the environment Herdr gives the pane. */
export const herdrSession = (env: NodeJS.ProcessEnv): HostSession | undefined => (env.HERDR_ENV === '1' && env.HERDR_PANE_ID ? sessionHere('herdr', env.HERDR_PANE_ID, env) : undefined);

/** The host session this runs in, from the environment alone (booster first: a booster session inside Herdr is booster's); the meter also checks that the host's program is there. */
export const hostSessionOf = (env: NodeJS.ProcessEnv): HostSession | undefined => boosterSession(env) ?? herdrSession(env);

/** Whether both name one session; an absent one is no session. One of the two is a session of this machine, so a name without a machine, from before 2026-12-13, counts as this machine's. */
export const sameSession = (a: HostSession | undefined, b: HostSession | undefined): boolean => !!a && !!b && a.host === b.host && a.id === b.id && (!a.machine || !b.machine || a.machine === b.machine);

/** Whether `session` runs on another machine, so this machine's host cannot say whether it lives; a name without a machine counts as this machine's. */
export function isElsewhere(session: HostSession | undefined, env: NodeJS.ProcessEnv): session is HostSession & { machine: string } {
	if (!session?.machine) return false;
	const here = thisMachine(env);
	return here !== undefined && session.machine !== here;
}

/** The session in words, with its machine when the name has it. */
export const sessionWords = ({ host, id, machine }: HostSession): string => `${host} session ${id}${machine ? ` on ${machine}` : ''}`;

/** The host session as one file name part; the shim makes the same change (kalfa-hook.sh). */
export const hostTag = (session: HostSession): string => `${session.host}-${session.id.replace(/[^\w-]/g, '_')}`;
