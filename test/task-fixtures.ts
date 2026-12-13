// Task Records for the tests, where the repository keeps them: in its layer of
// the test's Memory home, or still in the checkout's private folder.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mainCheckout, statePath } from '../src/core/private-dir.ts';
import { renderRecord, type TaskRecord } from '../src/core/task-record.ts';
import { changeRecord, readRecord } from '../src/core/task-store.ts';

type Text = Omit<TaskRecord, 'path'>;

/** Writes the record as it is given, over one that is there, and returns its path. */
export const putRecord = (root: string, record: Text, env: NodeJS.ProcessEnv): string => changeRecord(root, record.id, env, 'a record of a test', () => ({ ...record })).path;

/** Writes the record into the checkout's private folder, as every kalfa did before the records moved into the Memory home. */
export function putOldRecord(root: string, record: Text): string {
	const path = statePath(root, 'tasks', `${record.id}.md`);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, renderRecord(record));
	return path;
}

/** Makes `at` the time the record was last written. */
export function setWritten(root: string, id: string, env: NodeJS.ProcessEnv, at: Date): void {
	const record = readRecord(root, id, env)!;
	if (record.header.updated) writeFileSync(record.path, renderRecord({ ...record, header: { ...record.header, updated: at.toISOString() } }));
	else utimesSync(record.path, at, at);
}

/** A file in the private folder of the repository's main checkout. */
export const oldPlace = (root: string, ...parts: string[]): string => join(mainCheckout(root), '.kalfa', ...parts);
