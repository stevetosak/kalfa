// Links between Memory records (ADR 0003). `[[id]]` in a record's body names a
// record of its own layer, `[[personal:id]]` one of the Personal layer. In a
// Local project (ADR 0004) that is one of the two Personal layers, its own
// first; a record of the Shared home reaches only records of that home. Links
// are untyped: the sentence around a link says why it is there. Back-links are
// not stored: they are found when the records are read, so a write never has
// to change the record it links to.
import type { Item } from '../../src/cli/output.ts';
import type { Layer } from '../../src/core/memory/home.ts';
import type { MemoryRecord } from '../../src/core/memory/record.ts';

/** One link as written: an optional layer prefix (only `personal` names a layer) and the id. */
export interface Link {
	prefix?: string;
	id: string;
}

/** The one prefix that names a layer. */
export const PERSONAL_PREFIX = 'personal';

const CODE = /```[\s\S]*?```|`[^`\n]*`/g;
const LINK = /\[\[(?:([a-z][a-z0-9./-]*):)?([a-z0-9][a-z0-9-]{0,79})\]\]/g;

export const linkText = (link: Link): string => `[[${link.prefix ? `${link.prefix}:` : ''}${link.id}]]`;

/** The links of a body, each once, in order. A link inside code is an example, not a link. */
export function parseLinks(body: string): Link[] {
	const seen = new Set<string>();
	const links: Link[] = [];
	for (const match of body.replace(CODE, '').matchAll(LINK)) {
		const link: Link = match[1] ? { prefix: match[1], id: match[2]! } : { id: match[2]! };
		const text = linkText(link);
		if (seen.has(text)) continue;
		seen.add(text);
		links.push(link);
	}
	return links;
}

/** The body with its links to `id` of its own layer as links to the Personal layer, for a record that stays when that one moves there. A link inside code stays as it is. */
export const linkToPersonal = (body: string, id: string): string =>
	body.replace(new RegExp(`${CODE.source}|\\[\\[${id}\\]\\]`, 'g'), (text) => (text === linkText({ id }) ? linkText({ prefix: PERSONAL_PREFIX, id }) : text));

export interface LayerRecords {
	layer: Layer;
	records: readonly MemoryRecord[];
}

export interface LinkNode {
	layer: Layer;
	record: MemoryRecord;
}

/** Where a link points: a record, or nothing (the link as written). */
export type LinkTarget = { node: LinkNode } | { missing: Link };

/** One neighbour in `show`'s tree: `out` the record links to it, `in` it links to the record. */
export interface Neighbour {
	direction: 'out' | 'in';
	target: LinkTarget;
	/** Its own neighbours one level deeper; each record appears once, where it is first reached. */
	next: Neighbour[];
}

/** Whether a record of `from` can link to one of `to`: not out of the Shared home, where the other is not there on the next machine. */
export const reaches = (from: Layer, to: Layer): boolean => from.home === to.home || !to.local;

const keyOf = (layer: Layer, id: string) => `${layer.label}\0${id}`;

/** The links of the records of the layers a directory sees, both ways. */
export class LinkGraph {
	private readonly nodes = new Map<string, LinkNode>();
	private readonly back = new Map<string, LinkNode[]>();
	private readonly personal: readonly Layer[];

	constructor(layers: readonly LayerRecords[]) {
		const personal = layers.map((l) => l.layer).filter((layer) => layer.name === 'personal');
		this.personal = [...personal.filter((layer) => layer.local), ...personal.filter((layer) => !layer.local)];
		for (const { layer, records } of layers) for (const record of records) this.nodes.set(keyOf(layer, record.id), { layer, record });
		for (const node of this.nodes.values()) {
			for (const target of this.links(node)) {
				if (!('node' in target)) continue;
				const key = keyOf(target.node.layer, target.node.record.id);
				this.back.set(key, [...(this.back.get(key) ?? []), node]);
			}
		}
	}

	find(layer: Layer, id: string): LinkNode | undefined {
		return this.nodes.get(keyOf(layer, id));
	}

	/** The record a link written in a record of `from` names: its own layer without a prefix, a Personal layer it can reach with `personal:`. */
	resolve(from: Layer, link: Link): LinkNode | undefined {
		if (link.prefix === undefined) return this.find(from, link.id);
		if (link.prefix !== PERSONAL_PREFIX) return undefined;
		return this.personal.filter((layer) => reaches(from, layer)).map((layer) => this.find(layer, link.id)).find((node) => node !== undefined);
	}

	/** What the record links to. A superseded record links to nothing: its successor holds the current text. */
	links(node: LinkNode): LinkTarget[] {
		if (node.record.header.status === 'superseded') return [];
		return parseLinks(node.record.body).map((link) => {
			const target = this.resolve(node.layer, link);
			return target ? { node: target } : { missing: link };
		});
	}

	/** The records that link to this one. */
	backLinks(node: LinkNode): LinkNode[] {
		return this.back.get(keyOf(node.layer, node.record.id)) ?? [];
	}

	/** The neighbours of `start` to `depth` levels, breadth first, so each record appears at the first level that reaches it. */
	neighbourhood(start: LinkNode, depth: number): Neighbour[] {
		const seen = new Set([keyOf(start.layer, start.record.id)]);
		const step = (node: LinkNode): Neighbour[] => {
			const fresh = (n: LinkNode) => {
				const key = keyOf(n.layer, n.record.id);
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			};
			const out = this.links(node).filter((t) => !('node' in t) || fresh(t.node));
			const back = this.backLinks(node).filter(fresh);
			return [...out.map((target) => ({ direction: 'out' as const, target, next: [] })), ...back.map((n) => ({ direction: 'in' as const, target: { node: n }, next: [] }))];
		};
		if (depth < 1) return [];
		const tree = step(start);
		let frontier = tree;
		for (let level = 2; level <= depth; level++) {
			const deeper: Neighbour[] = [];
			for (const item of frontier) {
				if (!('node' in item.target)) continue;
				item.next = step(item.target.node);
				deeper.push(...item.next);
			}
			frontier = deeper;
		}
		return tree;
	}
}

/** An item per neighbour, indented by level; `from` is the record shown, whose layer goes unnamed. */
export function neighbourItems(from: LinkNode, tree: readonly Neighbour[], indent = ''): Item[] {
	return tree.flatMap((item) => {
		const arrow = item.direction === 'out' ? '→' : '←';
		if (!('node' in item.target)) return [{ state: arrow, id: `${indent}${linkText(item.target.missing)}`, text: 'no such record' }];
		const { layer, record } = item.target.node;
		const { type, status, summary, machine } = record.header;
		const marks = [status === 'active' ? '' : status === 'superseded' ? `superseded by ${record.header['superseded-by']}` : status, machine ? `on ${machine}` : '', layer.label === from.layer.label ? '' : layer.label].filter(Boolean);
		return [{ state: `${arrow} ${type}`, id: `${indent}${record.id}`, text: `${marks.length ? `(${marks.join(', ')}) ` : ''}${summary}` }, ...neighbourItems(from, item.next, `${indent}  `)];
	});
}
