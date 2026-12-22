// The kind of a piece of work, which says what form its design has before the
// build. A Note and a Task have one only where somebody said it.
import { z } from 'zod';

export const WORK_KINDS = ['small', 'screen', 'structure', 'direction', 'research'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

export const workKind = z.enum(WORK_KINDS);
