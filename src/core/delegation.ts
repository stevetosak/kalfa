// Which sessions give their work away (ADR 0005, amended 2026-12-12). The
// Operator plans and talks in one session, an Agent's main session or one they
// opened with no role in a repository an Agent owns, and that session is always
// free for them: it does no implementation, and each repository change goes to a
// worker session (`kalfa worker`, modules/requests). This holds only where
// `kalfa worker` can run: in a session of the host that starts workers
// (booster), with the requests Module on. Elsewhere, as in Herdr or a plain
// terminal, the session does the work itself. A request session gives its
// thread's larger work to workers by its own rule, and a worker starts none.
// Which sessions the Operator talks to is a rule of its own here: the meter's
// idle guard (modules/meter) lets the Operator's prompts pass in them.
import { agentHostOf, type HostOf } from './agent-host.ts';
import { hostSessionOf } from './host-session.ts';
import { sessionContext } from './memory/session-layers.ts';
import { type HandlerContext, isModuleOn } from './modules.ts';

/** The Module that starts worker sessions. */
const WORKER_MODULE = 'requests';

/** Whether the Operator talks to this session: in the host of Agents (booster), an Agent's main session, or one with no role in a repository its Agent owns. */
export function isOperatorSession({ project, env }: Pick<HandlerContext, 'project' | 'env'>, hostOf: HostOf = agentHostOf): boolean {
	const { agent } = sessionContext(env, project);
	const withOperator = agent?.role === 'main' || (!!agent && !agent.role && agent.by === 'owner');
	if (!withOperator) return false;
	const session = hostSessionOf(env);
	return !!session && session.host === hostOf(env)?.name;
}

/** Whether this session gives each repository change to a worker session instead of doing it. */
export function delegatesWork(context: Pick<HandlerContext, 'project' | 'settings' | 'env'>, hostOf: HostOf = agentHostOf): boolean {
	return isModuleOn(WORKER_MODULE, context.project, context.settings) && isOperatorSession(context, hostOf);
}
