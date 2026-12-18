// The last job of the CI, the check `test` that main requires: reads how the job
// "changes" and each test group ended, from NEEDS (the `needs` context of GitHub
// Actions as JSON). It fails unless each group passed or was left out by "changes".
export interface Job {
	result: string;
	outputs?: Record<string, string>;
}

/** The groups that did not pass and may not be missing, each with why. */
export function faults({ changes, ...groups }: Record<string, Job>): string[] {
	if (Object.keys(groups).length === 0) return ['no test group is known'];
	const decided = changes?.result === 'success' ? (changes.outputs ?? {}) : {};
	const leftOut = (group: string) => decided['pages-only'] === 'true' || (group === 'sync' && decided['sync'] === 'false');
	return Object.entries(groups).flatMap(([group, { result }]) => {
		if (result === 'success' || (result === 'skipped' && leftOut(group))) return [];
		return [result === 'skipped' ? `${group}: skipped, and "changes" did not leave it out` : `${group}: ${result}`];
	});
}

if (import.meta.main) {
	const needs = JSON.parse(process.env['NEEDS'] ?? '{}') as Record<string, Job>;
	for (const [job, { result, outputs }] of Object.entries(needs)) console.log(`${job}: ${result} ${JSON.stringify(outputs ?? {})}`);
	const found = faults(needs);
	for (const fault of found) console.log(`::error::${fault}`);
	process.exitCode = found.length > 0 ? 1 : 0;
}
