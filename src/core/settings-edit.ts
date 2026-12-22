// A change of the machine settings by a command, with the Operator's comments
// and order kept. The result is checked before it is written, and it is put in
// place in one step: settings that cannot be read stop every session on a
// machine with two Memory homes (homes.ts).
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type Document, isScalar, isSeq, parseDocument, type YAMLSeq } from 'yaml';
import { isDefaultModule, standIn } from './listed-modules.ts';
import { type Settings, settingsFormat, settingsPath } from './settings.ts';
import { parseVersioned, yamlText } from './versioned-file.ts';

/** Makes the change, or with `dryRun` only checks it; returns the settings after it. */
export function editSettings(env: NodeJS.ProcessEnv, change: (settings: Document) => void, { dryRun = false } = {}): Settings {
	const path = settingsPath(env);
	const known = existsSync(path);
	const before = known ? readFileSync(path, 'utf8') : 'schema: 1\nmodules: []\n';
	const settings = parseDocument(before);
	change(settings);
	const text = yamlText(settings, before);
	const after = parseVersioned(text, path, settingsFormat);
	if (dryRun) return after;
	// The file can be a link into the Operator's own repository of settings.
	const target = known ? realpathSync(path) : path;
	const whole = `${target}.${process.pid}.new`;
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(whole, text, { mode: known ? statSync(target).mode & 0o777 : 0o644 });
	renameSync(whole, target);
	return after;
}

type ListKey = 'modules' | 'modules-off';

function listAt(settings: Document, key: ListKey): YAMLSeq | undefined {
	const list = settings.get(key, true);
	return isSeq(list) ? list : undefined;
}

/** Whether the item of a list means the Module `name`, also by a name that is gone. */
const means = (name: string) => (item: unknown): boolean => standIn(String(isScalar(item) ? item.value : item)) === name;

function takeOut(settings: Document, key: ListKey, name: string): void {
	const list = listAt(settings, key);
	if (list) list.items = list.items.filter((item) => !means(name)(item));
}

function putIn(settings: Document, key: ListKey, name: string): void {
	const list = listAt(settings, key);
	if (!list) return settings.set(key, settings.createNode([name]));
	if (list.items.some(means(name))) return;
	// An empty `modules: []` is in the flow style, which the names put into it would keep.
	if (!list.items.length) list.flow = false;
	list.add(settings.createNode(name));
}

/** Turns the Module `name` on for the machine. A default Module needs its name in `modules` only where it has settings of its own (defaultsOn). */
export function turnOn(settings: Document, name: string): void {
	takeOut(settings, 'modules-off', name);
	if (!listAt(settings, 'modules-off')?.items.length) settings.delete('modules-off');
	if (!isDefaultModule(name) || settings.hasIn(['settings', name])) putIn(settings, 'modules', name);
}

/** Turns the Module `name` off for the machine, which a default Module needs a name in `modules-off` for. */
export function turnOff(settings: Document, name: string): void {
	takeOut(settings, 'modules', name);
	if (isDefaultModule(name)) putIn(settings, 'modules-off', name);
}
