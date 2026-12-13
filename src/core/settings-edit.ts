// A change of the machine settings by a command, with the Operator's comments
// and order kept. The result is checked before it is written.
import { readFileSync, writeFileSync } from 'node:fs';
import { type Document, parseDocument } from 'yaml';
import { settingsFormat, settingsPath } from './settings.ts';
import { parseVersioned } from './versioned-file.ts';

export function editSettings(env: NodeJS.ProcessEnv, change: (settings: Document) => void): void {
	const path = settingsPath(env);
	const settings = parseDocument(readFileSync(path, 'utf8'));
	change(settings);
	const text = settings.toString({ lineWidth: 0 });
	parseVersioned(text, path, settingsFormat);
	writeFileSync(path, text);
}
