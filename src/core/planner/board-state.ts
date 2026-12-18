// What booster keeps of its cards on this machine alone, beside its other state
// (ADR 0006): its name for this machine, and the ids of the cards that it has an
// aside or a start for. The move changes neither file; it needs the name, and
// counts that each of these ids still has its Note. Part 8 of the Plan takes
// this file away.
import { existsSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { KalfaError } from '../errors.ts';
import { parseObject } from './note.ts';

export interface BoardState {
	/** The files that are there. */
	files: string[];
	/** The name that booster gives this machine. */
	machine: string;
	/** The ids of the cards with an aside, with a start, and with a wait. */
	ids: string[];
}

const byId = z.record(z.string(), z.unknown()).nullish();
const hereSchema = z.looseObject({ machine: z.string().optional(), asides: byId });
const startsSchema = z.looseObject({ given: byId, waits: byId });

function read<T>(path: string, schema: z.ZodType<T>): T | undefined {
	if (!existsSync(path)) return undefined;
	const data = schema.safeParse(parseObject(readFileSync(path, 'utf8'), path));
	if (!data.success) throw new KalfaError(`${path}: not what booster keeps of its cards`);
	return data.data;
}

/** The name that booster gives a machine when it first keeps a card there. */
const nameOfHost = (host: string): string => host.toLowerCase().split('.')[0] || 'this machine';

export function boardState(env: NodeJS.ProcessEnv, host = hostname()): BoardState {
	const dir = join(env.XDG_STATE_HOME || join(env.HOME || homedir(), '.local', 'state'), 'booster');
	const [herePath, startsPath] = [join(dir, 'cards-here.json'), join(dir, 'cards-starts.json')];
	const here = read(herePath, hereSchema);
	const starts = read(startsPath, startsSchema);
	return {
		files: [herePath, startsPath].filter((path) => existsSync(path)),
		machine: here?.machine || nameOfHost(host),
		ids: [here?.asides, starts?.given, starts?.waits].flatMap((kept) => Object.keys(kept ?? {})),
	};
}
