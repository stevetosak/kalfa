import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASE64, githubToken, HEX, keyBlock, madeUp } from './made-up-secrets.ts';
import { scanForSecrets } from './secret-scan.ts';

const rulesIn = async (text: string) => (await scanForSecrets([{ file: 'f', text }])).map((finding) => finding.rule);
const base64 = (text: string) => Buffer.from(text).toString('base64');

test('the secret scan finds keys by their form, and values that only their name makes a secret', async () => {
	const secrets: Record<string, [text: string, rule: string]> = {
		'a GitHub token': [`push with ${githubToken()}`, 'github'],
		'a Slack token': [`x${'ox'}b-${madeUp('a', 12, '123456789')}-${madeUp('b', 12, '123456789')}-${madeUp('c', 24)}`, 'slack'],
		'a login in a URL': [`postgres://app:${madeUp('db', 20)}@db.internal:5432/app`, 'database-connection-string'],
		'an RSA key': [keyBlock('RSA ', 1600), 'private-key'],
		'a short key block': [keyBlock('', 64), 'private-key'],
		'the first lines of a key in JSON': [JSON.stringify({ key: keyBlock('', 1600).slice(0, 200) }), 'private-key'],
		'a key in a Kubernetes Secret': [`  tls.key: ${base64(keyBlock('EC ', 160))}`, 'private-key'],
		'a Google API key': [`const key = "${'AI'}za${madeUp('google', 35)}"`, 'google-api-key'],
		'a JWT': [`Bearer ${'ey'}J${madeUp('head', 30)}.${'ey'}J${madeUp('claims', 60)}.${madeUp('sign', 43)}`, 'jwt'],
		'an age key': [`AGE-SECRET${'-KEY'}-1${madeUp('age', 58, 'QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L')}`, 'age-key'],
		'a registry login': [`{"auths":{"ghcr.io":{"auth":"${base64(`me:${madeUp('login', 36)}`)}"}}}`, 'registry-login'],
		'an env file': [`HCLOUD_TOKEN=${madeUp('hcloud', 64)}`, 'named-secret'],
		'an env file with a hex value': [`export SESSION_SECRET=${madeUp('session', 64, HEX)}`, 'named-secret'],
		YAML: [`  password: ${madeUp('yaml', 16)}`, 'named-secret'],
		'HCL, aligned': [`api_token   = "${madeUp('hcl', 40)}"`, 'named-secret'],
		'code, with signs in the value': [`SECRET_KEY = '${madeUp('django', 50, 'abcdefghijklmnopqrstuvwxyz0123456789!@#%^&*(-_=+)')}'`, 'named-secret'],
		'a value that starts with a slash, as base64 can': [`AccountKey=/${madeUp('azure', 85, BASE64)}==`, 'named-secret'],
	};
	for (const [name, [text, rule]] of Object.entries(secrets)) assert.deepEqual(await rulesIn(text), [rule], name);
});

test('the secret scan passes over hashes, references, names, placeholders and public keys', async () => {
	const harmless = [
		`commit ${madeUp('commit', 40, HEX)}\nimage: ghcr.io/o/app@sha256:${madeUp('digest', 64, HEX)}`,
		`"integrity": "sha512-${madeUp('lock', 86, BASE64)}=="`,
		'PASSWORD: ${{ secrets.DATABASE_PASSWORD_2 }}',
		'DATABASE_URL: postgres://app:${DB_PASSWORD}@db:5432/app\npostgresql://app:<password>@db:5432/app',
		'const url = "postgres://app:app_dev_password@localhost:5432/app";',
		'const password = process.env.DATABASE_PASSWORD_V2;\nconst token = await getAccessToken2(session);\nconst secret = settings.oauth2ClientSecret;',
		'interface Login { password: string; accessTokenWrapper: OAuth2TokenWrapperDto }',
		'API_KEY=xxxxxxxxxxxxxxxxxxxx1\nTOKEN=<your-token-here-1>\nSECRET=your-secret-goes-here-1',
		'secretName: app-database-credentials-2\ntokenPath: /var/run/secrets/token2/value',
		'{"token_invalid":"This token is not valid any more 1"}',
		`encryptedData:\n  password: AgB${madeUp('sealed', 600, BASE64)}`,
		`Paste it between \`-----BEGIN ${'PRIVATE'} KEY-----\` and \`-----END ${'PRIVATE'} KEY-----\`.`,
		keyBlock('', 300).replaceAll('PRIVATE', 'PUBLIC'),
	];
	for (const text of harmless) assert.deepEqual(await rulesIn(text), [], text.slice(0, 60));
});

test('a finding names the file, the line and the rule, and never the secret', async () => {
	const token = githubToken();
	const found = await scanForSecrets([
		{ file: 'src/a.ts', text: `one\ntwo\r\n// ${token} ${token}\n` },
		{ file: 'src/b.ts', text: `const token = "${token}";`, lines: [41] },
	]);
	assert.deepEqual(found, [
		{ file: 'src/a.ts', line: 3, rule: 'github' },
		{ file: 'src/b.ts', line: 41, rule: 'github' },
	]);
	assert.ok(!JSON.stringify(found).includes(token.slice(4, 12)));
});

test('a comment on the line waives a finding, for both kinds of rules', async () => {
	assert.deepEqual(await rulesIn(`const example = "${githubToken()}"; // secretlint-disable-line`), []);
	assert.deepEqual(await rulesIn(`PASSWORD=${madeUp('waived', 20)} # secretlint-disable-line`), []);
});
