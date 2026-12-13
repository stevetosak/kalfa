// What the secret scan adds to secretlint. Its rules know a provider's key by
// the key's form; the rules here find a value that only its name says is a
// secret, and the key formats secretlint passes over. They are secretlint
// rules themselves, so one pass looks for all of them and the comment that
// waives a line (`secretlint-disable-line`) holds for them too.
import type { SecretLintRuleCreator, SecretLintRulePattern } from '@secretlint/types';

/** The words that make a name one of a secret. */
const SECRET_WORDS = ['password', 'passwd', 'passphrase', 'secret', 'token', 'credential', ...['api', 'access', 'private', 'account', 'consumer', 'encryption'].flatMap((word) => ['', '_', '-'].map((sign) => `${word}${sign}key`))];

/**
 * `<a name with one of the words> <: or = or :=> <value>`, as an env file, YAML,
 * JSON, HCL and code write it. The value runs to the closing quote (group 1 to
 * 3), or without quotes to the next blank (group 4). A shorter value is mostly
 * one that a person made up for a test.
 */
const NAMED_VALUE = new RegExp(`(?:${SECRET_WORDS.join('|')})[\\w.-]{0,40}["'\`]?\\]?\\s{0,4}(?::=|=>|[:=])\\s{0,4}(?:"([^"\\s]{16,512})"|'([^'\\s]{16,512})'|\`([^\`\\s]{16,512})\`|([^\\s"'\`,;]{16,512}))`, 'gi');

/** The longest value of that kind: what is longer is encrypted text, or a key with a rule of its own. */
const LONGEST = 200;
/** A value that is filled in later, or that says it is none. */
const PLACEHOLDER = /\$\{|\{\{|^\$[a-z_(]|^<.*>$|^%\w+%$|\.{3}|\*{3}|x{6}|example|placeholder|change[-_]?me|your[-_]/i;
/** What code and paths have and an unquoted value of an env file has not. */
const CODE = /[()[\]{}<>\\]|^(?:@|\.{0,2}\/[a-z0-9._-]+(?:\/|$)|~|[Hh]ttps?:)|^[A-Za-z_][\w$]{0,30}(?:\??\.[A-Za-z_][\w$]{0,30})+$/;
/** Words joined by signs, with few digits among them: the name of something. */
const NAME = /^[a-z][a-z0-9]*(?:[-_.:/][a-z0-9]+)+$/;

const count = (text: string, regex: RegExp) => text.match(regex)?.length ?? 0;

/**
 * Whether letters and digits are mixed as a generator mixes them. The case
 * changes more often there than in `camelCase`, or there are some digits; one
 * alone is in many a type's name, such as `OAuth2Client`, which has no quotes.
 */
function isMixed(text: string, quoted: boolean): boolean {
	return /[a-z]/i.test(text) && (count(text, /\d/g) >= (quoted ? 1 : 2) || count(text, /[a-z][A-Z]/g) >= text.length / 6);
}

/** How much of the randomness a text of its length can have it has, from 0 to 1. */
function randomness(text: string, alphabet: number): number {
	const counts = new Map<string, number>();
	for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
	const bits = [...counts.values()].reduce((sum, n) => sum - (n / text.length) * Math.log2(n / text.length), 0);
	return bits / Math.log2(Math.min(text.length, alphabet));
}

/** Whether a value that is named as a secret looks like one that a generator made. */
function isGenerated(value: string, quoted: boolean): boolean {
	if (value.length > LONGEST || !isMixed(value, quoted) || PLACEHOLDER.test(value) || (!quoted && CODE.test(value))) return false;
	if (NAME.test(value) && count(value, /\d/g) < value.length / 5) return false;
	return randomness(value, /^[0-9a-f]+$/i.test(value) ? 16 : 64) >= 0.8;
}

/** A pattern that secretlint runs where one of the keywords is; `isSecret` looks at what its groups caught. */
const pattern = (regex: RegExp, keywords: string[], { scope = 'line', isSecret = () => true }: { scope?: 'line' | 'file'; isSecret?: (groups: readonly (string | undefined)[]) => boolean } = {}): SecretLintRulePattern => ({
	pattern: regex,
	keywords,
	scope,
	report(match, context) {
		if (isSecret(match.captures.slice(1))) context.report({ message: { message: 'a secret', messageId: 'SECRET', data: undefined }, range: match.range });
	},
});

const rule = (id: string, ...patterns: SecretLintRulePattern[]): SecretLintRuleCreator => ({
	messages: {},
	meta: { id, type: 'scanner', recommended: true, supportedContentTypes: ['text'] },
	patterns,
});

/** `PRIVATE KEY` in base64, at each of the three places it can have in a group of three bytes. */
const ENCODED_KEY = ['UFJJVkFURSBLRV', 'BSSVZBVEUgS0VZ', 'QUklWQVRFIEtFW'];

/** The id of the rule that goes by the name alone; another rule on the same line knows what the secret is. */
export const NAMED_SECRET = 'named-secret';

export const ownRules: readonly SecretLintRuleCreator[] = [
	rule(NAMED_SECRET, pattern(NAMED_VALUE, SECRET_WORDS, { isSecret: ([double, single, back, bare]) => isGenerated(double ?? single ?? back ?? bare ?? '', bare === undefined) })),
	rule(
		'private-key',
		// secretlint wants the whole block with 100 characters in it, and an Ed25519 key has 64.
		pattern(/-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?:\s|\\[nr]|[A-Za-z-]+: [^\n]*\n){0,40}[A-Za-z0-9+/]{20}/g, ['PRIVATE KEY'], { scope: 'file' }),
		// As a Kubernetes Secret and a kubeconfig hold it.
		pattern(new RegExp(`LS0tLS1CRUdJTi[A-Za-z0-9+/]{0,30}(?:${ENCODED_KEY.join('|')})`, 'g'), ['LS0tLS1CRUdJTi']),
	),
	rule('age-key', pattern(/AGE-SECRET-KEY-1[A-Z0-9]{58}/g, ['AGE-SECRET-KEY-1'])),
	rule('google-api-key', pattern(/(?<![\w-])AIza[\w-]{35}(?![\w-])/g, ['AIza'])),
	rule('jwt', pattern(/(?<![\w-])eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{20,}/g, ['eyJ'])),
	rule('registry-login', pattern(/"auth"\s*:\s*"[A-Za-z0-9+/]{20,}={0,2}"/g, ['"auth"'])),
];

/** URLs with a login that secretlint reports and that are none: a password to fill in, and a server on the machine itself. */
const NO_LOGIN = ['/:<[^>\\s]*>@/', '/@(?:localhost|127\\.0\\.0\\.1|\\[::1\\])(?:[:/?]|$)/'];

/** secretlint's options by rule id, without the prefix. */
export const ruleOptions: Readonly<Record<string, { allows: string[] }>> = {
	basicauth: { allows: NO_LOGIN },
	'database-connection-string': { allows: NO_LOGIN },
};
