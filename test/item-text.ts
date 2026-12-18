// An item of a list as a short text, for a test of what it says and not of how it stands in columns.
import type { Item } from '../src/cli/output.ts';

export const itemText = ({ state, id, facts = [], text, more = [] }: Item): string => [[state, id, ...facts.filter(Boolean), text].filter(Boolean).join(' | '), ...more.map((pair) => `  ${pair.join(' | ')}`)].join('\n');
