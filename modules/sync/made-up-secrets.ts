// Made-up secrets for the tests, put together while a test runs: GitHub refuses
// a push of a file that holds one, and so would kalfa's own scan. The values
// come from a hash of their name, so every run has the same ones.
import { createHash } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** `length` characters that look like a generator's. */
export function madeUp(name: string, length: number, alphabet = ALPHABET): string {
	let text = '';
	for (let round = 0; text.length < length; round++) for (const byte of createHash('sha512').update(`${name} ${round}`).digest()) text += alphabet[byte % alphabet.length];
	return text.slice(0, length);
}

export const HEX = '0123456789abcdef';
export const BASE64 = `${ALPHABET}+/`;

export const githubToken = (name = 'github'): string => `${'gh'}p_${madeUp(name, 36)}`;

/** A key block of `kind`, such as `RSA `, with `length` characters in it. */
export const keyBlock = (kind: string, length: number): string => {
	const body = `MC4CAQAwBQYDK2Vw${madeUp(`key ${kind}`, length - 16, BASE64)}`.replace(/.{64}/g, '$&\n');
	return ['BEGIN', 'END'].map((word) => `-----${word} ${kind}PRIVATE KEY-----`).join(`\n${body}\n`);
};
