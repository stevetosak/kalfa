// The context of one hook under the harness's cap. Past the cap a harness cuts
// the context itself: Claude Code shows the agent only the first 2,000 of
// 12,000 characters, and what stood after them is lost with no word. So each
// handler names the parts of its context that can give way and the command that
// shows each one, and the Dispatcher shortens them here, in one order over all
// Modules, until everything fits; one last line tells the agent what was cut.
// What has no such part stays whole: the Agent and the role's way of working,
// and the short lines on the session's own Task.
import { cutText } from './cut-text.ts';
import { contextText } from './events.ts';
import { oneLine } from './one-line.ts';

/**
 * What gives way, the first one first. A list that one command shows again goes
 * before what the session works on, and rules go last, since they bind from the
 * first step, also an agent that does not look them up.
 */
export const GIVE_ORDER = [
	/** The open Plans: an overview, and the Task of a session names its own Plan. */
	'plans',
	/** The open Tasks of other sessions. */
	'tasks',
	/** What the first prompt's search found; the same search finds it again. */
	'recall',
	/** The Root Hubs and index lines: the maps of what the search finds. */
	'memory',
	/** Where the work stood, after days away. */
	'recap',
	/** The request threads of the session's Agent, or its own. */
	'threads',
	/** The Handoff of the Task the session goes on with; it is only cut, and says where to read it whole. */
	'handoff',
	'rules',
] as const;

/** A part of a handler's context that can give way. */
export interface ContextPart {
	kind: (typeof GIVE_ORDER)[number];
	/** The part as it stands in the handler's context. */
	text: string;
	/** What it is, for the line that says what was cut: `the open Plans`. */
	what: string;
	/** The command that shows it whole. */
	show: string;
	/** The part in at most `room` characters, or the least that still says what it is and where to read it. */
	shorten: (room: number) => string;
}

/** What one Module adds to the context of an event. */
export interface ModuleContext {
	module: string;
	context: string;
	gives?: readonly ContextPart[];
}

export interface FittedContext {
	texts: string[];
	/** What was cut and the commands that show it, in one line; it is the last of `texts` too. */
	cut?: string;
}

const cutLine = (cuts: readonly string[], cap: number): string => `Cut here to stay under the harness's cap of ${cap} characters: ${cuts.join('; ')}. Run the command when the work needs the rest.`;

/** The contexts of all Modules in at most `cap` characters, the line on what was cut included. */
export function fitContext(contexts: readonly ModuleContext[], cap: number = Number.POSITIVE_INFINITY): FittedContext {
	const texts = contexts.map(({ context }) => context);
	if (contextText(texts).length <= cap) return { texts };
	const cuts: string[] = [];
	const whole = () => [...texts.filter(Boolean), cutLine(cuts, cap)];
	const over = () => contextText(whole()).length - cap;

	const gives = contexts.flatMap(({ gives = [] }, at) => gives.map((part) => ({ part, at })));
	gives.sort((a, b) => GIVE_ORDER.indexOf(a.part.kind) - GIVE_ORDER.indexOf(b.part.kind));
	for (const { part, at } of gives) {
		cuts.push(`${part.what} (${part.show})`);
		const short = part.shorten(Math.max(0, part.text.length - over()));
		if (short.length < part.text.length) texts[at] = texts[at]!.split(part.text).join(short);
		else cuts.pop();
		if (cuts.length && over() <= 0) return { texts: whole(), cut: cutLine(cuts, cap) };
	}

	// What is left has no part to give, so the longest text loses its end: less than what the harness would cut.
	while (over() > 0 && texts.some(Boolean)) {
		const at = texts.reduce((longest, text, n) => (text.length > texts[longest]!.length ? n : longest), 0);
		cuts.push(`the end of what the Module ${contexts[at]!.module} says`);
		texts[at] = cutText(texts[at]!, Math.max(0, texts[at]!.length - over()));
	}
	return { texts: whole(), cut: cutLine(cuts, cap) };
}

const restLine = (show: string) => `… cut here; whole: ${show}`;

/** The start of `text` in at most `room` characters, for a text whose end matters least. */
export function cutEnd(text: string, room: number, show: string): string {
	const rest = restLine(show);
	return [cutText(text, Math.max(0, room - rest.length - 1)), rest].filter(Boolean).join('\n');
}

/** The most characters of a line in a list that gives way, the longest first. */
const LINE_CUTS = [240, 160, 100];

const cutListLine = (line: string, max: number): string => {
	const indent = /^\s*/.exec(line)![0];
	return indent + oneLine(line, max - indent.length);
};

/** A list in at most `room` characters: its long lines lose their end first, then the last lines go. The first line, which says what the list is, always stays. */
export function cutList(text: string, room: number, show: string): string {
	const [head = '', ...lines] = text.split('\n');
	const rest = restLine(show);
	let short: string[] = [];
	for (const max of LINE_CUTS) {
		short = lines.map((line) => cutListLine(line, max));
		const list = [head, ...short, rest].join('\n');
		if (list.length <= room) return list;
	}
	const left = room - head.length - rest.length - 1;
	let used = 0;
	const kept = short.filter((line) => (used += line.length + 1) <= left);
	return [head, ...kept, rest].join('\n');
}
