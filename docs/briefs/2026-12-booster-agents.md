# Brief to booster: Agents in the session host

From kalfa, branch `docs/agents` (ADR 0005 and Plan part 4; the merge commit
follows). For the booster agent; the Operator hands it over. This is the last
brief carried by hand if ADR 0005 works.

## What

kalfa introduces Agents (ADR 0005, `docs/adr/0005-agents.md` in kalfa): an
Agent has a Store repository, the repositories it owns and its sessions. The
first three are Infra (Store cloud-infra), Kalfa (Store kalfa) and Work (its own
Store; every app repository). kalfa keeps the Agent registry and the request
threads; booster is the session host they run in. booster's part:

1. **An Agent and a role on a session.** `booster new` takes the Agent's name
   and a role (`main` or `worker`) and starts the session with them in its
   environment (`KALFA_AGENT`, and the role in a second variable); `list -json`
   shows both. The existing `agent` field is the agent program's session id, so
   the Agent's name needs another field name.
2. **Main sessions that stay live.** One main session per Agent, started in its
   Store: booster resumes it when the core starts (as it resumes Claude
   sessions today) and starts it again when it exits. The list of Agents comes
   from `kalfa agent list --json` (kalfa Plan part 1).
3. **Delivery.** kalfa nudges a session by `booster prompt <id>`, finds an
   Agent's main session through `list -json`, and starts one through
   `booster new` when none lives. The prompt must reach an idle session as its
   next turn, and wait until a busy one is idle (`booster wait` exists).
   booster runs `kalfa request nudge` when it refreshes its view, which sends
   again the nudges that were not taken.
4. **The view.** Each Agent with its sessions (main first), its open request
   threads (`kalfa request list --json`) with their status, and a mark when one
   of its sessions waits for the Operator (a permission prompt, or a turn that
   ended with a question to the Operator).

## Why

The Operator carries briefs between projects by hand today, as the alarmi-mk
database brief to cloud-infra on 2026-12-09. ADR 0005 replaces that with
request threads between Agents that start work at once, and gives each Agent an
always-live main session that receives them. booster hosts the sessions, so it
is the place that keeps them live, delivers the nudges and shows the Agents.

## Order

Items 1 and 3 first: kalfa's request threads (Plan part 2) need them for the
nudge. Item 2 needs `kalfa agent list --json`; item 4 needs
`kalfa request list --json`. The JSON contracts follow kalfa's rule for its
JSON output: one document on one line with a schema number.
