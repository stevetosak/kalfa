// The secret scan that runs before code or memory leaves this machine (ADR
// 0004): secretlint's rules and kalfa's own (secret-rules.ts), in this process
// and without the network. It answers with the place and the rule, never with
// the text it found, so a finding can be shown, logged and stored.
import type { SecretLintCoreResultMessage, SecretLintRuleCreator } from '@secretlint/types';
import { KalfaError } from '../../src/core/errors.ts';
import { NAMED_SECRET, ownRules, ruleOptions } from './secret-rules.ts';

/** One text to look at. */
export interface ScanText {
	/** How a finding names where the text is from: a path, or what it is. */
	file: string;
	text: string;
	/** The line in the file of each line of `text`, where `text` holds only some of them. */
	lines?: readonly number[];
}

export interface SecretFinding {
	file: string;
	/** The path of the file, where the text is from one. */
	path?: string;
	/** From 1. */
	line: number;
	rule: string;
}

/** Looks for secrets in each text; the one place to put another scanner. */
export type SecretScanner = (texts: Iterable<ScanText>) => Promise<SecretFinding[]>;

/** A rule's id as a finding names it. */
const shortId = (id: string) => id.replace('@secretlint/secretlint-rule-', '');

/** What the rules find in a text. Its messages hold the secret, so they stay in this file. */
type Linter = (file: string, text: string) => Promise<readonly SecretLintCoreResultMessage[]>;

/** secretlint starts with the first scan, not with the kalfa that could run one: a hook that scans nothing does not load it. */
let linter: Promise<Linter> | undefined;

async function load(): Promise<Linter> {
	const [{ lintSource }, { canaryRules }] = await Promise.all([import('@secretlint/core'), import('@secretlint/core/builtin')]);
	const rules = [...canaryRules, ...ownRules] as SecretLintRuleCreator[];
	const config = { rules: rules.map((rule) => ({ id: rule.meta.id, rule, options: ruleOptions[shortId(rule.meta.id)] })) };
	return async (file, text) => {
		try {
			// The newline at the end: without one a waiver on the last line does not hold.
			const source = { filePath: file, content: `${text}\n`, ext: '', contentType: 'text' as const };
			return (await lintSource({ source, options: { config, noPhysicFilePath: true } })).messages;
		} catch {
			// The reason stays out: it could hold a part of the text.
			throw new KalfaError(`the secret scan of ${file} failed`);
		}
	};
}

/** The findings in the order of the texts and their lines. A line has one, with the rule that says most about it. */
export const scanForSecrets: SecretScanner = async (texts) => {
	const lint = await (linter ??= load());
	const findings: SecretFinding[] = [];
	for (const { file, text, lines } of texts) {
		const messages = await lint(file, text);
		const ruleAt = new Map<number, string>();
		for (const { ruleId, range } of messages) {
			const at = text.slice(0, range[0]).split('\n').length;
			const line = lines?.[at - 1] ?? at;
			if ((ruleAt.get(line) ?? NAMED_SECRET) === NAMED_SECRET) ruleAt.set(line, shortId(ruleId));
		}
		for (const [line, rule] of ruleAt) findings.push({ file, line, rule });
	}
	return findings;
};
