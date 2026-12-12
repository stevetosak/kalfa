---
status: accepted
date: 2026-12-10
---

# Agents: a store, owned repositories and sessions; request threads between Agents

The Operator's projects form one ecosystem of about ten repositories, and each
project owns its work: cloud-infra owns all infrastructure, kalfa owns the
agent's tooling, and each app owns its code. An agent that met another
project's work wrote a brief for that project's owner and told the Operator,
who copied it into a session of the owner by hand. On 2026-12-09 the alarmi-mk
agent wrote such a brief for a database on the cluster, and the Operator pasted
it into a cloud-infra session. Context is also bound to the folder a session
starts in: kalfa loads the Personal layer and the layer of that repository
only, so the knowledge that keeps the apps alike (the stack, the conventions,
the Operator's preferences) is either repeated in each app or given again at
the start of each one.

The work is organised as Agents instead: each one owns a set of repositories
and the context to work in them, and work that belongs to another Agent goes
to it as a request it answers by itself.

**An Agent has a store, the repositories it owns and its sessions.** The store
is the repository that holds the Agent's context: its instruction file, its
Rule pack, its Plans and ADRs, and the Project layer of its key in the Memory
home. The owned repositories are where it works; the live systems it owns
(the cluster, DNS, Secrets, mail) count the same way. Three Agents start:

| Agent | Store | Owns |
|---|---|---|
| Infra | cloud-infra | cloud-infra and its worktrees; the cluster, DNS, Secrets, mail |
| Kalfa | kalfa | kalfa, booster, symbiosis |
| Work | its own repository | every app repository, existing and new, and pult |

An Agent's main repository is its store; only an Agent without one gets a
separate store. The Work Agent is that case: it is the general full-stack
developer of every app, so its store holds what the apps share, and the
practices the Operator prefers are learned once and kept alike across apps
instead of being given at the start of each. The Kalfa Agent owns the agent
tools: kalfa and booster change together (the Reset needed a new booster
command), so that work stays in one context; pult is app work and goes to the
Work Agent. Each repository in booster's Project list has
exactly one owner; a new repository goes to the Work Agent unless the Operator
names another; a folder outside the list is free to any Agent. One Agent per
repository was rejected because the Work Agent's value is the consistency
across apps, which an Agent per app would learn once per app. Agents as roles
with no ownership were rejected because an Agent could then change any
repository without its owner's context, and a request between Agents would
have no reason.

**The registry is one private file.** It names each Agent, its store, its
repositories by project key and its live systems, and it lives in the Memory
home, not in a repository, since every project repository is public. kalfa
reports a repository in the Project list with no owner or with two.

**A session loads the Personal layer, its Agent's store and the repository it
works in.** The session's Agent is the owner of the repository it runs in, or
the Agent its session host names for a session in a free folder. Only the
current repository's layer loads, never every owned repository: the Work Agent
in alarmi-mk sees the Work store and alarmi-mk, not doma. No new kind of layer
is needed, because the store's Project layer is the Agent's layer. Claude Code
loads instruction files and rules from the folder a session starts in, so
`kalfa build` writes the Agent's Rule pack into each owned repository beside
the repository's own pack, as it writes the layer packs today (not portable:
each Adapter names its own place, as for the layer packs). The Cleanup gets
one more target: a finding that holds for all of an Agent's repositories goes
to the store's layer, one about a single repository to that repository's
layer.

**Each Agent has one main session that is always live.** It starts in the
store, its session host (booster) keeps it running, resumes it when the host
starts and starts it again when it exits. It is the Operator's way in to the
Agent. As first decided, the main session also received requests, answered
what it could and gave larger work as kalfa Tasks to worker sessions it
started in an owned repository. In use the Operator works in the main session
too, and booster keeps a nudge until the agent's turn ends, so a request was
taken in the context of unrelated work: on 2026-12-11 the Infra main session
took a hosting request in the context of other work the Operator did there.
Since then (amended 2026-12-11, the Operator's choice) each
request thread gets sessions of its own. A nudge goes to a live session on the
thread for its side (the asking session or the session that took it, then the
request session kalfa started for that side); when none lives, kalfa starts a
new request session (role `request`) in the Agent's store with the nudge as
its first prompt and records it in the thread. A request session works only
its side of its thread: as the receiver it takes the thread, answers what it
can and gives larger work to worker sessions; as the asker it answers a
question or checks an answer. When the thread is done or dropped, kalfa has
booster close its request sessions once their turn has ended (`booster close
-idle`), so a session may end the thread itself; the asking session and the
main session go on. No nudge goes to a main session, and a main session's
start lists the Agent's threads for the Operator's view only. A new session
loads only the session start, so a request costs less than in a main session
that has collected unrelated work; an open thread costs one more live session
(about 160 MB) until it ends. Two request sessions may work in the store's
checkout at once; larger work goes to workers in their own worktrees. The
state lives in the request threads and Task Records, so a session resets at
logical points like any session in Auto mode and loses nothing; a request
session's start names the threads it is on. A worker works
in its own worktree next to the repository, on its Task's branch, so it never
changes a checkout that the Operator or another session works in; its Task
Record names the thread, and its close notes the result there for the
thread's own session to check before it answers (added 2026-12-11; the main
session until the amendment of the same day).

The Operator works Agent-first since 2026-12-12: they talk to the main session
and watch the others. Until then a worker started only for a request thread, so
the main session did the Operator's larger work itself, or the Operator opened a
session in the right repository by hand, which is the question of where to
prompt that the main session was meant to end. `kalfa worker` (added 2026-12-12)
gives that work to a worker with no thread: the Task Record names the session
that started it, and the close prompts that session with the result, or the
main session when the first has ended. A thread from an Agent to itself was
rejected for this, since a thread carries a request across owners and has a
take, hops and a request session that this work does not need. A worker whose
Done when holds closes its own session once its turn has ended, for a thread as
well: the result is in the Task Record, and finished workers would fill the
Operator's view of the Agent. One whose Done when does not hold, or whose result
reached no session, stays open.

The main session gives all of that work away (amended 2026-12-12, the
Operator's choice). At first it still did a change of a few steps itself, and
while it worked on an implementation the Operator could not start a new task in
it. The main session is therefore for planning and talk and is always free: it
does no implementation, also not a small one, and every repository change goes
to a worker session. Separate pieces start as separate
workers that run side by side, and the main session ends its turn after the
start instead of waiting for them. It keeps what needs no worker: questions,
lookups, decisions, design talk, the text of a plan while it is discussed,
memory and rules, the upkeep of Tasks and requests, and the read-only check of a
worker's proof. A small change costs a worktree and a new session more than
before; what it buys is a session that answers at once. A session with no role
that the Operator opened in an Agent's repository works the same way, since the
Operator talks to it too. Both do so only in a session of the host that starts
workers and with the requests Module on (`src/core/delegation.ts`): elsewhere
`kalfa worker` cannot run, so the session start says nothing of workers and the
session does the work itself. After a Reset such a session goes on by giving the
work its Next names to a worker, while a worker goes on with its own Task. A
request session still answers a small request itself, because the Operator does
not wait for it. The rule is text at the session start and in the worker skill;
no guard refuses an edit.

A live session
costs about 160 MB of memory (the mean of 15 on 2026-12-10) and saves no
tokens, since an idle session past the prompt cache costs the same on its next
prompt as a resumed one; what it buys is an answer at once and an Agent the
Operator can see.

**Agents talk through request threads.** A request is a thread in the Memory
home: the asking Agent and session, the receiving Agent, a status (open,
taken, question, answered, done, dropped), a hop count, and the messages in
order. The thread is the record and the delivery only a nudge: kalfa types a
short prompt that names the thread into a session of the receiver through the
session host (its request session since the amendment above, first the main
session), or starts that session when none lives. The receiver marks the
thread taken, which is the proof of delivery; a thread not taken is nudged
again and shown in booster, and the session start of the receiving Agent lists
its open threads, so a nudge lost while the host was down loses no request. A
question or an answer nudges the asking session, or, when that one has ended,
a request session of the asking Agent (first its main session). As with a
background subagent, the asker does not wait in its turn: the answer arrives
as its next prompt. The first message
of a request is what a brief held (what, why, which commit), and the asker
checks the answer as proof (a merged commit, the live object) before it marks
the thread done. With ADR 0004 the threads live in the Shared home and reach
the Operator's other machine. Claude Code's own cross-session messages
(`SendMessage`) were rejected as the mechanism: they exist only in Claude Code,
address sessions rather than Agents and leave no record outside the
transcripts; they may serve later as a faster nudge.

**A request starts at once.** The receiving Agent's session takes it on without
the Operator, as autonomous as the work allows. The receiving Agent's own
rules still hold: a step that needs the Operator's yes (infrastructure,
payments, secrets) waits for it, and booster shows the Agent as waiting. A
chain of requests goes on by itself for three hops before it waits for the
Operator, which stops two Agents from handing work back and forth. A hop is
one request: a request that a session makes while it works on a taken thread
is one hop further than that thread, so the fourth request of a chain waits
until the Operator releases or drops it. Questions and answers inside one
thread are no hops, since they are how a receiver gets the context it needs
(amended 2026-12-10 at the Operator's choice, for now: counting each message
that crosses would have stopped a request with one question at its answer).
An Agent never asks another to do what its own session may not.

**An Agent changes only what it owns.** It reads any repository, so that it can
write a precise request. A change to another Agent's repositories or live
systems, or a decision that needs that Agent's context, goes to that Agent as
a request; a lookup stays local. This replaces the rule
work-goes-to-its-owner-project and its brief carried by the Operator.

## What this changes

The map of projects in the Personal layer stops holding ownership; the
registry does. kalfa's session start, `kalfa build` and the Cleanup learn the
Agent of a session. booster learns Agents: it keeps their main sessions live,
starts their request and worker sessions, delivers the nudges, closes a
session once its turn has ended, and shows each Agent with its sessions and
threads. The Kalfa Agent owns booster, so these are steps of
the same Plan rather than a brief.
