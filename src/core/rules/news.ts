// The rules that change while a session starts (ADR 0004): a sync brings them
// after the harness has read its rule files and listed its skills, so the files
// that kalfa then writes hold for the next session, and this one gets the text
// in its report. It compares the Rule packs before and after the sync, so it
// also sees what the sync of another session brought meanwhile.
import { isDeepStrictEqual } from 'node:util';
import type { Layer } from '../memory/home.ts';
import { layerTitle } from '../memory/home.ts';
import { loadedRules, ruleItem } from './files.ts';
import { type PackRule, scanPack } from './pack.ts';

/** The Rule pack of each layer, by the layer's folder. */
export type Packs = ReadonlyMap<string, readonly PackRule[]>;

export const packsOf = (layers: readonly Layer[]): Packs => new Map(layers.map((layer) => [layer.dir, scanPack(layer).rules]));

const HEADER = 'Rules changed on another machine and came in as this session started, after its rule files were read. They hold from now on, whatever those files or the list of skills say:';

/**
 * What of the rules of `layers` is not as it was in `before`, for the report;
 * none when nothing changed. `told`: the folders of the layers whose rules that
 * load always or by path are in the report anyway.
 */
export function ruleNews(before: Packs, layers: readonly Layer[], told: ReadonlySet<string>): string | undefined {
	const lines = layers.flatMap((layer) => {
		const was = new Map((before.get(layer.dir) ?? []).map((rule) => [rule.id, rule]));
		const now = scanPack(layer).rules;
		const changed = now.filter((rule) => !isDeepStrictEqual(rule, was.get(rule.id)) && !(told.has(layer.dir) && rule.form !== 'skill'));
		const gone = [...was.keys()].filter((id) => !now.some((rule) => rule.id === id));
		// With no Capability each rule is a text of its own: one by path names its paths, a skill its procedure.
		const items = loadedRules(layer, changed, new Set()).always.map(ruleItem);
		return [
			...(items.length ? [`Of ${layerTitle(layer)}, new or changed:`, ...items] : []),
			...(gone.length ? [`Of ${layerTitle(layer)}, no longer a rule: ${gone.join(', ')}`] : []),
		];
	});
	return lines.length ? [HEADER, ...lines].join('\n') : undefined;
}
