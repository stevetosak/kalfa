// A Task that a command names and that is not on this machine: another machine
// can have started it after the last sync here (ADR 0004). The command then takes
// in once what the others sent, in the time that a session start has, and looks
// again. What stood in the way of that is told, since the Task can be there all
// the same. Nothing waits where a sync can bring no Task, and no hook looks for
// one through this file.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HomeSyncOf } from './home-sync.ts';
import { twoHomes } from './memory/homes.ts';
import { loadSettings } from './settings.ts';
import type { TaskRecord } from './task-record.ts';
import { archiveOf, readRecord, taskStore } from './task-store.ts';

export interface FoundTask {
	record?: TaskRecord;
	/** Why there is none here while another machine can have it, as an error says it. */
	missing?: string;
}

/** Whether a sync can bring the Task `id`: the records of the repository are in the Shared home, and it did not leave for the archive there. */
function canArrive(root: string, id: string, env: NodeJS.ProcessEnv): boolean {
	const { layer } = taskStore(root, env);
	return layer !== undefined && layer.home === twoHomes(env)?.shared && !existsSync(join(archiveOf(layer).tasks, `${id}.md`));
}

/** The Task `id` of the repository at `root`, for a command that names it. */
export async function findTask(root: string, id: string, env: NodeJS.ProcessEnv, homeSyncOf: HomeSyncOf | undefined): Promise<FoundTask> {
	const here = readRecord(root, id, env);
	if (here || !homeSyncOf || !canArrive(root, id, env)) return { record: here };
	const sync = await homeSyncOf(env, loadSettings(env));
	if (!sync) return {};
	const inTheWay = await sync.receive();
	const record = readRecord(root, id, env);
	if (record || inTheWay === undefined) return { record };
	return { missing: `no Task Record '${id}' on this machine, and another one can have it, since not all that the others sent is here. ${inTheWay}` };
}
