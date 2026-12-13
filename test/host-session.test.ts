// The name of a session has its machine (ADR 0004).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type HostSession, hostSessionOf, isElsewhere, sameSession, sessionWords } from '../src/core/host-session.ts';
import { tempDir } from './helpers.ts';

/** The environment of a booster session on a machine with these settings. */
function inBooster(settings: string): NodeJS.ProcessEnv {
	const HOME = tempDir();
	mkdirSync(join(HOME, '.config', 'kalfa'), { recursive: true });
	writeFileSync(join(HOME, '.config', 'kalfa', 'config.yaml'), settings);
	return { HOME, BOOSTER_SESSION_ID: 's1', BOOSTER_SOCKET: '/run/b' };
}

const of = (id: string, machine?: string): HostSession => ({ host: 'booster', id, ...(machine && { machine }) });

test('a session is named with the machine of the settings, and with none where they cannot be read, so no session fails for it', () => {
	assert.deepEqual(hostSessionOf(inBooster('schema: 1\nmachine: desk\n')), of('s1', 'desk'));
	assert.deepEqual(hostSessionOf({ ...inBooster('schema: 1\nmachine: desk\n'), BOOSTER_SOCKET: '', HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1' }), { host: 'herdr', id: 'w1:p1', machine: 'desk' });
	assert.deepEqual(hostSessionOf(inBooster('schema: 1\nmachine: "A desk"\n')), of('s1'));
});

test('two names are one session only on one machine; a name without a machine is this one\'s', () => {
	const env = inBooster('schema: 1\nmachine: desk\n');
	assert.deepEqual([sameSession(of('s1', 'desk'), of('s1', 'desk')), sameSession(of('s1', 'desk'), of('s1')), sameSession(of('s1', 'desk'), of('s1', 'mac')), sameSession(of('s1', 'desk'), undefined)], [true, true, false, false]);
	assert.deepEqual([of('s1', 'mac'), of('s1', 'desk'), of('s1'), undefined].map((session) => isElsewhere(session, env)), [true, false, false, false]);
	assert.equal(isElsewhere(of('s1', 'mac'), inBooster('schema: 1\nmachine: "A desk"\n')), false, 'a machine without a name cannot tell');
	assert.deepEqual([sessionWords(of('s1', 'mac')), sessionWords(of('s1'))], ['booster session s1 on mac', 'booster session s1']);
});
