// The layers a session sees (ADR 0003, ADR 0005): the Personal layer and the
// Project layer of the repository it runs in, which in an Agent's repository is
// the Agent's layer. Only a session in a folder that no Agent owns can have an
// Agent from elsewhere, the one its session host names, and it sees the layer of
// that Agent's repository as well. Which home each is in comes from the place of
// the session (homes.ts).
import { sessionAgent, type SessionAgentResult } from '../agents.ts';
import type { Project } from '../project.ts';
import { type Layer, personalLayer, projectKey, projectLayerOfKey } from './home.ts';
import { type Place, placeOf } from './homes.ts';

export interface SessionContext extends SessionAgentResult {
	/** The home it writes to and the ones it reads. */
	place: Place;
	/** Personal first and the repository's last; a hosted Agent's layer stands before the repository's. */
	layers: Layer[];
	/** The project key of the repository the session runs in; none outside a repository. */
	key?: string;
	/** The layer of that repository, one of `layers`. */
	projectLayer?: Layer;
	/** The layer of an Agent the session host named for a folder no Agent owns, one of `layers`: none in an Agent's own repository, whose layer is the Agent's, and none for an Agent with no Store. */
	hostedLayer?: Layer;
}

/** The Agent of a session in `project` and the layers the session sees. */
export function sessionContext(env: NodeJS.ProcessEnv, project: Project | undefined): SessionContext {
	const key = project ? projectKey(project.root) : undefined;
	const place = placeOf(env, key);
	const found = sessionAgent(place.reads, env, key);
	const hosted = found.agent?.by === 'host' ? found.agent.agent : undefined;
	const hostedLayer = hosted?.store ? { ...projectLayerOfKey(place.home, hosted.store), agent: hosted.name } : undefined;
	const projectLayer = key ? projectLayerOfKey(place.home, key) : undefined;
	const layers = [...place.reads.map(personalLayer), hostedLayer, projectLayer].filter((layer) => layer !== undefined);
	return { ...found, place, layers, key, projectLayer, hostedLayer };
}

/** The layers a session in `project` sees. */
export const sessionLayers = (env: NodeJS.ProcessEnv, project: Project | undefined): Layer[] => sessionContext(env, project).layers;
