// The rules that change while a session starts (ADR 0004): a sync brings them
// after the harness has read its rule files and listed its skills, so the files
// that kalfa then writes hold for the next session, and this one gets the text
// in its report. It compares the Rule packs before and after the sync, so it
// also sees what the sync of another session brought meanwhile.
import { isDeepStrictEqual } from 'node:util';
import { type Layer, layerTitle } from '../memory/home.ts';
import { holdsHere } from '../memory/on-machine.ts';
import { loadedRules, ruleItem } from './files.ts';
import { type PackRule, scanPack } from './pack.ts';

/** The rules of each layer that hold on this machine, by the layer's folder. */
export type Packs = ReadonlyMap<string, readonly PackRule[]>;

export const packsOf = (env: NodeJS.ProcessEnv, layers: readonly Layer[]): Packs => new Map(layers.map((layer) => [layer.dir, scanPack(layer).rules.filter(holdsHere(env))]));

const HEADER = 'Rules changed on another machine and came in as this session started, after its rule files were read. They hold from now on, whatever those files or the list of skills say:';

/**
 * What of the rules of `layers` is not as it was in `before`, for the report;
 * none when nothing changed. `told`: what the report says of the rules anyway,
 * which is not said twice.
 */
export function ruleNews(env: NodeJS.ProcessEnv, before: Packs, layers: readonly Layer[], told = ''): string | undefined {
	const after = packsOf(env, layers);
	const lines = layers.flatMap((layer) => {
		const was = new Map((before.get(layer.dir) ?? []).map((rule) => [rule.id, rule]));
		const now = after.get(layer.dir)!;
		const changed = now.filter((rule) => !isDeepStrictEqual(rule, was.get(rule.id)));
		const gone = [...was.keys()].filter((id) => !now.some((rule) => rule.id === id));
		// With no Capability each rule is a text of its own: one by path names its paths, a skill its procedure.
		const items = loadedRules(layer, changed, new Set()).always.map(ruleItem).filter((item) => !told.includes(item));
		return [
			...(items.length ? [`Of ${layerTitle(layer)}, new or changed:`, ...items] : []),
			...(gone.length ? [`Of ${layerTitle(layer)}, no longer a rule here: ${gone.join(', ')}`] : []),
		];
	});
	return lines.length ? [HEADER, ...lines].join('\n') : undefined;
}
