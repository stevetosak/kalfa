// What stands in the way of a sync, for a program (ADR 0004): the kind of it,
// said at the place that stops the sync and kept beside the words for a person,
// so nobody has to read it back out of a text. A block waits for a person. What
// passes by itself does not, and it proves nothing about a block: a laptop that
// wakes without a network is as blocked as it was before.
import { z } from 'zod';
import { KalfaError } from '../../src/core/errors.ts';
import { HomeBusy } from '../../src/core/memory/home-lock.ts';

export const BLOCK_KINDS = [
	/** The Shared home has a newer format than this kalfa knows. */
	'old-kalfa',
	/** Two texts have to be joined. */
	'merge',
	/** The secret scan found something in what waits. */
	'secret',
	/** A file here cannot be read. */
	'file',
	/** The remote is not private, is not there, or refuses the key or the push. */
	'remote',
	/** Two machines have one name. */
	'name',
	/** The settings or the Shared home are not right. */
	'settings',
	'other',
] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

/** `offline`: the remote did not answer or did not take it. `moment`: another process wrote or sent at the same time. */
const PASSING_KINDS = ['offline', 'moment'] as const;
export type PassingKind = (typeof PASSING_KINDS)[number];

export interface Trouble {
	kind: BlockKind | PassingKind;
	/** The files that it is about, by their paths in the home. */
	files?: string[];
}

/** An error of the sync that says what kind it is. */
export class SyncFault extends KalfaError {
	readonly trouble: Trouble;
	constructor(trouble: Trouble, message: string) {
		super(message);
		this.trouble = trouble;
	}
}

/** The kind of what ended a sync; one that says none is for a person to look at. */
export function troubleOf(error: unknown): Trouble {
	if (error instanceof HomeBusy) return { kind: 'moment' };
	return (error as { trouble?: Trouble }).trouble ?? { kind: 'other' };
}

const time = z.iso.datetime({ offset: true });

export const blockSchema = z.object({
	kind: z.enum(BLOCK_KINDS),
	reason: z.string(),
	/** What a person does about it, where the reason does not say so. */
	wayOut: z.string().optional(),
	files: z.array(z.string()).optional(),
	/** When it began. */
	since: time,
});
export type Block = z.infer<typeof blockSchema>;

/** The steps of a sync, in their order: what is in the home here, what comes from the remote, and what goes there. */
const STEPS = ['home', 'take', 'send'] as const;
export type Step = (typeof STEPS)[number];

export const blocksSchema = z.object({ home: blockSchema.optional(), take: blockSchema.optional(), send: blockSchema.optional() });
/** What waits for a person, by the step that it stops. */
export type Blocks = z.infer<typeof blocksSchema>;

export const passingSchema = z.object({ kind: z.enum(PASSING_KINDS), reason: z.string() });
/** Why the last try did not come to its end, when the next one goes on by itself. */
export type Passing = z.infer<typeof passingSchema>;

/** What the last try leaves of a step or of a whole run. */
export interface Found {
	block?: Block;
	passing?: Passing;
}

const isPassing = (kind: Trouble['kind']): kind is PassingKind => PASSING_KINDS.some((passing) => passing === kind);

const isSameBlock = (a: Pick<Block, 'kind' | 'files'>, b: Pick<Block, 'kind' | 'files'>): boolean => a.kind === b.kind && JSON.stringify(a.files ?? []) === JSON.stringify(b.files ?? []);

/** What `trouble` is, with its words: a block that was there `before` keeps the time when it began. */
export function foundOf({ kind, files }: Trouble, words: { reason: string; wayOut?: string }, before: readonly (Block | undefined)[], now = new Date()): Found {
	if (isPassing(kind)) return { passing: { kind, reason: words.reason } };
	const block = { kind, reason: words.reason, ...(words.wayOut && { wayOut: words.wayOut }), ...(files?.length && { files: [...new Set(files)].sort() }) };
	return { block: { ...block, since: before.find((known) => known && isSameBlock(known, block))?.since ?? now.toISOString() } };
}

/** The blocks after a sync that ended at `step`: the steps before it are free, and a later one is as it was. Without a `block` of its own the step keeps the one it had. */
export function blocksAt(step: Step, before: Blocks, block: Block | undefined): Blocks {
	const left = STEPS.slice(STEPS.indexOf(step)).flatMap((at) => (before[at] ? [[at, before[at]] as const] : []));
	return { ...Object.fromEntries(left), ...(block && { [step]: block }) };
}

/** The one that is told: the first step that is not free. */
export const firstBlock = (blocks: Blocks = {}): Block | undefined => STEPS.map((step) => blocks[step]).find((block) => block !== undefined);
