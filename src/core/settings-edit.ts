// A change of the machine settings by a command, with the Operator's comments
// and order kept. The result is checked before it is written, and it is put in
// place in one step: settings that cannot be read stop every session on a
// machine with two Memory homes (homes.ts).
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type Document, parseDocument } from 'yaml';
import { settingsFormat, settingsPath } from './settings.ts';
import { parseVersioned } from './versioned-file.ts';

export function editSettings(env: NodeJS.ProcessEnv, change: (settings: Document) => void): void {
	const path = settingsPath(env);
	const known = existsSync(path);
	const settings = parseDocument(known ? readFileSync(path, 'utf8') : 'schema: 1\nmodules: []\n');
	change(settings);
	const text = settings.toString({ lineWidth: 0 });
	parseVersioned(text, path, settingsFormat);
	// The file can be a link into the Operator's own repository of settings.
	const target = known ? realpathSync(path) : path;
	const whole = `${target}.${process.pid}.new`;
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(whole, text, { mode: known ? statSync(target).mode & 0o777 : 0o644 });
	renameSync(whole, target);
}
