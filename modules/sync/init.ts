// How a machine starts to sync (ADR 0004), in steps that `kalfa sync init` puts
// together. The first machine makes the Shared home from its one Memory home:
// the new one is made whole beside it and scanned, then it is put in place, the
// sync list goes into the settings, and one commit takes out of the Local home
// what moved. A kalfa that is killed on the way leaves a machine that reads all
// its memory, and the same command goes on: without the list in the settings
// nobody reads the new home, and with it every session does. Another machine
// takes the remote's home as its Shared one and keeps its own whole.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readRegistry } from '../../src/core/agents.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { allLayers, commitHandEdits, commitHome } from '../../src/core/memory/home.ts';
import { homeFormat } from '../../src/core/memory/home-format.ts';
import { removeHomeLock } from '../../src/core/memory/home-lock.ts';
import { type TwoHomes, withHomesLock } from '../../src/core/memory/homes.ts';
import { copyToShared, isEmptyShare, moveShare, newFiles, planShare, removeFromLocal, type Share } from '../../src/core/memory/share.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { editSettings } from '../../src/core/settings-edit.ts';
import { listShares } from '../../src/core/sync-list.ts';
import { changesBetween, commitOf, homeGit } from './home-git.ts';
import { type Fault, faultsOf } from './home-files.ts';
import { faultsIn, newerAt } from './merge.ts';
import { REMOTE_REF, RemoteHome } from './remote-home.ts';
import { CLEAN_FILE, secretsFound } from './outgoing.ts';
import { scanCommits } from './scan-commits.ts';
import { scanForSecrets, type SecretFinding } from './secret-scan.ts';
import { SYNC_MODULE, type SyncTarget } from './settings.ts';
import { knownHostsPath, mergeDir, newHomeDir } from './sync-folder.ts';
import { faultLines } from './sync.ts';

/** The files of the request threads that go along with projects; the agents Module knows them. */
export type ThreadsOf = (homes: TwoHomes, keys: readonly string[]) => string[];

/** What the first machine's import takes along, with what stands in its way. */
export interface Import {
	share: Share;
	/** What the secret scan says of it. */
	findings: SecretFinding[];
	/** The files that nobody can read, which no sync sends. */
	faults: Fault[];
}

/** The projects that a home knows: those with a layer in it, and those of its Agents. */
export function projectsIn(home: string): string[] {
	const layers = allLayers(home).filter(({ name }) => name === 'project').map(({ label }) => label);
	return [...new Set([...layers, ...readRegistry(home).flatMap(({ store }) => store ?? [])])].sort();
}

const listedIn = ({ local, list }: TwoHomes): string[] => projectsIn(local).filter((key) => listShares(list, key));

const planImport = (homes: TwoHomes, threadsOf: ThreadsOf): Share => {
	const keys = listedIn(homes);
	return planShare(homes, { keys, personal: true, threads: threadsOf(homes, keys) });
};

/** What moved, in the commit that says so; it names no project, since it is read beside every one. */
const whatMoved = ({ layers }: Share): string => {
	const projects = layers.filter(({ name }) => name === 'project').length;
	return [layers.length > projects ? 'the Personal layer' : [], `${projects} project${projects === 1 ? '' : 's'}`].flat().join(' and ');
};

/** Makes the Shared home whole in the folder `dir`, which is empty or not there: one commit, with nothing of the old history. The homes in use stay as they are. */
export async function makeSharedHome(homes: TwoHomes, dir: string, threadsOf: ThreadsOf): Promise<Import> {
	const made = { ...homes, shared: dir };
	const share = planImport(made, threadsOf);
	const message = `the first Shared home: ${whatMoved(share)}`;
	if (isEmptyShare(share)) commitHome(dir, {}, message);
	else copyToShared(made, share, message);
	removeHomeLock(dir);
	const git = homeGit(dir);
	// One commit that no one has seen, so its name says nothing.
	const { findings } = await scanCommits(git, { tips: ['HEAD'], edits: commitOf(git, 'HEAD') }, scanForSecrets);
	return { share, findings, faults: faultsIn(git, 'HEAD', changesBetween(git, undefined, 'HEAD')) };
}

/** An empty place for a home that is not in use yet; what a killed kalfa left there goes. */
export function freshHomeDir(homes: TwoHomes): string {
	const dir = newHomeDir(homes.shared);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dirname(dir), { recursive: true });
	return dir;
}

const headOf = (home: string): string | undefined => (existsSync(join(home, '.git')) ? commitOf(homeGit(home), 'HEAD') : undefined);

/** Whether the Shared home is there and has a commit. */
export const hasSharedHome = ({ shared }: TwoHomes): boolean => headOf(shared) !== undefined;

/** Moves a Shared home that no session reads, since the settings have no sync list, out of the way; its new place. */
function setAside({ shared }: TwoHomes): string | undefined {
	rmSync(mergeDir(shared), { recursive: true, force: true });
	if (!existsSync(shared)) return undefined;
	const place = `${shared}.unused-${new Date().toISOString().replace(/[:.]/g, '-')}`;
	renameSync(shared, place);
	return place;
}

/** Refuses an import that would end at its first push. */
function refuseImport({ findings, faults }: Import): void {
	if (faults.length) throw new KalfaError(`files of the Memory home cannot be read, so nothing was moved: ${faultLines(faults)}. Put them right first`);
	if (findings.length) throw new KalfaError(`${secretsFound(findings, 'nothing was moved')}. ${CLEAN_FILE}, or keep the file's project off the list`);
}

/** How often the import starts again because a session wrote to the Local home meanwhile. */
const ROUNDS = 5;

/** The first machine's import. `aside`: where a Shared home that was not in use lies now. */
export async function importHome(env: NodeJS.ProcessEnv, homes: TwoHomes, threadsOf: ThreadsOf): Promise<{ share: Share; aside?: string }> {
	for (let round = 0; round < ROUNDS; round++) {
		if (headOf(homes.local)) commitHandEdits(homes.local);
		const from = headOf(homes.local);
		const dir = freshHomeDir(homes);
		const made = await makeSharedHome(homes, dir, threadsOf);
		refuseImport(made);
		const { share } = made;
		const done = withHomesLock(homes, () => {
			if (from) commitHandEdits(homes.local);
			if (headOf(homes.local) !== from) return undefined;
			const aside = setAside(homes);
			renameSync(dir, homes.shared);
			editSettings(env, (settings) => settings.set('sync-list', [...homes.list]));
			if (!isEmptyShare(share)) removeFromLocal(homes, share, whatMoved(share));
			return { share, aside };
		});
		if (done) return done;
	}
	throw new KalfaError('the Memory home was written to during each try, so nothing was moved: try again when the sessions are idle');
}

/** What is still to move on a machine that has a sync list: after an import that stopped half-way, or when the list was written by hand. */
export async function planRest(homes: TwoHomes, threadsOf: ThreadsOf): Promise<Import> {
	const share = planImport(homes, threadsOf);
	const files = newFiles(share).map((path) => ({ path, content: readFileSync(join(homes.local, path)) }));
	const paths = files.map(({ path }) => path);
	return { share, findings: await scanForSecrets(files.map(({ path, content }) => ({ file: path, text: content.toString('utf8') }))), faults: faultsOf(paths, files, homeFormat(homes.local)) };
}

/** Moves it. */
export async function importRest(homes: TwoHomes, threadsOf: ThreadsOf): Promise<Share> {
	refuseImport(await planRest(homes, threadsOf));
	return withHomesLock(homes, () => {
		// One that stopped between the files and their commit left them so.
		if (headOf(homes.local)) commitHandEdits(homes.local);
		const share = planImport(homes, threadsOf);
		if (!isEmptyShare(share)) moveShare(homes, share, whatMoved(share));
		return share;
	});
}

/** Brings the remote's home into an empty folder and checks every file of it. */
export async function fetchHome(homes: TwoHomes, target: SyncTarget): Promise<string> {
	const dir = freshHomeDir(homes);
	mkdirSync(dir);
	const git = homeGit(dir);
	git.run(['init', '--quiet']);
	if (!(await new RemoteHome(dir, target, knownHostsPath(homes.shared)).fetch())) throw new KalfaError('the remote has no Shared home any more; try again');
	const newer = newerAt(git, REMOTE_REF);
	if (newer) throw new KalfaError(newer);
	const faults = faultsIn(git, REMOTE_REF, changesBetween(git, undefined, REMOTE_REF));
	if (faults.length) throw new KalfaError(`the Shared home on the remote has files that cannot be read; put them right on the machine that has it: ${faultLines(faults)}`);
	git.run(['reset', '--quiet', '--hard', REMOTE_REF]);
	return dir;
}

/** Puts the home that came from the remote in place, with the settings in one step; the home of this machine stays the Local one, whole. */
export function takeHome(env: NodeJS.ProcessEnv, homes: TwoHomes, dir: string, target: SyncTarget): { aside?: string } {
	return withHomesLock(homes, () => {
		const aside = setAside(homes);
		renameSync(dir, homes.shared);
		connect(env, homes.list, target);
		return { aside };
	});
}

/** Writes the sync list, the remote and its key into the machine settings and turns the Module on. */
export function connect(env: NodeJS.ProcessEnv, list: readonly string[], { remote, key }: SyncTarget): void {
	const { modules, 'sync-list': known } = loadSettings(env);
	editSettings(env, (settings) => {
		if (!known) settings.set('sync-list', [...list]);
		settings.setIn(['settings', SYNC_MODULE], settings.createNode({ remote: remote.url, ...(key && { key }) }));
		if (modules.includes(SYNC_MODULE)) return;
		if (settings.has('modules')) settings.addIn(['modules'], SYNC_MODULE);
		else settings.set('modules', [SYNC_MODULE]);
	});
}

/** Whether the Shared home of this machine and the remote's have a beginning in common; asked before one that has a list of its own is connected. */
export async function belongsTo(homes: TwoHomes, target: SyncTarget): Promise<boolean> {
	const git = homeGit(homes.shared);
	await new RemoteHome(homes.shared, target, knownHostsPath(homes.shared)).fetch();
	if (git.ok(['merge-base', 'HEAD', REMOTE_REF])) return true;
	git.run(['update-ref', '-d', REMOTE_REF]);
	return false;
}

/** The projects on the list whose memory is in the Local home of a machine that took the remote's: each is one for `kalfa sync add`. */
export const leftInLocal = listedIn;
