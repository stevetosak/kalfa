// The claim of a Reset's waiter (reset.ts) on its host session: one Reset
// waits per session, and only for the conversation it was started in. When
// that conversation goes on (a prompt begins a turn, a compaction), the hook
// that sees it takes the claim away (handlers.ts). The waiter then no longer
// holds it and drops the Reset, and the next logical point can claim the
// session at once, also while the old waiter still sleeps.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { type HostSession, hostTag } from '../../src/core/host-session.ts';

/** The longest a waiter waits; a claim older than this is stale. */
export const CLAIM_MS = 2 * 60 * 60 * 1000;

/** `session`: the conversation (the harness's session id) the waiter resets. */
const claimSchema = z.object({ id: z.string(), session: z.string() });

const claimPath = (dir: string, host: HostSession) => join(dir, `reset-${hostTag(host)}.pending`);

function readClaim(dir: string, host: HostSession): z.infer<typeof claimSchema> | undefined {
	try {
		return claimSchema.safeParse(JSON.parse(readFileSync(claimPath(dir, host), 'utf8'))).data;
	} catch {
		return undefined;
	}
}

/** Claims the session for one waiter; the claim's id, or undefined when another waiter has the session and is not stale. */
export function claimReset(dir: string, host: HostSession, session: string, now: number): string | undefined {
	mkdirSync(dir, { recursive: true });
	const path = claimPath(dir, host);
	try {
		if (now - statSync(path).mtimeMs < CLAIM_MS) return undefined;
		rmSync(path, { force: true });
	} catch {
		// No claim yet.
	}
	const id = randomUUID();
	try {
		writeFileSync(path, JSON.stringify({ id, session }), { flag: 'wx' });
		return id;
	} catch {
		return undefined;
	}
}

export const holdsClaim = (dir: string, host: HostSession, id: string): boolean => readClaim(dir, host)?.id === id;

/** Gives the waiter's own claim back; the claim of a later waiter stays. */
export function releaseClaim(dir: string, host: HostSession, id: string): void {
	if (holdsClaim(dir, host, id)) rmSync(claimPath(dir, host), { force: true });
}

/** The conversation goes on past the point that started its Reset, so the Reset ends; another conversation's claim stays. */
export function endClaimOf(dir: string, host: HostSession, session: string): void {
	if (readClaim(dir, host)?.session === session) rmSync(claimPath(dir, host), { force: true });
}
