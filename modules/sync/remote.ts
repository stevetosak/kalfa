// The remote of the Shared home: a private repository over ssh with a key of
// its own, or a repository on this machine. ssh runs with nothing of the
// Operator's own settings, agent or known hosts, so a sync never waits for a
// person and reaches this one host with this one key.
import { homedir } from 'node:os';
import { quote } from 'shell-quote';
import { KalfaError } from '../../src/core/errors.ts';
import { SyncFault, type Trouble } from './trouble.ts';

export interface Remote {
	/** As git takes it. */
	url: string;
	/** Its address on the web, where a read without a login must be refused; none for a path on this machine. */
	web?: string;
	host?: string;
}

const HOST = '[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?';
const SCP = new RegExp(`^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?(${HOST}):(?!/)([^\\s'"\\\\]+)$`);
const SSH = new RegExp(`^ssh://(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?(${HOST})(?::\\d+)?/([^\\s'"\\\\]+)$`);

export function parseRemote(text: string): Remote {
	if (text.startsWith('/')) return { url: text };
	if (text.startsWith('~/')) return { url: `${homedir()}${text.slice(1)}` };
	const [, host, path] = SSH.exec(text) ?? (text.includes('://') ? [] : (SCP.exec(text) ?? []));
	if (!host || !path) throw new KalfaError(`'${text}' is not a remote for the Shared home: give the ssh URL of the private repository (git@<host>:<owner>/<repository>.git), or an absolute path on this machine`);
	return { url: text, host, web: `https://${host}/${path.replace(/\/+$/, '').replace(/(?:\.git)?$/, '.git')}` };
}

/** A file name as ssh reads it in an option: in quotes, for a blank in it, and with no % of its own. */
const sshPath = (path: string): string => `"${path.replaceAll('%', '%%')}"`;

/**
 * The ssh command for git. A host that kalfa has not met is accepted the first
 * time and remembered in a file of its own; another key of a known host is
 * refused from then on.
 */
export function sshCommand(key: string, knownHosts: string): string {
	const options = {
		IdentityFile: sshPath(key),
		IdentitiesOnly: 'yes',
		IdentityAgent: 'none',
		PreferredAuthentications: 'publickey',
		BatchMode: 'yes',
		StrictHostKeyChecking: 'accept-new',
		UserKnownHostsFile: sshPath(knownHosts),
		GlobalKnownHostsFile: '/dev/null',
		ControlMaster: 'no',
		ControlPath: 'none',
		// A connection that died ends by itself, also when the kalfa that waited for it is gone.
		ConnectTimeout: '10',
		ServerAliveInterval: '5',
		ServerAliveCountMax: '3',
	};
	return quote(['ssh', '-F', '/dev/null', ...Object.entries(options).flatMap(([name, value]) => ['-o', `${name}=${value}`])]);
}

/** git's and ssh's words for a remote that says no: the key, the repository or the push is not welcome, and no later try changes that. */
const REFUSED = /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|Permission denied|denied to deploy key|read[- ]only|Repository not found|does not appear to be a git repository/i;
/** Their words for one that did not answer, or lost the connection. The first of them come from ssh, whatever its reason is. */
const NO_ANSWER =
	/ssh: (?:connect to host|Could not resolve hostname)|Connection (?:closed|reset|refused|timed out|to \S+ (?:closed|timed out))|Operation timed out|Timeout, server|Network is (?:unreachable|down)|No route to host|name resolution|kex_exchange_identification|Broken pipe|early EOF|unexpected disconnect|Internal Server Error|(?:temporarily|service|currently) unavailable|try again later/i;
/** A push that arrived and was not taken. */
const REJECTED = /\[remote rejected\]/;

function kindOfAnswer(stderr: string, said: string): Trouble['kind'] {
	if (REFUSED.test(stderr)) return 'remote';
	// ssh can end without a word, as when the network goes away.
	if (!said || NO_ANSWER.test(stderr)) return 'offline';
	return REJECTED.test(stderr) ? 'remote' : 'other';
}

/** What went wrong at the remote, in the words of the Operator where git's are not clear, with its kind: git answers a network that is gone and a key that is refused in the same way. */
export function remoteFault(stderr: string): SyncFault {
	const said = stderr
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line && !/^(?:remote:\s*$|Please make sure you have|and the repository exists|Warning: Permanently added|fatal: the remote end hung up|fatal: Could not read from remote)/.test(line))
		.join(' / ');
	return new SyncFault({ kind: kindOfAnswer(stderr, said) }, faultWords(stderr, said));
}

function faultWords(stderr: string, said: string): string {
	if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/.test(stderr)) return "the host has another key than at the first connection, so nothing was sent: check the key with the host's own page before you take its line out of known_hosts";
	if (/Permission denied \(|denied to deploy key|key is marked as read only/.test(stderr)) return `the remote refused the key: it must be a key of that repository, with write access and without a passphrase (${said})`;
	if (/Repository not found/.test(stderr)) return `the key opens no such repository (${said})`;
	return said || 'git gave no reason';
}
