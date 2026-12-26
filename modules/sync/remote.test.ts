// What git and ssh say when the remote cannot be used, and what kind of thing
// each is: git ends with the same code for all of them, so only its words tell a
// network that is gone from a key that is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { remoteFault } from './remote.ts';

const AFTER = 'fatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n';

const SAID = {
	offline: [
		`ssh: Could not resolve hostname github.com: Temporary failure in name resolution\n${AFTER}`,
		`ssh: connect to host github.com port 22: Network is unreachable\n${AFTER}`,
		`ssh: connect to host github.com port 22: Connection timed out\n${AFTER}`,
		`kex_exchange_identification: Connection closed by remote host\n${AFTER}`,
		`Connection closed by 140.82.121.4 port 22\n${AFTER}`,
		`Timeout, server github.com not responding.\nfatal: the remote end hung up unexpectedly\n`,
		'fetch-pack: unexpected disconnect while reading sideband packet\nfatal: early EOF\n',
		'To git@github.com:o/r.git\n!\tHEAD:refs/heads/memory\t[remote rejected] (Internal Server Error)\n',
		AFTER,
	],
	remote: [
		`git@github.com: Permission denied (publickey).\n${AFTER}`,
		`no such identity: /keys/memory: No such file or directory\ngit@github.com: Permission denied (publickey).\n${AFTER}`,
		`ERROR: Repository not found.\n${AFTER}`,
		`fatal: '/srv/memory.git' does not appear to be a git repository\n${AFTER}`,
		`ERROR: The key you are authenticating with has been marked as read only.\n${AFTER}`,
		`ERROR: This repository was archived so it is read-only.\n${AFTER}`,
		`@@@@@@@@\n@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\n@@@@@@@@\nHost key verification failed.\n${AFTER}`,
		'To git@github.com:o/r.git\n!\tHEAD:refs/heads/memory\t[remote rejected] (push declined due to repository rule violations)\n',
	],
	other: ['error: cannot run ssh: No such file or directory\nfatal: unable to fork\n', 'fatal: bad object 1234\n'],
};

for (const [kind, texts] of Object.entries(SAID)) {
	test(`what is said when it is ${kind}`, () => {
		for (const text of texts) assert.equal(remoteFault(text).trouble.kind, kind, text);
	});
}
