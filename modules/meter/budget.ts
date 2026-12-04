// The context sizes and the pause the meter acts on, shared with the usage
// report that measures against them. A fresh session starts at about 65k
// tokens, and the cost of every request keeps rising with the context
// (measured 2026-10-04). The meter tells the agent the size and never asks
// the Operator to compact (Operator, 2026-12-04); Auto mode resets at logical
// points; it never hands off.

/** The default compact point: the meter first tells the agent the size and to keep the Task Record current. */
export const COMPACT_AT = 150_000;
/** From the compact point plus this, the meter tells the agent again, and again every REPEAT_EVERY tokens. */
export const COMPACT_NOW_AFTER = 50_000;
export const REPEAT_EVERY = 50_000;
/** Below this, writing the whole context again costs less than a guard is worth; the shim leaves Node asleep. */
export const GUARD_FROM = 100_000;
/**
 * Auto mode: from this context a logical point (a Section close with --switch
 * or --go-on, a Task close, `kalfa meter reset`) resets the session. A Reset
 * writes a fresh start of about 57k tokens, so below this it saves almost
 * nothing. A first value, tuned from resets.jsonl.
 */
export const RESET_FROM = 100_000;
/** Auto mode: from this context, and again every LARGE_EVERY, the agent gets a note; nothing resets. A first value. */
export const LARGE_AT = 300_000;
export const LARGE_EVERY = 100_000;
/** The one-hour prompt-cache lifetime of a main session on a subscription. */
export const IDLE_MS = 60 * 60 * 1000;
/** The context a fresh session starts with (system prompt, tools, memory), measured 2026-10-04. */
export const BASELINE = 65_000;
