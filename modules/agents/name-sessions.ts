// The sessions in request threads get the name of this machine when the Task
// Records of one of its Agents' repositories move into the Memory home (`kalfa
// planner task migrate`): a name from before 2026-12-13 has no machine and counts as
// the one of whoever reads it, and the home can go to another machine.
import type { HostSession } from '../../src/core/host-session.ts';
import type { NameThreadSessions } from '../../src/core/task-migration.ts';
import { renderThread, scanThreads, type Thread, threadPath } from './threads.ts';

/** The threads of the Agents `agents` in which a session has no machine, with this one's name in each. A file that is no valid thread stays as it is. */
export const nameThreadSessions: NameThreadSessions = (home, agents, machine) =>
	scanThreads([home]).threads.flatMap((thread) => {
		if (![thread.from.agent, thread.to].some((name) => agents.includes(name))) return [];
		const { thread: named, count } = nameSessions(thread, machine);
		if (!count) return [];
		return [{ path: threadPath(home, thread.id), text: renderThread(named), line: `in the Memory home, request thread ${thread.id}: ${count} session${count === 1 ? ' is' : 's are'} on ${machine}` }];
	});

function nameSessions(thread: Thread, machine: string): { thread: Thread; count: number } {
	let count = 0;
	const named = <T extends HostSession | undefined>(session: T): T => {
		if (!session || session.machine) return session;
		count++;
		return { ...session, machine };
	};
	const { from, taker, sessions } = thread;
	const next: Thread = { ...thread, from: { ...from, ...(from.session && { session: named(from.session) }) } };
	if (taker) next.taker = named(taker);
	if (sessions) next.sessions = { ...(sessions.asker && { asker: named(sessions.asker) }), ...(sessions.receiver && { receiver: named(sessions.receiver) }) };
	return { thread: next, count };
}
