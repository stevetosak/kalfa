// The session host: the program that owns an agent session's terminal
// (booster; Herdr before it). The host's id of a session stays the same
// across /clear, while the harness's own session id changes, so it names
// "this session" across a Reset: the line of work (line-of-work.ts), a result
// that waits for a session (waiting-results.ts) and the Reset (the meter
// Module) are keyed by it. booster also keeps it when its core starts again and
// resumes the session; a session that ended gets no successor with its id.
import { z } from 'zod';

/** A session in its host, as a request thread and a Task Record name it: the host's name and its own id of the session (a booster session id, a Herdr pane). */
export const hostSessionSchema = z.strictObject({ host: z.enum(['booster', 'herdr']), id: z.string().min(1) });
export type HostSession = z.infer<typeof hostSessionSchema>;
export type HostName = HostSession['host'];

/** booster's session, from the environment booster gives the session. */
export const boosterSession = (env: NodeJS.ProcessEnv): HostSession | undefined => (env.BOOSTER_SESSION_ID && env.BOOSTER_SOCKET ? { host: 'booster', id: env.BOOSTER_SESSION_ID } : undefined);

/** Herdr's pane, from the environment Herdr gives the pane. */
export const herdrSession = (env: NodeJS.ProcessEnv): HostSession | undefined => (env.HERDR_ENV === '1' && env.HERDR_PANE_ID ? { host: 'herdr', id: env.HERDR_PANE_ID } : undefined);

/** The host session this runs in, from the environment alone (booster first: a booster session inside Herdr is booster's); the meter also checks that the host's program is there. */
export const hostSessionOf = (env: NodeJS.ProcessEnv): HostSession | undefined => boosterSession(env) ?? herdrSession(env);

/** Whether both name one session; an absent one is no session. */
export const sameSession = (a: HostSession | undefined, b: HostSession | undefined): boolean => !!a && !!b && a.host === b.host && a.id === b.id;

/** The host session as one file name part; the shim makes the same change (kalfa-hook.sh). */
export const hostTag = (session: HostSession): string => `${session.host}-${session.id.replace(/[^\w-]/g, '_')}`;
