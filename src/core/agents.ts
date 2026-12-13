// The Agent registry (ADR 0005): one private file in the Memory home, never in
// a repository, since every project repository is public. It names each Agent,
// its Store (by project key), which is the one repository it owns and holds its
// context, and the live systems it owns. A repository has exactly one owner; a
// folder that no Agent owns is free to any Agent. The Agent of a session is the
// owner of the repository it runs in, else the Agent its session host names in
// KALFA_AGENT; the host names the session's role in KALFA_AGENT_ROLE.
import { join } from 'node:path';
import { z } from 'zod';
import { KalfaError } from './errors.ts';
import { isProjectKey } from './memory/home.ts';
import { readVersioned, type VersionedFormat } from './versioned-file.ts';

export const REGISTRY_FILE = 'agents.yaml';
/** The Agent a session host names for a session in a folder that no Agent owns. */
export const AGENT_ENV = 'KALFA_AGENT';
/** The session's role, as its session host names it. */
export const ROLE_ENV = 'KALFA_AGENT_ROLE';

/**
 * main: the Agent's way in for the Operator, kept live by its session host; orchestrator: one piece of the
 * Operator's work with several parts; request: one session per request thread; worker: a session for one Task, of a
 * thread or of the session that started it. modules/requests starts all but the first.
 */
export const ROLES = ['main', 'orchestrator', 'request', 'worker'] as const;
export type Role = (typeof ROLES)[number];

const projectKeySchema = z.string().refine(isProjectKey, 'a repository is named by its project key, such as github.com/owner/repo');
/** The shape of an Agent's name. */
export const AGENT_NAME = /^[a-z][a-z0-9-]*$/;

/** The key that gave an Agent more repositories than its Store, until 2026-12-13. The file's number stays 1, since a registry without the key reads as before. */
const RETIRED_KEY = 'repositories';

/** What to do with a registry that still has the retired key; any other fault keeps Zod's message. */
const retiredKeyMessage: z.core.$ZodErrorMap = (issue) =>
	issue.code === 'unrecognized_keys' && issue.keys.includes(RETIRED_KEY)
		? `Agent ${String(issue.path?.at(-1))} has the key '${RETIRED_KEY}', but an Agent has one repository, its store: take the key out, and give each other repository it names an Agent of its own with that repository as its store`
		: undefined;

const agentSchema = z.strictObject(
	{
		/** The project key of the Agent's repository, which holds its context; none until the Agent has one. */
		store: projectKeySchema.optional(),
		/** The live systems it owns, by name (the cluster, DNS). */
		systems: z.array(z.string().min(1)).default([]),
	},
	{ error: retiredKeyMessage },
);

const registrySchema = z.strictObject({
	schema: z.literal(1),
	// The names are checked here, not as the record's key schema, so the message names the key.
	agents: z
		.record(z.string(), agentSchema)
		.default({})
		.superRefine((agents, ctx) => {
			for (const name of Object.keys(agents)) {
				if (!AGENT_NAME.test(name)) ctx.addIssue({ code: 'custom', path: [name], message: `'${name}' is not an Agent name: lower-case letters, digits and dashes` });
			}
		}),
});

export const registryFormat: VersionedFormat<z.infer<typeof registrySchema>> = { name: REGISTRY_FILE, current: 1, schema: registrySchema };

export interface Agent {
	name: string;
	/** The Memory home whose registry names it, so the one that holds its request threads. */
	home: string;
	/** The project key of the one repository it owns; an Agent with none owns no repository. */
	store?: string;
	systems: string[];
}

export const registryPath = (home: string) => join(home, REGISTRY_FILE);

/** The Agents in the registry, in the file's order; none when there is no registry. */
export function readRegistry(home: string): Agent[] {
	const file = readVersioned(registryPath(home), registryFormat);
	return Object.entries(file?.agents ?? {}).map(([name, { store, systems }]) => ({ name, home, store, systems }));
}

/** The Agents of the registries of `homes`, in the order of the homes. */
export const readRegistries = (homes: readonly string[]): Agent[] => homes.flatMap(readRegistry);

/** The Agent named `name`, if the registry has one. */
export const agentNamed = (agents: readonly Agent[], name: string): Agent | undefined => agents.find((agent) => agent.name === name);

/** The Agents that own the repository `key`. */
export const ownersOf = (agents: readonly Agent[], key: string): Agent[] => agents.filter((agent) => agent.store === key);

/** One message per repository that more than one Agent owns. */
export function registryProblems(agents: readonly Agent[]): string[] {
	const keys = [...new Set(agents.flatMap(({ store }) => store ?? []))];
	return keys.flatMap((key) => {
		const owners = ownersOf(agents, key);
		return owners.length > 1 ? [`${key} has ${owners.length} owners (${owners.map((a) => a.name).join(', ')}); a repository has one`] : [];
	});
}

/** The Agent of a session and how it was found. */
export interface SessionAgent {
	agent: Agent;
	/** `owner`: it owns the repository the session runs in; `host`: the session host named it for a free folder. */
	by: 'owner' | 'host';
	/** Absent when the session host named none (a session the Operator started). */
	role?: Role;
}

export interface SessionAgentResult {
	agent?: SessionAgent;
	/** What does not fit: a broken registry, an unknown name, a repository with two owners. Never fatal to a session. */
	notes: string[];
}

/**
 * The Agent of a session in the repository `key` (none outside a repository),
 * from the registries of the homes the session reads.
 * The owner of the repository wins over the name the session host gives, so a
 * session never works in a repository as an Agent that does not own it.
 */
export function sessionAgent(homes: readonly string[], env: NodeJS.ProcessEnv, key: string | undefined): SessionAgentResult {
	let agents: Agent[];
	try {
		agents = readRegistries(homes);
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { notes: [`the Agent registry is left out: ${error.message}`] };
	}
	const notes: string[] = [];
	const named = env[AGENT_ENV] || undefined;
	const rawRole = env[ROLE_ENV] || undefined;
	const role = ROLES.find((r) => r === rawRole);
	if (rawRole && !role) notes.push(`${ROLE_ENV}=${rawRole} is not a role (${ROLES.join(', ')}); the session has none`);
	const owners = key ? ownersOf(agents, key) : [];
	if (owners.length > 1) {
		notes.push(`${key} has ${owners.length} owners in the registry (${owners.map((a) => a.name).join(', ')}); the session has no Agent until one is removed`);
		return { notes };
	}
	const [owner] = owners;
	if (owner) {
		if (named && named !== owner.name) notes.push(`the session host named the Agent ${named}, but ${owner.name} owns this repository; the session is ${owner.name}'s`);
		return { agent: { agent: owner, by: 'owner', role }, notes };
	}
	if (!named) return { notes };
	const agent = agentNamed(agents, named);
	if (!agent) return { notes: [...notes, `${AGENT_ENV}=${named} names no Agent in ${homes.map(registryPath).join(' or ')}`] };
	return { agent: { agent, by: 'host', role }, notes };
}

/** The session's Agent in one line, for the session start and `kalfa agent list`. */
export function sessionAgentLine({ agent, by, role }: SessionAgent): string {
	const why = by === 'owner' ? 'it owns this repository' : 'named by the session host; no Agent owns this folder';
	const store = agent.store ? `store ${agent.store}` : 'no store yet';
	return `Agent ${agent.name} (${why}; ${store}), ${role ? `${role} session` : 'no role (the session host named none)'}`;
}

/** The repositories among `keys` that no Agent owns. */
export const unowned = (agents: readonly Agent[], keys: readonly string[]): string[] => [...new Set(keys)].filter((key) => !ownersOf(agents, key).length);
