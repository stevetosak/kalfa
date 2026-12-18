// Which sessions give their work away (ADR 0005, amended 2026-12-14). One
// session is the Operator's first interface, an Agent's main session or one they
// opened with no role in a repository an Agent owns, and it is always free for
// them: it does little work itself, and everything else, whatever its kind, goes
// to a worker session (`kalfa agents worker`, modules/agents). This holds only where
// `kalfa agents worker` can run: in a session of the host that starts workers
// (booster), with the agents Module on. Elsewhere, as in Herdr or a plain
// terminal, the session does the work itself. A request session gives its
// thread's larger work to workers by its own rule, an orchestrator session its
// Task's parts, and a worker starts none.
// Which sessions the Operator talks to is a rule of its own here, the one
// place that says it, for the session this runs in and for a live session of
// the host: the agents Module types only one thing into them, the result of
// work that ended, once the session is free (waiting-results.ts); no nudge goes
// there. The Operator also talks with a worker, on its design or its plan, and
// with an orchestrator. Results and nudges still go to these as plain prompts,
// but the meter's idle guard (modules/meter) lets the Operator's words pass in
// them as well.
import { agentHostOf, type HostAgentSession, type HostOf } from './agent-host.ts';
import { AGENT_ENV, ROLE_ENV, type SessionAgent, sessionAgent, taskRoleOf } from './agents.ts';
import { hostSessionOf } from './host-session.ts';
import { projectKey } from './memory/home.ts';
import { placeOf } from './memory/homes.ts';
import { sessionContext } from './memory/session-layers.ts';
import { type HandlerContext, isModuleOn } from './modules.ts';
import { repoRootOf } from './project.ts';

/** The Module that starts worker sessions. */
const WORKER_MODULE = 'agents';

/** The rule: the Operator talks to an Agent's main session, and to one with no role in its Agent's repository. */
const isWithOperator = (agent: SessionAgent | undefined): boolean => agent?.role === 'main' || (!!agent && !agent.role && agent.by === 'owner');

/** Whether the host of Agents (booster) runs the session this runs in. */
function isHosted(env: NodeJS.ProcessEnv, hostOf: HostOf): boolean {
	const session = hostSessionOf(env);
	return !!session && session.host === hostOf(env)?.name;
}

/** Whether the Operator talks to the session this runs in: only in the host of Agents (booster). */
export const isOperatorSession = ({ project, env }: Pick<HandlerContext, 'project' | 'env'>, hostOf: HostOf = agentHostOf): boolean => isWithOperator(sessionContext(env, project).agent) && isHosted(env, hostOf);

/** Whether the session this runs in waits for the Operator's words: one they talk to, and a worker or an orchestrator, which asks them in its own session. */
export const hearsOperator = (context: Pick<HandlerContext, 'project' | 'env'>, hostOf: HostOf = agentHostOf): boolean => (taskRoleOf(context.env) ? isHosted(context.env, hostOf) : isOperatorSession(context, hostOf));

/** Whether the Operator talks to `session`, a live one of the host, by the Agent and role the host gave it and the folder it runs in; `env` finds the registry. In a shell no agent listens. */
export function isOperatorHostSession(session: HostAgentSession, env: NodeJS.ProcessEnv): boolean {
	if (session.shell) return false;
	const root = repoRootOf(session.dir);
	const given = { [AGENT_ENV]: session.agent, [ROLE_ENV]: session.role };
	const key = root ? projectKey(root) : undefined;
	return isWithOperator(sessionAgent(placeOf(env, key).reads, given, key).agent);
}

/** Whether this session gives its work to worker sessions instead of doing it. */
export function delegatesWork(context: Pick<HandlerContext, 'project' | 'settings' | 'env'>, hostOf: HostOf = agentHostOf): boolean {
	return isModuleOn(WORKER_MODULE, context.project, context.settings, context.env) && isOperatorSession(context, hostOf);
}
