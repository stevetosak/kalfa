import type { ContextPart } from './context-fit.ts';
import type { Section } from './task-record.ts';

// The harness-neutral moments of a session. An Adapter turns a harness hook
// into one of these; Modules handle them and never see a harness payload.

export const CORE_EVENTS = ['session.start', 'prompt.submit', 'command.before', 'tool.after', 'compact.before', 'compact.after', 'turn.end', 'section.close', 'task.close'] as const;

export type CoreEventName = (typeof CORE_EVENTS)[number];

export function isCoreEventName(name: string): name is CoreEventName {
	return (CORE_EVENTS as readonly string[]).includes(name);
}

interface EventBase {
	/** The Harness the session runs in, e.g. `claude`. */
	harness: string;
	cwd: string;
	sessionId?: string;
	/** The session transcript; only from an Adapter with the `transcript` Capability. */
	transcript?: string;
	/** The event comes from a subagent, which has a context of its own. */
	subagent?: boolean;
}

export type SessionStartSource = 'startup' | 'resume' | 'clear' | 'compact' | 'fork';

/** What started a compaction: `manual` (the Operator), `auto` (the harness, near the limit or after idle time), or a harness's own word. */
export type CompactTrigger = string;

export type CoreEvent = EventBase &
	(
		| { name: 'session.start'; source: SessionStartSource }
		| { name: 'prompt.submit'; prompt: string }
		/** A shell command the agent is about to run. */
		| { name: 'command.before'; command: string }
		/** `durationMs`: how long the tool ran, without the wait for an approval. */
		| { name: 'tool.after'; tool: string; durationMs?: number }
		/** The harness is about to summarise the session; `instructions`: what the Operator typed after /compact. */
		| { name: 'compact.before'; trigger: CompactTrigger; instructions?: string }
		/** The harness has summarised the session; `summary` replaces the conversation from now on. */
		| { name: 'compact.after'; trigger: CompactTrigger; summary: string }
		/** The agent has ended its turn. The shim runs its handlers apart from the harness, so nothing that they give back reaches anyone. */
		| { name: 'turn.end' }
		/**
		 * Raised by `kalfa planner section close` after the Section is written. `switch`: the work moves on, so Auto mode
		 * resets the session when the turn ends, and the session goes on by itself.
		 */
		| { name: 'section.close'; task: string; record: string; section: Section; switch?: boolean }
		/** Raised by `kalfa planner task close` after the record is closed. */
		| { name: 'task.close'; task: string; record: string }
	);

/** What a handler gives back. Each part is optional. */
export interface HandlerResult {
	/** Text the agent reads; on `compact.before`, what the summary must keep. */
	context?: string;
	/** The parts of `context` that can give way when the context of all handlers passes the harness's cap (context-fit.ts). */
	gives?: readonly ContextPart[];
	/** Stops the action, with the reason the agent reads. Honoured on `prompt.submit` and `command.before`. */
	block?: string;
	/** With `block` on `prompt.submit`: the prompt is answered by the hook and is not kept in the session. */
	quiet?: boolean;
	/**
	 * Ends the agent's turn, with the reason the Operator reads. Honoured on `tool.after`, and on `prompt.submit`, where
	 * no turn starts and the prompt stays in the session with the reason. A `block` there gives the text back as
	 * unsent in some harnesses (Claude Code), which holds the prompts the session host has waiting.
	 */
	stop?: string;
	/** Text for the Operator only. */
	notice?: string;
	/** Asks the shim to start Node on the next `event` of this session; the handler gets `data` back in `HandlerContext.wake` (core/wake.ts). */
	wake?: { event: CoreEventName; data?: Readonly<Record<string, string>> };
	/**
	 * Context that can come with a later event as well. The Dispatcher asks for it after every handler has run,
	 * and not when one of them blocks or stops the event; `room` is what the others leave of the harness's cap, in characters.
	 */
	background?: (room: number) => Background | undefined;
}

/** What a handler adds in the room that is left. */
export interface Background {
	context?: string;
	notice?: string;
	/** Runs once the harness has the output, so what was given is taken away then and not before. */
	given?: () => void;
}

/** The merged result of all handlers for one event. */
export interface DispatchResult {
	context: string[];
	/** What the context lost to stay under the harness's cap, in one line, which the agent reads too. */
	cut?: string;
	block: string[];
	/** Every block asked to be quiet. */
	quiet: boolean;
	stop: string[];
	notice: string[];
	/** What the one who hands the result to the harness runs after it (`Background.given`). */
	given: (() => void)[];
}

/** The context of all handlers as one text, the one a harness's cap counts. */
export const contextText = (context: readonly string[]): string => context.join('\n\n');

export const BLOCKING_EVENTS: ReadonlySet<CoreEventName> = new Set(['prompt.submit', 'command.before']);
export const STOPPING_EVENTS: ReadonlySet<CoreEventName> = new Set(['tool.after', 'prompt.submit']);
