// What a preview says of the Notes and topics that would leave this machine with
// a project (`kalfa sync add`, `kalfa sync init`). booster sorts the Notes of all
// Local projects in one run, so a word of another Local project can be in one of
// these, and kalfa cannot judge the words: the Operator has to look.
import { join } from 'node:path';
import { isNote, NOTES_FOLDER } from '../memory/home.ts';
import type { TwoHomes } from '../memory/homes.ts';
import type { Share, SharedLayer } from '../memory/share.ts';
import { nameOfNote, TOPIC_PREFIX } from './note.ts';
import { formOf, notesRefused, scanNotes } from './note-files.ts';

/** Before the Notes kalfa reads no card, so it gives their number and their folder. */
function cardLines(home: string, layers: readonly SharedLayer[]): string[] {
	const found = layers.map(({ label, dir, files }) => ({ label, dir: join(home, dir, NOTES_FOLDER), count: files.filter(isNote).length })).filter(({ count }) => count);
	if (!found.length) return [];
	return [
		'Cards and topics of booster leave this machine too:',
		...found.map(({ label, dir, count }) => `  ${label}: ${count} ${count === 1 ? 'file' : 'files'} in ${dir}`),
		'Look at them in booster before --yes. Its sort reads all Local projects in one run, so a title, a goal or a topic can hold a word of another Local project; kalfa does not read them and cannot tell',
	];
}

/** The Notes and topics of one layer, by name, and the files of it that cannot be read. */
function notesOfLayer(home: string, { label, dir, files }: SharedLayer): string[] {
	const layer = join(home, dir);
	const { notes, topics, faults } = scanNotes([{ layer: 'project', home, dir: join(layer, NOTES_FOLDER), deferred: join(layer, 'deferred'), shared: false, label }]);
	const moves = ({ path }: { path: string }) => files.some((file) => join(layer, file) === path);
	const lines = [
		...notes.filter(moves).map(({ value }) => `    ${value.id} (${value.state}): ${nameOfNote(value)}`),
		...topics.filter(moves).map(({ value }) => `    ${TOPIC_PREFIX}${value.id}: ${value.name}`),
		...faults.filter(moves).map(({ path }) => `    cannot be read: ${path}`),
	];
	return lines.length ? [`  ${label}:`, ...lines] : [];
}

/** The lines for what would leave with these layers; none where nothing of it does. */
export function leavingNotes(homes: Pick<TwoHomes, 'local' | 'shared'>, { layers }: Pick<Share, 'layers'>): string[] {
	if (formOf(homes.local) === 1) return cardLines(homes.local, layers);
	const found = layers.flatMap((layer) => notesOfLayer(homes.local, layer));
	if (!found.length) return [];
	const refused = notesRefused(homes.shared);
	return [
		'Notes and topics leave this machine too:',
		...found,
		'Read them before --yes: kalfa planner note show <id> has the whole text. booster sorts the Notes of all Local projects in one run, so a title, a goal or a topic can hold a word of another Local project, and kalfa cannot tell',
		...(refused ? [`Better wait with --yes: ${refused}`] : []),
	];
}
