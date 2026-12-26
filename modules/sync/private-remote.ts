// The proof that a remote is private (ADR 0004): its host refuses a read that
// comes without any login. Only that refusal proves it. A timeout, a network
// fault, a redirect or the page of a captive network says nothing.
import { type Deadline, timeLeft } from './limited-git.ts';
import type { Remote } from './remote.ts';
import { dropProof, noteProof, readProof } from './sync-folder.ts';
import type { Trouble } from './trouble.ts';

/** What the host said to a read without a login. */
export type OpenAnswer = 'refused' | 'open' | 'none';

/** Asks it; a test gives its own. */
export type AskWithoutLogin = (web: string, waitMs: number) => Promise<OpenAnswer>;

/** The first request of a git read over HTTPS, with no login, cookie or setting of the Operator. */
export const askWithoutLogin: AskWithoutLogin = async (web, waitMs) => {
	try {
		const answer = await fetch(`${web}/info/refs?service=git-upload-pack`, { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(waitMs) });
		await answer.body?.cancel();
		if (answer.ok) return 'open';
		return answer.status === 401 && answer.headers.has('www-authenticate') ? 'refused' : 'none';
	} catch {
		return 'none';
	}
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** The most a read without a login may take. */
const ASK_MS = 10_000;

/** Why nothing may go to a remote: it is open to everyone, or it could not be shown that it is not. */
export interface NotPrivate {
	outcome: 'refused' | 'failed';
	reason: string;
	trouble: Trouble;
}

/**
 * Asks whether the remote of `home` is private, before anything goes there:
 * once a day, and each time with `first`, before the push that makes the
 * branch. Nothing comes back when it is. A host that does not answer proves
 * nothing, but takes no earlier proof away.
 */
export async function provePrivate(home: string, { web, url }: Remote, { first = false, ask = askWithoutLogin, deadline = Infinity }: { first?: boolean; ask?: AskWithoutLogin; deadline?: Deadline } = {}): Promise<NotPrivate | undefined> {
	if (!web) return undefined;
	const proof = readProof(home);
	const known = !first && proof?.remote === url;
	if (known && Date.now() - Date.parse(proof.at) < DAY_MS) return undefined;
	const answer = await ask(web, Math.min(ASK_MS, Math.max(1, timeLeft(deadline))));
	if (answer === 'refused') {
		noteProof(home, { remote: url, at: new Date().toISOString() });
		return undefined;
	}
	if (answer === 'open') {
		dropProof(home);
		return { outcome: 'refused', trouble: { kind: 'remote' }, reason: `${web} answers a read without a login, so it is not private, and nothing is sent: make it private` };
	}
	return known ? undefined : { outcome: 'failed', trouble: { kind: 'offline' }, reason: `kalfa could not show that the remote is private, since ${web} gave no clear answer to a read without a login; nothing is sent before it does` };
}
