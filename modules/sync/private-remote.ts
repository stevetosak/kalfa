// The proof that a remote is private (ADR 0004): its host refuses a read that
// comes without any login. Only that refusal proves it. A timeout, a network
// fault, a redirect or the page of a captive network says nothing.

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
