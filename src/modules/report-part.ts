// The parts that the session report is made of (core.ts), and the lists and texts
// in them that give way to the harness's cap (core/context-fit.ts).
import { type ContextPart, cutEnd, cutList } from '../core/context-fit.ts';

/** One part of the session report: what the agent reads, and a short summary the Operator sees. */
export interface ReportPart {
	context?: string;
	/** What of `context` can give way to the harness's cap. */
	gives?: ContextPart[];
	summary?: string;
	notice?: string;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A list that gives way to the harness's cap: its long lines first, then its last lines. */
export const givingList = (kind: ContextPart['kind'], text: string, what: string, show: string): ContextPart => ({ kind, text, what, show, shorten: (room) => cutList(text, room, show) });

/** A text that gives way from its end. */
export const givingEnd = (kind: ContextPart['kind'], text: string, what: string, show: string): ContextPart => ({ kind, text, what, show, shorten: (room) => cutEnd(text, room, show) });
