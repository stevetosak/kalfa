// The `--layer` option of the commands that write into the Memory home
// (`kalfa memory`, `kalfa rules`, `kalfa defer`): which layer a name means,
// as the working directory sees it. `agent` names the layer of the session's
// Agent (ADR 0005), the Project layer of its repository: it is for a session in
// a folder that no Agent owns, and means the same as `project` in that repository.
// A Local project sees two Personal layers (ADR 0004): `personal` names its own for
// a write and both for a read.
import { KalfaError } from '../core/errors.ts';
import type { Layer, LayerChoice } from '../core/memory/home.ts';
import { personalLayers, placeOfProject, projectLayer } from '../core/memory/homes.ts';
import { sessionContext, sessionLayers } from '../core/memory/session-layers.ts';
import { loadProject } from '../core/project.ts';
import { UsageError } from './command.ts';
import type { Io } from './io.ts';

const CHOICES: readonly LayerChoice[] = ['personal', 'project', 'agent'];

/** Parses a --layer value. */
export function layerName(value: string | undefined): LayerChoice | undefined {
	if (value === undefined) return undefined;
	const choice = CHOICES.find((c) => c === value);
	if (!choice) throw new UsageError(`--layer is ${CHOICES.slice(0, -1).join(', ')} or ${CHOICES.at(-1)}, not '${value}'`);
	return choice;
}

/** The layer of the session's Agent, as this directory sees it; refused when the session has none. */
function agentLayerFor(io: Io): Layer {
	const project = loadProject(io.cwd);
	const { agent, hostedLayer, notes } = sessionContext(io.env, project);
	if (!agent) throw new KalfaError(`this session has no Agent${notes.length ? ` (${notes.join('; ')})` : ''}; kalfa agents list shows the registry`);
	if (agent.by === 'owner' && project) return projectLayer(io.env, project);
	if (!hostedLayer) throw new KalfaError(`Agent ${agent.agent.name} has no store yet, so it has no layer; use --layer project or personal`);
	return hostedLayer;
}

/** The layer that a write with --layer goes to, as this directory sees it. */
export function layerFor(io: Io, name: LayerChoice): Layer {
	if (name === 'agent') return agentLayerFor(io);
	const project = loadProject(io.cwd);
	if (name === 'personal') return personalLayers(placeOfProject(io.env, project)).at(-1)!;
	if (!project) throw new KalfaError('the project layer needs a git repository; run this inside one, or use --layer personal');
	return projectLayer(io.env, project);
}

/** The home this directory's session writes to. */
export const homeFor = (io: Io): string => placeOfProject(io.env, loadProject(io.cwd)).home;

/** The layers to look in for an id: the one named, else every layer this directory sees. */
export function layersFor(io: Io, name: LayerChoice | undefined): Layer[] {
	const project = loadProject(io.cwd);
	if (name === 'personal') return personalLayers(placeOfProject(io.env, project));
	return name ? [layerFor(io, name)] : sessionLayers(io.env, project);
}

/** The one of `found` that the id `id` means; refused when it is in more than one layer. With two Personal layers --layer personal names both, and the one this session writes to comes first. */
export function onlyOne<T extends { layer: Layer }>(found: readonly T[], id: string, name: LayerChoice | undefined): T {
	const [one, ...others] = name ? [...found].sort((a, b) => Number(!!a.layer.readOnly) - Number(!!b.layer.readOnly)) : found;
	if (!one || (others.length && !name)) throw new KalfaError(`'${id}' is in more than one layer; name one with --layer personal|project|agent`);
	return one;
}

/** The layers that must not have the id of something new in `layer`: both Personal ones, since a session that sees both names what they hold by the id alone. */
export const idLayers = (io: Io, layer: Layer): Layer[] => (layer.name === 'personal' ? layersFor(io, 'personal') : [layer]);
