// The layers a session sees (ADR 0003, ADR 0005): the Personal layer, the layer
// of the session's Agent (the Project layer of its Store), and the Project
// layer of the repository the session runs in. Only the current repository's
// layer loads, never every repository the Agent owns; a session in the Store
// sees that layer once, as its Project layer.
import { sessionAgent, type SessionAgentResult } from '../agents.ts';
import type { Project } from '../project.ts';
import { type Layer, memoryHome, personalLayer, projectKey, projectLayerOfKey } from './home.ts';

export interface SessionContext extends SessionAgentResult {
	/** Personal first, then the Agent's layer, then the repository's. */
	layers: Layer[];
	/** The project key of the repository the session runs in; none outside a repository. */
	key?: string;
	/** The layer of the session's Agent, one of `layers`: none when the session has no Agent or its Agent no Store. */
	agentLayer?: Layer;
}

/** The Agent of a session in `project` and the layers the session sees. */
export function sessionContext(env: NodeJS.ProcessEnv, project: Project | undefined): SessionContext {
	const home = memoryHome(env);
	const key = project ? projectKey(project.root) : undefined;
	const found = sessionAgent(home, env, key);
	const agent = found.agent?.agent;
	const own = key ? projectLayerOfKey(home, key) : undefined;
	const agentLayer = !agent?.store ? undefined : agent.store === key ? own : { ...projectLayerOfKey(home, agent.store), agent: agent.name };
	const layers = [personalLayer(home), ...(agentLayer && agentLayer !== own ? [agentLayer] : []), ...(own ? [own] : [])];
	return { ...found, layers, key, agentLayer };
}

/** The layers a session in `project` sees. */
export const sessionLayers = (env: NodeJS.ProcessEnv, project: Project | undefined): Layer[] => sessionContext(env, project).layers;
