// The layers a session sees (ADR 0003, ADR 0005): the Personal layer and the
// Project layer of the repository it runs in, which in an Agent's repository is
// the Agent's layer. Only a session in a folder that no Agent owns can have an
// Agent from elsewhere, the one its session host names, and it sees the layer of
// that Agent's repository as well.
import { sessionAgent, type SessionAgentResult } from '../agents.ts';
import type { Project } from '../project.ts';
import { type Layer, memoryHome, personalLayer, projectKey, projectLayerOfKey } from './home.ts';

export interface SessionContext extends SessionAgentResult {
	/** Personal first and the repository's last; a hosted Agent's layer stands before the repository's. */
	layers: Layer[];
	/** The project key of the repository the session runs in; none outside a repository. */
	key?: string;
	/** The layer of an Agent the session host named for a folder no Agent owns, one of `layers`: none in an Agent's own repository, whose layer is the Agent's, and none for an Agent with no Store. */
	hostedLayer?: Layer;
}

/** The Agent of a session in `project` and the layers the session sees. */
export function sessionContext(env: NodeJS.ProcessEnv, project: Project | undefined): SessionContext {
	const home = memoryHome(env);
	const key = project ? projectKey(project.root) : undefined;
	const found = sessionAgent(home, env, key);
	const hosted = found.agent?.by === 'host' ? found.agent.agent : undefined;
	const hostedLayer = hosted?.store ? { ...projectLayerOfKey(home, hosted.store), agent: hosted.name } : undefined;
	const layers = [personalLayer(home), ...(hostedLayer ? [hostedLayer] : []), ...(key ? [projectLayerOfKey(home, key)] : [])];
	return { ...found, layers, key, hostedLayer };
}

/** The layers a session in `project` sees. */
export const sessionLayers = (env: NodeJS.ProcessEnv, project: Project | undefined): Layer[] => sessionContext(env, project).layers;
