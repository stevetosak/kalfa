// The core Module planner: the work data of every repository. At session start
// it gives the count of the open deferred items of the layers the session sees
// (ADR 0002, amendment 2026-11-08; ADR 0003: a count, not the list, so that the
// list cannot grow the session report), and the wake for a continue word. `kalfa
// defer list` and /kalfa-status show the items. The Plans, Tasks and the Recap in
// the session report are in session-report.ts, the continue word in continue.ts,
// the handlers of a compaction in compaction.ts; the skills are the rest.
import type { CoreEvent, HandlerResult } from '../../src/core/events.ts';
import { sessionLayers } from '../../src/core/memory/session-layers.ts';
import type { Handler, HandlerContext, ModuleDefinition } from '../../src/core/modules.ts';
import { plural } from '../../src/modules/report-part.ts';
import { compactAfter, compactBefore } from './compaction.ts';
import { continueWord, firstPromptWake } from './continue.ts';
import { scanDeferred } from './deferred.ts';

interface LayerCount {
	layer: string;
	open: number;
	withCondition: number;
}

/** The one line the agent gets: how many items wait, in which layer, and how many have a condition to report. */
function countLine(counts: readonly LayerCount[]): string {
	const total = counts.reduce((n, c) => n + c.open, 0);
	const conditions = counts.reduce((n, c) => n + c.withCondition, 0);
	const perLayer = counts.map((c) => `${c.layer} ${c.open}`).join(', ');
	const withCondition = conditions ? `; ${conditions} with a condition` : '';
	return `Deferred items: ${total} open (${perLayer}${withCondition}). The list: kalfa defer list. The Operator takes one on; a condition is only something to report, it never starts the work.`;
}

/** The open deferred items of the layers that the session sees, and the files that are none. */
function deferredReport(context: HandlerContext): Pick<HandlerResult, 'context' | 'notice'> {
	const counts: LayerCount[] = [];
	const problems: string[] = [];
	for (const layer of sessionLayers(context.env, context.project)) {
		const scan = scanDeferred(layer);
		problems.push(...scan.problems);
		const open = scan.items.filter((item) => item.header.status === 'open');
		if (open.length) counts.push({ layer: layer.name, open: open.length, withCondition: open.filter((item) => item.header.condition).length });
	}
	const total = counts.reduce((n, c) => n + c.open, 0);
	const notice = [total ? `kalfa: planner: ${plural(total, 'deferred item')}` : undefined, problems.length ? `kalfa: deferred items left out: ${problems.join('; ')}` : undefined]
		.filter(Boolean)
		.join('\n');
	return { ...(total && { context: countLine(counts) }), ...(notice && { notice }) };
}

function sessionStart(event: CoreEvent, context: HandlerContext): HandlerResult | undefined {
	if (event.name !== 'session.start' || event.subagent) return undefined;
	const wake = context.project && firstPromptWake(context.project, context.env, event.source);
	const result = { ...deferredReport(context), ...(wake && { wake }) };
	return Object.keys(result).length ? result : undefined;
}

/** Without a task list the Section stays in the record only. */
const taskListMapping: Handler = (event, { capabilities }) => {
	if (event.name !== 'section.close' || !capabilities.has('task-list')) return undefined;
	return { context: `Task list: mark the item for "${event.section.title}" completed.` };
};

export const plannerModule = {
	name: 'planner',
	kind: 'core',
	handlers: { 'session.start': sessionStart, 'prompt.submit': continueWord, 'compact.before': compactBefore, 'compact.after': compactAfter, 'section.close': taskListMapping },
	wakeOnly: { 'prompt.submit': true },
} satisfies ModuleDefinition;
