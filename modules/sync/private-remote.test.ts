// The question that tells a private remote, against a server on this machine:
// only a refusal that asks for a login is a proof.
import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { askWithoutLogin } from './private-remote.ts';

const asked: { url?: string; login?: string }[] = [];
const answers: Record<string, RequestListener> = {
	'/private.git': (_, answer) => answer.writeHead(401, { 'www-authenticate': 'Basic realm="a forge"' }).end('Repository not found.'),
	'/open.git': (_, answer) => answer.writeHead(200, { 'content-type': 'application/x-git-upload-pack-advertisement' }).end('refs'),
	'/bare-refusal.git': (_, answer) => answer.writeHead(401).end(),
	'/gone.git': (_, answer) => answer.writeHead(404).end(),
	'/fault.git': (_, answer) => answer.writeHead(503).end(),
	'/moved.git': (_, answer) => answer.writeHead(302, { location: '/open.git/info/refs' }).end(),
	'/silent.git': () => undefined,
};
const server = createServer((request, answer) => {
	asked.push({ url: request.url, login: request.headers.authorization });
	answers[request.url!.replace(/\/info\/refs\?.*/, '')]!(request, answer);
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
after(() => {
	server.closeAllConnections();
	server.close();
});
const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

test('a refusal that asks for a login proves that the remote is private, an answer that it is open, and all else nothing', async () => {
	const said = async (path: string) => askWithoutLogin(`${at}${path}`, 2_000);
	assert.equal(await said('/private.git'), 'refused');
	assert.equal(await said('/open.git'), 'open');
	for (const path of ['/bare-refusal.git', '/gone.git', '/fault.git', '/moved.git']) assert.equal(await said(path), 'none', path);
	assert.deepEqual(asked[0], { url: '/private.git/info/refs?service=git-upload-pack', login: undefined }, 'the first question of a git fetch, with no login');
});

test('a host that is silent or not there proves nothing, within the time it is given', async () => {
	const start = Date.now();
	assert.equal(await askWithoutLogin(`${at}/silent.git`, 200), 'none');
	assert.ok(Date.now() - start < 1_000);
	assert.equal(await askWithoutLogin('http://127.0.0.1:1/r.git', 1_000), 'none');
});
