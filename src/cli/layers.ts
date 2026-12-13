// The `--layer` option of the commands that write into the Memory home
// (`kalfa memory`, `kalfa rule`, `kalfa defer`): which layer a name means,
// as the working directory sees it. `agent` names the layer of the session's
// Agent (ADR 0005), the Project layer of its repository: it is for a session in
// a folder that no Agent owns, and means the same as `project` in that repository.
import { KalfaError } from '../core/errors.ts';
import { type Layer, type LayerChoice, personalLayer } from '../core/memory/home.ts';
import { placeOfProject, projectLayer } from '../core/memory/homes.ts';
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
	if (!agent) throw new KalfaError(`this session has no Agent${notes.length ? ` (${notes.join('; ')})` : ''}; kalfa agent list shows the registry`);
	if (agent.by === 'owner' && project) return projectLayer(io.env, project);
	if (!hostedLayer) throw new KalfaError(`Agent ${agent.agent.name} has no store yet, so it has no layer; use --layer project or personal`);
	return hostedLayer;
}

/** The layer named by --layer, as this directory sees it. */
export function layerFor(io: Io, name: LayerChoice): Layer {
	if (name === 'agent') return agentLayerFor(io);
	const project = loadProject(io.cwd);
	if (name === 'personal') return personalLayer(placeOfProject(io.env, project).home);
	if (!project) throw new KalfaError('the project layer needs a git repository; run this inside one, or use --layer personal');
	return projectLayer(io.env, project);
}

/** The home this directory's session writes to. */
export const homeFor = (io: Io): string => placeOfProject(io.env, loadProject(io.cwd)).home;

/** The layers to look in for an id: the one named, else every layer this directory sees. */
export function layersFor(io: Io, name: LayerChoice | undefined): Layer[] {
	return name ? [layerFor(io, name)] : sessionLayers(io.env, loadProject(io.cwd));
}
