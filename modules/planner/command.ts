// `kalfa defer`: the planner Module's deferred list (see deferred.ts). The
// `defer` skill adds an item at the Operator's word; the Operator takes an
// item on (it becomes a Plan or a Task) or drops it. Each change is one
// commit in the Memory home, so the history says when and why. In a home with
// Notes (ADR 0006) it writes them, through the one way that there is.
import { homeFor, idLayers, layerFor, layerName, layersFor, onlyOne } from '../../src/cli/layers.ts';
import { type CommandGroup, commandGroup, parseCommandArgs, type Run, UsageError } from '../../src/cli/command.ts';
import type { Io } from '../../src/cli/io.ts';
import { type DeferredDetailJson, type DeferredJson, jsonOption, printJson } from '../../src/cli/json.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { homeToWrite, type Layer } from '../../src/core/memory/home.ts';
import { withHomeLock } from '../../src/core/memory/home-lock.ts';
import { placeOfProject } from '../../src/core/memory/homes.ts';
import { slugOf } from '../../src/core/memory/record.ts';
import { newNoteId } from '../../src/core/planner/note.ts';
import type { NoteChange } from '../../src/core/planner/note-changes.ts';
import { formOf } from '../../src/core/planner/note-files.ts';
import { placeInLayer } from '../../src/core/planner/note-places.ts';
import { applyChanges } from '../../src/core/planner/note-store.ts';
import { loadProject } from '../../src/core/project.ts';
import { checkItemId, deferredWork, type DeferredItem, type DeferredStatus, itemLine, renderItem, writeItem } from './deferred.ts';

const today = () => new Date().toLocaleDateString('sv-SE');
const layerOption = { layer: { type: 'string' } } as const;

function uniqueId(taken: ReadonlySet<string>, wanted: string): string {
	if (!taken.has(wanted)) return wanted;
	for (let n = 2; ; n++) if (!taken.has(`${wanted}-${n}`)) return `${wanted}-${n}`;
}

function findItem(io: Io, id: string, layer: string | undefined): { layer: Layer; item: DeferredItem } {
	const found = layersFor(io, layerName(layer)).flatMap((l) => deferredWork(io.env, l).items.flatMap((item) => (item.id === id ? [{ layer: l, item }] : [])));
	if (!found.length) throw new KalfaError(`no deferred item '${id}'${layer ? ` in the ${layer} layer` : ''} (kalfa defer list --all)`);
	return onlyOne(found, id, layerName(layer));
}

/** Makes a change of a Note in the layer, with the rights of an agent; returns the file. */
function writeNote(io: Io, layer: Layer, change: NoteChange): string {
	homeToWrite([layer]);
	const outcome = applyChanges({ env: io.env, here: placeOfProject(io.env, loadProject(io.cwd)), operator: false, first: [placeInLayer(io.env, layer)] }, [change]);
	// Only a change that names the version it was made on can meet another one.
	if ('conflicts' in outcome) throw new Error('a change without a base has no conflict');
	return outcome.notes[0]!.path;
}

const itemJson = (layer: Layer, { id, header }: DeferredItem): DeferredJson => ({
	id,
	layer: layer.name,
	key: layer.name === 'project' ? layer.label : undefined,
	status: header.status,
	summary: header.summary,
	created: header.created,
	condition: header.condition,
	closed: header.closed,
});

const itemDetailJson = (layer: Layer, item: DeferredItem): DeferredDetailJson => ({ ...itemJson(layer, item), body: item.body });

/** Takes an open item off the list, with the reason in its commit. */
async function close(args: string[], io: Io, status: Exclude<DeferredStatus, 'open'>, reasonNeeded: boolean): Promise<number> {
	const { values, positionals } = parseCommandArgs(args, layerOption, true);
	const [id, ...words] = positionals;
	const reason = words.join(' ').replace(/\s+/g, ' ').trim();
	if (!id) throw new UsageError('give the id of the deferred item');
	if (reasonNeeded && !reason) throw new UsageError(`give the reason: kalfa defer drop ${id} "<why it will not be done>"`);
	const verb = status === 'taken' ? 'take' : 'drop';
	const layer = withHomeLock(homeFor(io), () => {
		const { layer, item } = findItem(io, id, values.layer);
		if (item.header.status !== 'open') throw new KalfaError(`'${id}' is already ${item.header.status}`);
		if (formOf(layer.home) === 2) writeNote(io, layer, { change: id, set: { state: status === 'taken' ? 'done' : 'dropped', ...(reason && { result: reason }) } });
		else writeItem(layer, { ...item, header: { ...item.header, status, closed: today() } }, `defer ${verb} ${id} (${layer.label})${reason ? `: ${reason}` : ''}`);
		return layer;
	});
	io.out(`${id} is ${status} (${layer.label}); it leaves the deferred list`);
	return 0;
}

const subcommands = {
	async add(args, io) {
		const { values } = parseCommandArgs(args, { ...layerOption, summary: { type: 'string' }, when: { type: 'string' }, id: { type: 'string' } });
		const name = layerName(values.layer);
		if (!name) throw new UsageError('give --layer project, or --layer personal for an item about no one repository');
		const summary = values.summary?.trim();
		if (!summary) throw new UsageError('give --summary "<what is deferred>"');
		if (values.id !== undefined) checkItemId(values.id);
		const layer = layerFor(io, name);
		const body = (await io.stdin()).trim();
		const { id, path } = withHomeLock(layer.home, () => {
			const taken = new Set(idLayers(io, layer).flatMap((l) => deferredWork(io.env, l).items.map((i) => i.id)));
			if (values.id !== undefined && taken.has(values.id)) throw new KalfaError(`'${values.id}' already exists in the ${layer.label} layer`);
			const condition = values.when?.trim();
			if (formOf(layer.home) === 2) {
				const id = values.id ?? newNoteId();
				const place = layer.name === 'personal' ? { layer: layer.name } : { key: layer.label };
				return { id, path: writeNote(io, layer, { add: { id, ...place, state: 'deferred', title: summary, ...(body && { body }), ...(condition && { condition }) } }) };
			}
			const id = values.id ?? uniqueId(taken, slugOf(summary));
			const header: DeferredItem['header'] = { schema: 1, status: 'open', summary, created: today(), ...(condition && { condition }) };
			return { id, path: writeItem(layer, { id, header, body }, `defer add ${id} (${layer.label})`) };
		});
		io.out(`Deferred ${id} in the ${layer.label} layer: ${path}`);
		return 0;
	},

	async list(args, io) {
		const { values } = parseCommandArgs(args, { ...layerOption, ...jsonOption, all: { type: 'boolean' } });
		const wanted = (item: DeferredItem) => values.all === true || item.header.status === 'open';
		if (values.json) {
			const scans = layersFor(io, layerName(values.layer)).map((layer) => ({ layer, ...deferredWork(io.env, layer) }));
			printJson(io, {
				items: scans.flatMap(({ layer, items }) => items.filter(wanted).map((item) => itemJson(layer, item))),
				problems: scans.flatMap(({ problems }) => problems),
			});
			return 0;
		}
		let shown = 0;
		for (const layer of layersFor(io, layerName(values.layer))) {
			const { items, problems } = deferredWork(io.env, layer);
			for (const problem of problems) io.err(`kalfa defer: left out: ${problem}`);
			const listed = items.filter(wanted);
			if (!listed.length) continue;
			io.out(`${layer.label}:`);
			for (const item of listed) io.out(values.all && item.header.status !== 'open' ? `${itemLine(item)}  [${item.header.status} ${item.header.closed ?? ''}]`.trimEnd() : itemLine(item));
			shown += listed.length;
		}
		if (!shown) io.out(values.all ? 'no deferred items' : 'no open deferred items (--all shows the taken and dropped ones)');
		return 0;
	},

	async show(args, io) {
		const { values, positionals } = parseCommandArgs(args, { ...layerOption, ...jsonOption }, true);
		const [id, ...extra] = positionals;
		if (!id || extra.length) throw new UsageError('give the id of one deferred item');
		const { layer, item } = findItem(io, id, values.layer);
		if (values.json) {
			printJson(io, { item: itemDetailJson(layer, item) });
			return 0;
		}
		io.out(`${id} (${layer.label})\n\n${renderItem(item).trimEnd()}`);
		return 0;
	},

	take: (args, io) => close(args, io, 'taken', false),
	drop: (args, io) => close(args, io, 'dropped', true),
} satisfies Record<string, Run>;

export function deferCommand(): CommandGroup {
	return commandGroup({
		name: 'defer',
		commands: [
			{ name: 'list', audience: 'person', summary: 'The deferred items: work nobody has taken on', usage: '[--layer …] [--all] [--json]', run: subcommands.list },
			{ name: 'show', audience: 'person', summary: 'One deferred item', usage: '<id> [--layer …] [--json]', run: subcommands.show },
			{ name: 'add', audience: 'agent', summary: 'Put an item on the deferred list', usage: '--layer project|personal|agent --summary "<what>" [--when "<what brings it back>"] [--id <id>]   (body on stdin: why, and the source)', run: subcommands.add },
			{ name: 'take', audience: 'agent', summary: 'Take an item on: it became a Plan or a Task', usage: '<id> ["<the Plan or Task it became>"] [--layer …]', run: subcommands.take },
			{ name: 'drop', audience: 'agent', summary: 'Drop an item, with the reason', usage: '<id> "<why it will not be done>" [--layer …]', run: subcommands.drop },
		],
	});
}
