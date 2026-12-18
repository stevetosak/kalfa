// `kalfa memory promote` (ADR 0004): one record of the Local home moves into the
// shared Personal layer, where every project reads it and from where it goes to
// the Operator's other machines. Nothing else takes a record across, so without
// --yes it shows the whole text that would leave the machine and the links that
// would break, and moves nothing: what was shared once stays in the history.
import { existsSync, readFileSync } from 'node:fs';
import { type Command, parseCommandArgs, UsageError } from '../../src/cli/command.ts';
import type { Io } from '../../src/cli/io.ts';
import { layerName, layersFor, onlyOne } from '../../src/cli/layers.ts';
import { printText, say } from '../../src/cli/output.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { isCopied, type Layer, type LayerChoice, layerTitle, personalLayer, readLayer, recordPath } from '../../src/core/memory/home.ts';
import { commonPersonalLayer, placeOfProject, type TwoHomes, twoHomes, withHomesLock } from '../../src/core/memory/homes.ts';
import { type MemoryRecord, RULE_IS_NOT_MEMORY, renderMemoryRecord } from '../../src/core/memory/record.ts';
import { rootRecord } from '../../src/core/memory/root-hub.ts';
import { isPersonalLeftBehind, moveRecord, PERSONAL_LEFT_BEHIND, promotedPath, refuseBlockedHomes } from '../../src/core/memory/share.ts';
import { loadProject } from '../../src/core/project.ts';
import { settingsPath } from '../../src/core/settings.ts';
import { LinkGraph, type LinkNode, linkText, linkToPersonal, parseLinks } from './links.ts';
import { refuseRetired } from './records.ts';

/** One record and what its move does. */
interface Promotion {
	from: Layer;
	id: string;
	/** The whole file, as it would be in the Shared home. */
	text: string;
	/** Its links that would not name the same record there, each with the reason. */
	broken: string[];
	/** The records that stay and link to it as one of their own layer. */
	relinked: MemoryRecord[];
	/** Whether the Shared home has this text already: a move that stopped between its two commits. */
	halfway: boolean;
}

/** The two homes, for a session that reads both; refused in every other place. */
function homesHere(io: Io): TwoHomes {
	const homes = twoHomes(io.env);
	if (!homes) throw new KalfaError(`this machine has no sync list, so it has one Personal layer and nothing to promote to (sync-list: in ${settingsPath(io.env)})`);
	if (placeOfProject(io.env, loadProject(io.cwd)).kind === 'shared') {
		throw new KalfaError('this is a Shared project, and a session here reads nothing of the Local home (ADR 0004): run this in the Local project that has the record, or outside every repository for one of the local Personal layer');
	}
	// Its first record would look like the whole layer, which is still in the Local home.
	if (isPersonalLeftBehind(io.env)) throw new KalfaError(`${PERSONAL_LEFT_BEHIND}; that layer goes there first, as a whole`);
	return homes;
}

/** The record `id` of a layer of the Local home, which is the only place a record is promoted from. */
function findHere(io: Io, homes: TwoHomes, id: string, name: LayerChoice | undefined): { layer: Layer; records: MemoryRecord[]; record: MemoryRecord } {
	const layers = layersFor(io, name).filter((layer) => layer.home === homes.local);
	const found = layers.flatMap((layer) => {
		const records = readLayer(layer);
		const record = records.find((r) => r.id === id);
		return record ? [{ layer, records, record }] : [];
	});
	if (found.length) return onlyOne(found, id, name);
	if (existsSync(promotedPath(homes, id))) throw new KalfaError(`'${id}' is in the shared Personal layer already`);
	throw new KalfaError(`no Memory record '${id}' of the Local home here (kalfa memory list)`);
}

/** Refuses a record that has no place in the shared Personal layer. */
function refuseKind(record: MemoryRecord, records: readonly MemoryRecord[], layer: Layer): void {
	refuseRetired(record, 'promote');
	if (record.header.status !== 'active') throw new KalfaError(`'${record.id}' is only ${record.header.status}: kalfa memory activate ${record.id} comes first`);
	if (record.header.type === 'rule') throw new KalfaError(`'${record.id}' is a rule record, and ${RULE_IS_NOT_MEMORY}`);
	if (rootRecord(records)?.id === record.id) throw new KalfaError(`'${record.id}' is the map of ${layerTitle(layer)}, so it stays with that layer; promote the records it should share`);
}

/** Refuses an id that one of the Personal layers has: a session that reads both names what they hold by the id alone. Returns whether the Shared home has this very record. */
function refuseTakenId(homes: TwoHomes, { layer, record }: { layer: Layer; record: MemoryRecord }): boolean {
	const path = recordPath(layer, record.id);
	const shared = promotedPath(homes, record.id);
	const local = recordPath(personalLayer(homes.local), record.id);
	const halfway = isCopied(path, shared);
	const holder = existsSync(shared) && !halfway ? 'shared' : local !== path && existsSync(local) ? 'local' : undefined;
	if (holder) throw new KalfaError(`the ${holder} Personal layer has another record '${record.id}': give this one an id that is free with kalfa memory supersede ${record.id} --id <id> --summary …, then promote that one`);
	return halfway;
}

/** The links of `node` that would not name the same record from the layer `there`. */
function brokenLinks(graph: LinkGraph, node: LinkNode, there: Layer): string[] {
	return parseLinks(node.record.body).flatMap((link) => {
		const here = graph.resolve(node.layer, link);
		if (here === node) return [];
		const after = graph.resolve(there, link);
		if (!after) return [`${linkText(link)}: ${here ? `its record stays in ${layerTitle(here.layer)}` : 'it names no record here either'}`];
		return here && here !== after ? [`${linkText(link)}: there it names another record, ${after.record.header.summary}`] : [];
	});
}

function plan(io: Io, homes: TwoHomes, id: string, name: LayerChoice | undefined): Promotion {
	const found = findHere(io, homes, id, name);
	const { layer, records, record } = found;
	refuseKind(record, records, layer);
	const halfway = refuseTakenId(homes, found);
	refuseBlockedHomes(homes);

	// The record itself is left out of the Shared home, where a move that stopped has put it.
	const graph = new LinkGraph(layersFor(io, undefined).map((l) => ({ layer: l, records: readLayer(l).filter((r) => r.id !== id || l.home === homes.local) })));
	const node = graph.find(layer, id)!;
	const relinked = graph.backLinks(node).flatMap((from) => {
		const body = linkToPersonal(from.record.body, id);
		return from.layer.label === layer.label && from !== node && body !== from.record.body ? [{ ...from.record, body }] : [];
	});
	return { from: layer, id, text: readFileSync(recordPath(layer, id), 'utf8'), broken: brokenLinks(graph, node, commonPersonalLayer(io.env)), relinked, halfway };
}

const move = (homes: TwoHomes, { from, id, relinked }: Promotion): void =>
	moveRecord(homes, from, id, relinked.map((record) => ({ path: recordPath(from, record.id), text: renderMemoryRecord(record) })));

function linkLines({ id, broken, relinked }: Promotion): string[] {
	return [
		...(broken.length ? [`Links of it that break there:\n${broken.map((line) => `- ${line}`).join('\n')}`] : []),
		...(relinked.length ? [`Records that stay and link to it, as [[personal:${id}]] from then on: ${relinked.map((r) => r.id).join(', ')}`] : []),
	];
}

async function promote(args: string[], io: Io): Promise<number> {
	const { values, positionals } = parseCommandArgs(args, { layer: { type: 'string' }, yes: { type: 'boolean' } }, true);
	const [id, ...extra] = positionals;
	if (!id || extra.length) throw new UsageError('give the id of one record');
	const name = layerName(values.layer);
	const homes = homesHere(io);
	if (!values.yes) {
		const promotion = plan(io, homes, id, name);
		const again = `kalfa memory promote ${id}${name ? ` --layer ${name}` : ''} --yes`;
		printText(
			io,
			[
				`'${id}' would move from ${layerTitle(promotion.from)} to the shared Personal layer (${promotedPath(homes, id)}).${promotion.halfway ? ' A move that stopped has put this text there already.' : ''} This whole text would leave the machine:`,
				promotion.text.trimEnd(),
				...linkLines(promotion),
				`Nothing was moved. What is in the Shared home goes to every machine that syncs, and stays in its history. Show the Operator this text, and only with their yes: ${again}`,
			].join('\n\n'),
		);
		return 0;
	}
	const done = withHomesLock(homes, () => {
		const promotion = plan(io, homes, id, name);
		move(homes, promotion);
		return promotion;
	});
	say(io, `Moved '${id}' from ${layerTitle(done.from)} to the shared Personal layer: ${promotedPath(homes, id)}`, ...linkLines(done));
	return 0;
}

export const promoteCommand: Command = {
	name: 'promote',
	audience: 'agent',
	summary: 'Move a record of this machine to the shared layer',
	usage: '<id> [--layer personal|project|agent] [--yes]',
	about: 'In a Local project, for a record of its own or of the local Personal layer. It shows the text that would leave this machine.',
	options: [['--yes', 'moves it to the shared Personal layer, once the Operator has seen the text']],
	run: promote,
};
