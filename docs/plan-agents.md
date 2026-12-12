---
title: "Agents: a store, owned repositories and sessions; request threads between Agents"
description: "ADR 0005 in steps: an Agent registry and the context of a session, request threads with nudges through the session host, main and worker sessions, Agents in booster, the Work Agent's store, and one live request from the Work Agent to the Infra Agent with no brief pasted by hand."
type: plan
status: done
topics: [agents, tooling]
---

ADR 0005 replaces the brief that the Operator carries from one project's
session to another with Agents that own repositories and answer each other's
requests. The Plan builds it in kalfa first (who owns what, what a session
loads, the request threads), then the main and worker sessions on top, while
booster, which the Kalfa Agent also owns, learns Agents beside them. The Work Agent's store comes last among
the parts, because its value is the practices moved into it, and those need
the context loading of part 1.

**Done when:** a Work session in alarmi-mk sends a request to the Infra Agent
with no text pasted by the Operator; the Infra main session takes it at once,
asks one question back and gets the answer through the same thread, does the
work (or waits for the Operator's yes where its rules ask for one) and answers
with a commit or the live object; the Work session checks that proof and marks
the thread done; booster shows both Agents, their sessions and the thread all
along.

The amendments of 2026-12-12 to ADR 0005 are built in a Plan of their own,
[An Agent per repository](plan-agent-per-repository.md).

## 1. The registry and the context of a session

**Done when:** the registry in the Memory home holds Infra, Kalfa and Work;
`kalfa agent list [--json]` shows them; `kalfa doctor` reports a repository of
booster's Project list with no owner or with two; a session in an owned
repository loads the Personal layer, its store's layer and the repository's
layer, and a session in the store loads that layer once; `kalfa build` writes
the Agent's Rule pack into each owned repository; the Cleanup and
`kalfa memory add` take the Agent's layer as a target; local checks pass.

- [x] The registry file and its schema: each Agent's name, store key, owned repository keys and live systems; `kalfa agent list [--json]` (JSON contract, schema 1).
- [x] The owner check in `kalfa doctor`, against `booster project list -json` when booster is installed.
- [x] The Agent of a session: the owner of the repository it runs in, else the name its session host passes (`KALFA_AGENT`); `sessionLayers` puts the store's layer between the Personal layer and the repository's.
- [x] The Agent's Rule pack: `kalfa rule add --layer agent` writes to the store's pack, and `kalfa build` writes it into each owned repository beside the repository's own pack.
- [x] `--layer agent` for `kalfa memory add` and in the Cleanup's steps: a finding that holds for all of the Agent's repositories goes there.
- [x] The session start names the Agent and the session's role (main or worker) in one line.

## 2. Request threads

**Done when:** `kalfa request` keeps threads in the Memory home through the
states open, taken, question, answered, done and dropped; each write nudges the
other side through the session host (the asking session, else its Agent's
main session, which is started when none lives); a thread not taken is nudged
again and listed at the receiving Agent's session start; the fourth hop waits
for the Operator; the tests cover the states and the nudges with a fake host,
and one nudge reaches an idle main session in a scratch repository; local
checks pass.

- [x] The thread file: id, asking Agent and session, receiving Agent, status, hops, creation time, and the messages in order with author and time.
- [x] `kalfa request new --to <agent>`, `take`, `ask`, `answer`, `reply`, `done`, `drop`, `list [--json]` and `show [--json] <id>`; message text on stdin.
- [x] The nudge: an Agent host beside the meter's per-session driver (src/core/agent-host.ts, booster only) finds an Agent's main session, starts it with the nudge as its first prompt, and types a prompt into a session; without a host the thread waits for the receiving Agent's next session start.
- [x] `kalfa request nudge` sends again the nudges of threads not taken for five minutes; booster runs it when it refreshes its view (part 4).
- [x] The hop count and the wait for the Operator at the fourth hop: a hop is a request in a chain (ADR 0005, amended); `kalfa request release` is the Operator's.
- [x] The skill text: a request's first message holds what a brief held (what, why, which commit); an answer names its proof; the asker checks it before `done`.

## 3. Main and worker sessions

**Done when:** in scratch repositories with a test registry, a main session
gets a request as a prompt, answers a small one itself, and gives a larger one
as a Task to a worker session it starts in an owned repository; the worker's
Task close nudges the main session, which answers the thread.

- [x] The main session's skill: take the thread, answer what it can, or start a worker with a Task; report each step in the thread (`kalfa request note`); a main session's start names the way.
- [x] `kalfa request worker <id> --repo <key> --branch <name> "<goal>" --done-when "<finish line>"` (a request verb, since a worker serves a taken thread): starts a worker session through the host in its own worktree, with its Task started and linked to the thread.
- [x] A worker's Task close notes the Task's result in the thread and nudges the session that took it (its Agent's main session); the Task Record names its thread.

## 4. Agents in booster

**Done when:** booster starts a session with an Agent's name and role, keeps
each Agent's main session live (started in the store, resumed when the core
starts, started again when it exits), lists the name and role in
`list -json`, starts a session for an Agent from its command line, delivers a
prompt to an idle session as its next turn and to a busy one once it is idle,
and shows each Agent with its sessions, its open threads and a mark when it
waits for the Operator; booster's tests pass, and it is merged and installed.

- [x] An Agent and a role on a session: `booster new` takes both and starts the session with them in its environment (`KALFA_AGENT`, and `KALFA_AGENT_ROLE` as `main` or `worker`; kalfa reads both since part 1); `list -json` shows them as `kalfaAgent` and `kalfaRole`, since `agent` already holds the agent program's session id; `-prompt` gives the first prompt. Needed first, by part 2's nudge.
- [x] Delivery: `booster prompt` reaches an idle session as its next turn and waits for a busy one (`booster wait` exists); kalfa finds an Agent's main session through `list -json` and starts one through `booster new`. The core keeps a queue per session and types a waiting prompt once the agent is idle and quiet, one per turn, so a nudge never lands inside a turn or answers a question; `-now` types at once (booster PR #32).
- [x] Main sessions that stay live: one per Agent from `kalfa agent list --json`, started in its store, resumed when the core starts, started again when it exits. booster's keeper (PR #33) runs in the core of the main instance (`-main-sessions` turns it on in another); a main session the Operator closes stays closed until the next core start or a new request.
- [x] The view: each Agent with its sessions (main first), its open threads from `kalfa request list --json` with their status, a mark when a session waits for the Operator; it runs `kalfa request nudge` when it refreshes. An Agents band on booster's Board (PR #34): a head per Agent with its sessions as marks, then each live thread once with its route, status and whose move it is; the nudge runs with each read in the core that keeps the main sessions. A question to the Operator is marked only when the agent asks through its program's question (booster's waiting state) or a thread waits for the release, never by a guess at a turn's last text.

## 5. The Work Agent's store

**Done when:** the Work store repository exists, is in booster's Project list
and in the registry, holds the Work Agent's instruction file and Rule pack, and
the practices that hold for every app have moved into its layer from the
Personal layer and the app layers; a session in alarmi-mk loads them.

- [x] The Operator's yes, with the repository's name and visibility; create it and add it to booster. The store repository is private (the Operator chose public, then private); in booster's Project list and in the registry as the Work store.
- [x] Gather the app practices: Personal records and rules that hold only for apps, and the decisions in alarmi-mk's, doma's and the other apps' layers that hold for every app; supersede each into the store's layer. A supersede stays in one layer, so a move is a new record in the store's layer with a new id and the old one closed with a pointer: the app-stack lessons from the Personal layer (Atlas, goose and jet, the font of Macedonian pages) and the layer of the design system's repository (its themes, React front ends, nginx, Astro). The Personal layer keeps the lessons of the machine, the phone and the languages every Agent uses. alarmi-mk's choices became every-app practices only by the Operator's answer: a Go back end with the front end chosen per app, database first with goose and jet for Go and PostgreSQL, ADRs and Plans in `docs/`, pinned versions, pages checked at 1280 and 390 px, and pult's work-on-without-asking rule for every app. They are the store's Rule pack and its Root Hub.
- [x] The instruction file: what the Work Agent is for, the stack and the conventions it keeps alike. `AGENTS.md` in the store (work-agent PR #1): the apps with their stacks, the practices, what other Agents own and the main session; a session in an app repository loads the layer and the Rule pack, not this file. A fresh clone of alarmi.mk got the Work layer's Root Hub and the four rules in its session report.

## 6. The rule and the live proof

**Done when:** the Plan's Done when line holds.

- [x] The Personal rule work-goes-to-its-owner-project becomes the Agent rule (an Agent changes only what it owns; a change elsewhere or a decision that needs another Agent's context is a request); the map of projects points to the registry for ownership. The Personal rule agent-changes-only-what-it-owns replaces it; the map of projects, the Personal Root Hub and the ecosystem decision name the registry (`kalfa agent list`) as the source of ownership and no longer list owners.
- [x] The three main sessions live in booster. booster's keeper started them in the main instance on 2026-12-11, each in its store: infra and kalfa when the core started, work at its next five-minute read of the registry once the Work store was added. A main session with no turn yet has no transcript to resume, so a core restart starts it new.
- [x] One live request from a Work session in alarmi-mk to the Infra Agent, as the Done when line says. On 2026-12-11 a Work session sent the shop's media brief as a request from a one-line prompt, and a second request followed from the first answer. The Infra main session took each within seconds, waited for the Operator's yes and for the Operator's work in the provider's dashboard, and answered with a runbook commit in the infrastructure repository and the live objects; the Work session checked each proof itself and marked both threads done, and booster's Board showed both Agents, their main sessions and the second thread, up to one refresh behind kalfa. One point was not met live: the question back through the thread. Every question was the Operator's to decide (a cost, a backup design, a staging bucket), so the Infra session asked the Operator in its own tab and sent no `ask`; the proof of `ask` and `reply` waits for the first real request that needs it, as an open record.
