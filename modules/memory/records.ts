// The record subcommands of `kalfa memory`: the only way the agent writes a
// Memory record (ADR 0002, 0003). Each write is checked, dated and committed in
// the Memory home, which the Core owns with the record format. A write is
// never refused for space: a budget decides only what loads, and a record
// past it is Stored (amendment 2026-11-08). What the Operator states and what
// the agent finds are written at once and active; a rule goes to its Rule pack
// through `kalfa rules` (ADR 0003).
import { existsSync } from 'node:fs';
import { type Command, parseCommandArgs, type Run, UsageError } from '../../src/cli/command.ts';
import type { Io } from '../../src/cli/io.ts';
import { homeFor, idLayers, layerFor, layerName, layersFor, onlyOne } from '../../src/cli/layers.ts';
import { machineChange, machineFrom, machineLines, machineOption } from '../../src/cli/machine-option.ts';
import { firstOf, type Group, type Item, printDetail, printHeading, printItems, printList, printText, say } from '../../src/cli/output.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { type Layer, type LayerChoice, readLayer, recordPath, scanLayer, writeRecords } from '../../src/core/memory/home.ts';
import { withHomeLock } from '../../src/core/memory/home-lock.ts';
import { placeOfProject } from '../../src/core/memory/homes.ts';
import {
	checkHeader,
	isNewRecordType,
	type MemoryRecord,
	NEW_RECORD_TYPES,
	type NewRecordType,
	newRecordHeader,
	RECORD_STATUSES,
	RULE_IS_NOT_MEMORY,
	slugOf,
} from '../../src/core/memory/record.ts';
import { ROOT_HUB_ID, rootRecord } from '../../src/core/memory/root-hub.ts';
import { recordHistory } from '../../src/core/memory/share.ts';
import { markUsed } from '../../src/core/memory/usage.ts';
import { loadProject } from '../../src/core/project.ts';
import { type LayerRecords, LinkGraph, neighbourItems } from './links.ts';

const today = () => new Date().toLocaleDateString('sv-SE');

const layerOption = { layer: { type: 'string' } } as const;

function findIn(layers: readonly LayerRecords[], id: string, name: LayerChoice | undefined): { layer: Layer; record: MemoryRecord } {
	const found = layers.flatMap(({ layer, records }) => {
		const record = records.find((r) => r.id === id);
		return record ? [{ layer, record }] : [];
	});
	if (!found.length) throw new KalfaError(`no Memory record '${id}'${name ? ` in the ${name} layer` : ''}\nFind one: kalfa memory search "<words>", or kalfa memory list`);
	return onlyOne(found, id, name);
}

const findRecord = (io: Io, id: string, name: LayerChoice | undefined) => findIn(layersFor(io, name).map((layer) => ({ layer, records: readLayer(layer) })), id, name);

/** The ids that a new record of `layer` cannot have. */
const takenIds = (io: Io, layer: Layer): Set<string> => new Set(idLayers(io, layer).flatMap((l) => scanLayer(l).records.map((r) => r.id)));

/**
 * The id of a new record: the one asked for, else one from the summary that
 * no record has. The Root Hub's id is kept for a Hub, so the layer's map is
 * never a record of another type.
 */
function newId(ids: ReadonlySet<string>, type: NewRecordType, summary: string, asked: string | undefined): string {
	if (asked === ROOT_HUB_ID && type !== 'hub') throw new UsageError(`the id '${ROOT_HUB_ID}' is kept for the layer's Root Hub: give --type hub, or another id`);
	const taken = new Set(ids);
	if (asked) return asked;
	if (type !== 'hub') taken.add(ROOT_HUB_ID);
	const wanted = slugOf(summary);
	if (!taken.has(wanted)) return wanted;
	for (let n = 2; ; n++) if (!taken.has(`${wanted}-${n}`)) return `${wanted}-${n}`;
}

/** Refuses a machine on the layer's Root Hub: it is the map of the layer for every machine, and only the records it links to can hold on one. */
function refuseOneMachine(isRoot: boolean, machine: string | undefined): void {
	if (isRoot && machine !== undefined) throw new KalfaError("the layer's Root Hub is its map on every machine, so it names none; give --machine to the records it links to");
}

/** Refuses a write to a record that no longer counts: superseded or closed. */
export function refuseRetired(record: MemoryRecord, action: string): void {
	const { status } = record.header;
	if (status === 'superseded') throw new KalfaError(`'${record.id}' is already superseded by '${record.header['superseded-by']}'; ${action} that one`);
	if (status === 'closed') throw new KalfaError(`'${record.id}' is closed; add a new record instead`);
}

const LINK_DEPTHS = [0, 1, 2];

/** Parses a --depth value: how many levels of linked records `show` lists; 1 when not given. */
function linkDepth(value: string | undefined): number {
	if (value === undefined) return 1;
	const depth = LINK_DEPTHS.find((d) => String(d) === value);
	if (depth === undefined) throw new UsageError(`--depth is ${LINK_DEPTHS.join(', ')}, not '${value}'`);
	return depth;
}

/** Parses a --type value: a type a write can make. */
export function recordType(value: string | undefined): NewRecordType {
	if (!value) throw new UsageError(`give --type (${NEW_RECORD_TYPES.join(', ')})`);
	if (value === 'rule') throw new UsageError(RULE_IS_NOT_MEMORY);
	if (!isNewRecordType(value)) throw new UsageError(`--type is one of ${NEW_RECORD_TYPES.join(', ')}, not '${value}'`);
	return value;
}

export interface NewRecord {
	type: NewRecordType;
	summary: string | undefined;
	source?: string;
	/** The one machine it holds on. */
	machine?: string;
	id?: string;
	body?: string;
}

/** Checks and writes one new active record in `layer` as one commit. Never refused for space. */
export function addRecord(io: Io, layer: Layer, input: NewRecord): MemoryRecord & { layer: Layer; path: string } {
	if (!input.summary?.trim()) throw new UsageError('give --summary "<one line>"');
	refuseOneMachine(input.id === ROOT_HUB_ID, input.machine);
	const header = newRecordHeader({ type: input.type, summary: input.summary, source: input.source, machine: input.machine }, today());
	return withHomeLock(layer.home, () => {
		// A write must see the whole layer, so a file that is no record stops it.
		readLayer(layer);
		const taken = takenIds(io, layer);
		if (input.id && taken.has(input.id)) throw new KalfaError(`'${input.id}' already exists in the ${layer.label} layer`);
		const record: MemoryRecord = { id: newId(taken, input.type, header.summary, input.id), header, body: (input.body ?? '').trim() };
		const [path] = writeRecords([{ layer, record }], `add ${input.type} ${record.id} (${layer.label})`);
		return { ...record, layer, path: path! };
	});
}

/** Reads the record `id` and writes it back as `change` makes it, in one commit; returns it as written. */
function changeRecord(io: Io, id: string, name: LayerChoice | undefined, change: (record: MemoryRecord) => MemoryRecord, message: string): { layer: Layer; record: MemoryRecord } {
	return withHomeLock(homeFor(io), () => {
		const { layer, record: old } = findRecord(io, id, name);
		const record = change(old);
		writeRecords([{ layer, record }], message);
		return { layer, record };
	});
}

const typeAndText = ({ type, machine, summary }: MemoryRecord['header']) => ({ state: type, text: `${machine ? `(on ${machine}) ` : ''}${summary}` });

/** A record in the list; `withStatus` where not all of them are active. */
const recordItem = ({ id, header }: MemoryRecord, withStatus: boolean): Item => ({ id, ...typeAndText(header), ...(withStatus && { facts: [header.status] }) });

/** `3 active, 1 closed`, in the order of the statuses. */
function countsOf(records: readonly MemoryRecord[]): string {
	const counts = RECORD_STATUSES.map((status) => [status, records.filter(({ header }) => header.status === status).length] as const).filter(([, count]) => count);
	return counts.map(([status, count]) => `${count} ${status}`).join(', ');
}

/** add, supersede, confirm, label, close, activate, show and list. */
const recordSubcommands = {
	async add(args, io) {
		const { values } = parseCommandArgs(args, {
			...layerOption,
			type: { type: 'string' },
			summary: { type: 'string' },
			source: { type: 'string' },
			id: { type: 'string' },
			...machineOption,
			// Read only to refuse it with its reason: an older instruction may still name it.
			proposed: { type: 'boolean' },
		});
		if (values.proposed) throw new UsageError('--proposed is gone (ADR 0003): the agent writes what it finds as an active record, and the Operator does not review it');
		const type = recordType(values.type);
		const name = layerName(values.layer);
		if (!name) throw new UsageError('give --layer personal, project or agent');
		const machine = machineFrom(values);
		const record = addRecord(io, layerFor(io, name), { type, summary: values.summary, source: values.source, machine, id: values.id, body: await io.stdin() });
		for (const line of [`Added ${type} ${record.id} in the ${record.layer.label} layer: ${record.path}`, ...machineLines(io.env, machine)]) say(io, line);
		return 0;
	},

	async supersede(args, io) {
		const { values, positionals } = parseCommandArgs(args, { ...layerOption, ...machineChange, summary: { type: 'string' }, id: { type: 'string' } }, true);
		const [oldId, ...extra] = positionals;
		if (!oldId || extra.length) throw new UsageError('give the id of the record to supersede');
		const { summary } = values;
		if (!summary?.trim()) throw new UsageError('give --summary "<one line>" for the new record');
		const name = layerName(values.layer);
		const body = (await io.stdin()).trim();
		const lines = withHomeLock(homeFor(io), () => {
			const { layer, record: old } = findRecord(io, oldId, name);
			const taken = takenIds(io, layer);
			refuseRetired(old, 'supersede');
			const { type } = old.header;
			if (!isNewRecordType(type)) throw new KalfaError(`'${old.id}' is a rule record, and ${RULE_IS_NOT_MEMORY}; kalfa rules migrate moves this one into its Rule pack`);
			const machine = machineFrom(values, old.header.machine);
			refuseOneMachine(rootRecord(readLayer(layer))?.id === old.id, machine);
			// The successor is active, also for a proposed record: the supersede decides it.
			const next: MemoryRecord = { id: newId(taken, type, summary, values.id), header: newRecordHeader({ type, summary, source: old.header.source, machine }, today()), body };
			if (taken.has(next.id)) throw new KalfaError(`'${next.id}' already exists in the ${layer.label} layer`);
			const retired: MemoryRecord = { ...old, header: checkHeader({ ...old.header, status: 'superseded', 'superseded-by': next.id }) };
			writeRecords([next, retired].map((record) => ({ layer, record })), `supersede ${old.id} with ${next.id} (${layer.label})`);
			return [`${next.id} supersedes ${old.id} in the ${layer.label} layer`, ...machineLines(io.env, machine)];
		});
		for (const line of lines) say(io, line);
		return 0;
	},

	async confirm(args, io) {
		const { values, positionals } = parseCommandArgs(args, layerOption, true);
		const [id, ...proofWords] = positionals;
		const proof = proofWords.join(' ').trim();
		if (!id || !proof) throw new UsageError('give the id and the proof: kalfa memory confirm <id> "<how you checked it>"');
		const confirm = (record: MemoryRecord): MemoryRecord => {
			refuseRetired(record, 'confirm');
			return { ...record, header: { ...record.header, confirmed: today() } };
		};
		const { layer, record } = changeRecord(io, id, layerName(values.layer), confirm, `confirm ${id}: ${proof.replace(/\s+/g, ' ')}`);
		say(io, `Confirmed ${id} (${layer.label}) on ${record.header.confirmed}`);
		return 0;
	},

	/**
	 * The one machine that records hold on, set or taken away where they are:
	 * their text was right, so nothing else of them changes, and a link to one
	 * stays. One commit for all of them.
	 */
	async label(args, io) {
		const { values, positionals: ids } = parseCommandArgs(args, { ...layerOption, ...machineChange }, true);
		const machine = machineFrom(values);
		if (!ids.length || (machine === undefined && !values['all-machines'])) throw new UsageError('give the ids and the machine: kalfa memory label <id>… --machine <name>, or --all-machines for a record that holds on every one');
		const name = layerName(values.layer);
		withHomeLock(homeFor(io), () => {
			const layers = layersFor(io, name).map((layer) => ({ layer, records: readLayer(layer) }));
			const writes = [...new Set(ids)].map((id) => {
				const { layer, record } = findIn(layers, id, name);
				refuseRetired(record, 'label');
				refuseOneMachine(rootRecord(layers.find((l) => l.layer === layer)!.records)?.id === id, machine);
				const { machine: _, ...header } = record.header;
				return { layer, record: { ...record, header: checkHeader({ ...header, ...(machine && { machine }) }) } };
			});
			writeRecords(writes, `label ${writes.length === 1 ? ids[0] : `${writes.length} records`}: ${machine ?? 'every machine'}`);
		});
		for (const line of [`Labelled ${[...new Set(ids)].join(', ')}: ${machine ?? 'every machine'}`, ...machineLines(io.env, machine)]) say(io, line);
		return 0;
	},

	/**
	 * A record whose work is done, or that no longer applies, is closed: it
	 * leaves the session start; its file, history and search hit stay. The
	 * reason goes into the history, as a confirm's proof does.
	 */
	async close(args, io) {
		const { values, positionals } = parseCommandArgs(args, layerOption, true);
		const [id, ...reasonWords] = positionals;
		const reason = reasonWords.join(' ').trim();
		if (!id || !reason) throw new UsageError('give the id and the reason: kalfa memory close <id> "<why it is done>"');
		const close = (record: MemoryRecord): MemoryRecord => {
			refuseRetired(record, 'close');
			return { ...record, header: checkHeader({ ...record.header, status: 'closed' }) };
		};
		const { layer } = changeRecord(io, id, layerName(values.layer), close, `close ${id}: ${reason.replace(/\s+/g, ' ')}`);
		say(io, `Closed ${id} (${layer.label})`);
		return 0;
	},

	/**
	 * Proposed records become active: the named ones, or every proposed record
	 * of the layers in scope. The Operator's review is the check, so the
	 * confirmed date is today. One commit per layer.
	 */
	async activate(args, io) {
		const { values, positionals } = parseCommandArgs(args, layerOption, true);
		const ids: string[] = positionals;
		// The other home's proposed records wait for a session that writes there.
		const layers = layersFor(io, layerName(values.layer)).filter((layer) => !layer.readOnly);
		const lines = withHomeLock(homeFor(io), () => {
			const plans = layers.map((layer) => ({ layer, chosen: readLayer(layer).filter((r) => r.header.status === 'proposed' && (!ids.length || ids.includes(r.id))) })).filter((p) => p.chosen.length);
			const found = new Set(plans.flatMap((p) => p.chosen.map((r) => r.id)));
			const missing = ids.filter((id) => !found.has(id));
			if (missing.length) throw new KalfaError(`no proposed record ${missing.map((id) => `'${id}'`).join(', ')} here (kalfa memory list --status proposed)`);
			const date = today();
			return plans.map(({ layer, chosen }) => {
				const active = chosen.map((r) => ({ layer, record: { ...r, header: { ...r.header, status: 'active' as const, confirmed: date } } }));
				writeRecords(active, `activate ${active.length} proposed record(s) (${layer.label})`);
				return `Activated ${active.length} record(s) in the ${layer.label} layer`;
			});
		});
		for (const line of lines.length ? lines : ['no proposed records here']) say(io, line);
		return 0;
	},

	/**
	 * The record in full, the summary line of each record it links to or that
	 * links to it (to --depth levels), and its history. Only the record shown
	 * counts as used: a summary line is not a read.
	 */
	async show(args, io) {
		const { values, positionals } = parseCommandArgs(args, { ...layerOption, depth: { type: 'string' } }, true);
		const [id, ...extra] = positionals;
		if (!id || extra.length) throw new UsageError('give one id');
		const depth = linkDepth(values.depth);
		const { layer, record } = findRecord(io, id, layerName(values.layer));
		markUsed(layer, [id], io.env);
		const path = recordPath(layer, id);
		const graph = new LinkGraph(layersFor(io, undefined).map((l) => ({ layer: l, records: readLayer(l) })));
		const node = graph.find(layer, id)!;
		const links = neighbourItems(node, graph.neighbourhood(node, depth));
		const history = recordHistory(io.env, placeOfProject(io.env, loadProject(io.cwd)), layer, id);
		const { type, status, created, confirmed, source, machine, summary } = record.header;
		printDetail(io, {
			title: `${id} · ${type}, ${status}`,
			facts: [
				['layer', layer.label],
				['machine', machine && machineLines(io.env, machine)],
				['replaced by', record.header['superseded-by']],
				['created', created],
				['confirmed', confirmed],
				['source', source],
				['file', path],
			],
		});
		say(io, '', summary);
		if (record.body) printText(io, `\n${record.body}`);
		if (links.length) {
			printHeading(io, `Links, depth ${depth} (→ it links to, ← links to it)`);
			printItems(io, links);
		}
		if (history.length) {
			printHeading(io, 'History');
			say(io, ...history.map((line) => `- ${line}`));
		}
		return 0;
	},

	async list(args, io) {
		const { values } = parseCommandArgs(args, { ...layerOption, status: { type: 'string' }, all: { type: 'boolean' } });
		const status = values.status ?? (values.all ? 'all' : 'active');
		if (status !== 'all' && !(RECORD_STATUSES as readonly string[]).includes(status)) throw new UsageError(`--status is all or one of ${RECORD_STATUSES.join(', ')}`);
		const found = layersFor(io, layerName(values.layer)).flatMap((layer) => readLayer(layer).map((record) => ({ layer, record })));
		// The newest come first, so what a long list leaves out is what nobody looked at for the longest time.
		const asked = found.filter(({ record }) => status === 'all' || record.header.status === status).sort((a, b) => b.record.header.confirmed.localeCompare(a.record.header.confirmed));
		const { shown, left } = firstOf(asked, values.all, 'records, confirmed before these,');
		const groups = [...new Set(found.map(({ layer }) => layer))].filter((layer) => asked.some((each) => each.layer === layer)).map((layer): Group => {
			const count = asked.filter((each) => each.layer === layer).length;
			const items = shown.filter((each) => each.layer === layer).map(({ record }) => recordItem(record, status !== 'active'));
			return { title: `${layer.label} · ${items.length < count ? `${items.length} of ${count}` : count}`, items };
		});
		const none = existsSync(homeFor(io)) ? 'none here' : 'no Memory home yet; kalfa memory add creates it';
		printList(io, { title: ['Memory records', countsOf(found.map(({ record }) => record)) || none], groups, left });
		return 0;
	},
} satisfies Record<string, Run>;

/** The record commands of `kalfa memory`. */
export const recordCommands: readonly Command[] = [
	{ name: 'list', audience: 'person', summary: 'The Memory records of the layers that load here', usage: '[--layer personal|project|agent] [--status active|proposed|superseded|closed|all] [--all]', options: [['--all', 'every record, of every status when --status names none; without it the 50 that were confirmed last']], run: recordSubcommands.list },
	{ name: 'show', audience: 'person', summary: 'One Memory record, with the records it links', usage: '<id> [--layer …] [--depth 0|1|2]', options: [['--depth', 'how many levels of linked records to name; 1 when not given']], run: recordSubcommands.show },
	{ name: 'add', audience: 'agent', summary: 'Write a new Memory record', usage: '--type fact|decision|open|hub --layer personal|project|agent --summary "<one line>" [--source <link>] [--id <id>] [--machine <name>]', about: 'The body comes on stdin and can be empty. A rule is no record: kalfa rules add.', options: [['--machine', 'the one machine it holds on; recall on the others leaves it out']], run: recordSubcommands.add },
	{ name: 'supersede', audience: 'agent', summary: 'Write a record in the place of an old one', usage: '<id> --summary "<one line>" [--layer …] [--id <id>] [--machine <name>|--all-machines]', about: 'The body comes on stdin and can be empty. The machine stays when neither option is given.', run: recordSubcommands.supersede },
	{ name: 'confirm', audience: 'agent', summary: 'Note that a record still holds', usage: '<id> "<how you checked it>" [--layer …]', run: recordSubcommands.confirm },
	{ name: 'label', audience: 'agent', summary: 'Set the machine that records hold on', usage: '<id>… --machine <name>|--all-machines [--layer …]', about: 'The text of the records does not change.', run: recordSubcommands.label },
	{ name: 'close', audience: 'agent', summary: 'Close a record that is done', usage: '<id> "<why it is done>" [--layer …]', about: 'It leaves the session start; search keeps it.', run: recordSubcommands.close },
	{ name: 'activate', audience: 'agent', summary: 'Turn the proposed records of the old review active', usage: '[<id>…] [--layer …]', about: 'Without an id: all of them.', run: recordSubcommands.activate },
];
