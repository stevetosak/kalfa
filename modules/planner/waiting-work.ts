// The line at a session start on the work that has no Task yet: how many Notes
// are in the inbox, deferred and ready, per layer (ADR 0006), or in a home from
// before them how many deferred items are open (ADR 0002, amendment 2026-11-08;
// ADR 0003: a count, not the list, so that the list cannot grow the session
// report). `kalfa planner note list`, `kalfa defer list` and /kalfa-status show
// the work itself.
import type { HandlerContext } from '../../src/core/modules.ts';
import type { HandlerResult } from '../../src/core/events.ts';
import { sessionLayers } from '../../src/core/memory/session-layers.ts';
import { isClosed, NOTE_STATES } from '../../src/core/planner/note.ts';
import { formOf, scanNotes } from '../../src/core/planner/note-files.ts';
import { sessionPlaces } from '../../src/core/planner/note-places.ts';
import { plural } from '../../src/modules/report-part.ts';
import { scanDeferred } from './deferred.ts';

/** What one form of the work has to say. */
interface Report {
	context?: string;
	/** How much is open, for the Operator's line. */
	open?: string;
	/** The files that were left out. */
	problems: string[];
}

const withCondition = (n: number): string => (n ? `; ${n} with a condition` : '');
const A_CONDITION = 'a condition is only something to report, it never starts the work.';

function deferredReport(context: HandlerContext, isOld: (home: string) => boolean): Report {
	const scans = sessionLayers(context.env, context.project).filter(({ home }) => isOld(home)).map((layer) => {
		const { items, problems } = scanDeferred(layer);
		return { layer: layer.name, open: items.filter(({ header }) => header.status === 'open'), problems };
	});
	const open = scans.flatMap((scan) => scan.open);
	const problems = scans.flatMap((scan) => scan.problems);
	if (!open.length) return { problems };
	const perLayer = scans.flatMap(({ layer, open }) => (open.length ? [`${layer} ${open.length}`] : [])).join(', ');
	const conditions = withCondition(open.filter(({ header }) => header.condition).length);
	return { context: `Deferred items: ${open.length} open (${perLayer}${conditions}). The list: kalfa defer list. The Operator takes one on; ${A_CONDITION}`, open: plural(open.length, 'deferred item'), problems };
}

const OPEN_STATES = NOTE_STATES.filter((state) => !isClosed(state));

function notesReport(context: HandlerContext, isOld: (home: string) => boolean): Report {
	const places = sessionPlaces(context.env, context.project).filter(({ home }) => !isOld(home));
	const { notes, faults } = scanNotes(places);
	const open = notes.filter(({ value }) => !isClosed(value.state));
	const problems = faults.map(({ why }) => why);
	if (!open.length) return { problems };
	const perPlace = places.flatMap((place) => {
		const states = OPEN_STATES.flatMap((state) => {
			const n = open.filter((note) => note.place === place && note.value.state === state).length;
			return n ? [`${n} ${state}`] : [];
		});
		return states.length ? [`${place.layer === 'project' ? 'project' : place.label}: ${states.join(', ')}`] : [];
	});
	const conditions = withCondition(open.filter(({ value }) => value.state === 'deferred' && value.condition).length);
	return { context: `Notes, work that is no Task yet: ${open.length} open (${perPlace.join('; ')}${conditions}). The list: kalfa planner note list. The Operator alone makes one ready, and it is closed (done, dropped) on their word; ${A_CONDITION}`, open: plural(open.length, 'open Note'), problems };
}

/** The open work of what the session sees, and the files that are none. */
export function waitingWork(context: HandlerContext): Pick<HandlerResult, 'context' | 'notice'> {
	const forms = new Map<string, boolean>();
	const isOld = (home: string): boolean => {
		const known = forms.get(home) ?? formOf(home) === 1;
		forms.set(home, known);
		return known;
	};
	const [items, notes] = [deferredReport(context, isOld), notesReport(context, isOld)];
	const said = [items.context, notes.context].filter(Boolean).join('\n');
	const notice = [
		...[items.open, notes.open].flatMap((open) => (open ? [`kalfa: planner: ${open}`] : [])),
		...(items.problems.length ? [`kalfa: deferred items left out: ${items.problems.join('; ')}`] : []),
		...(notes.problems.length ? [`kalfa: Notes left out: ${notes.problems.join('; ')}`] : []),
	].join('\n');
	return { ...(said && { context: said }), ...(notice && { notice }) };
}
