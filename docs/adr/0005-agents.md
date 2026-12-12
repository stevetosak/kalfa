---
status: accepted
date: 2026-12-10
---

# Agents: one per repository, with its sessions; request threads between Agents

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

The work is organised as Agents instead: each one owns a repository and the
context to work in it, and work that belongs to another Agent goes to it as a
request it answers by itself.

**An Agent has one repository, the live systems it owns and its sessions.** The
repository is its store: it holds the Agent's context, which is its instruction
file, its Rule pack, its Plans and ADRs, and the Project layer of its key in the
Memory home, and it is where the Agent works, in the main checkout and in
worktrees. The live systems it owns (the cluster, DNS, Secrets, mail) count the
same way. Each repository in booster's Project list has an Agent of its own, a
new one from the day it joins the list, and no Agent owns two; a folder outside
the list is free to any Agent. The Infra Agent is cloud-infra with the live
systems above; kalfa, booster, symbiosis and every app, such as alarmi-mk, doma
and pult, are an Agent each.

As first decided there were three Agents. Infra was the same as now. Kalfa owned
kalfa, booster and symbiosis, because the agent tools change together (the Reset
needed a new booster command). Work owned every app, as the one full-stack
developer of all of them, and had a separate store repository for what the apps
share. One Agent per repository was rejected then, because an Agent per app
would learn the Operator's practices once per app. Since 2026-12-12 (amended, the
Operator's choice after the first days of use) every repository has its own, for
three reasons. The name of an Agent then says what the work is about, which a
name over several repositories does not. The request threads already carry work
between Agents, so two repositories need no common owner to change together.
And a main session loads only the layer of the folder it runs in, so the Work
main session planned an app without that app's records, Plans and Tasks, and the
Kalfa one planned booster without booster's. The reason against it is met in
another way: the practices that the apps share go to the Personal layer, which
every session loads, a new app's too, so they are still learned once. The Work
Agent and its store end.

This has a price. A change across all apps becomes one request per app, where
one Agent could make them all. A change in kalfa and booster together needs a
request from one to the other. The app practices also reach sessions that work
on no app, so a practice that holds only for some work is written as a rule for
matching files or as a skill, which load only there (ADR 0003).

Agents as roles with no ownership were rejected because an Agent could then
change any repository without its owner's context, and a request between Agents
would have no reason.

**The registry is one private file.** It names each Agent, its repository by
project key and its live systems, and it lives in the Memory home, not in a
repository, since every project repository is public. kalfa reports a repository
in the Project list with no owner or with two.

**A session loads the Personal layer and the layer of its Agent's repository.**
The session's Agent is the owner of the repository it runs in, or the Agent its
session host names for a session in a free folder, which then loads the layer of
that Agent's repository. No new kind of layer is needed, because the
repository's Project layer is the Agent's layer. While an Agent owned several
repositories, its store's layer loaded in each of them between the two, and
`kalfa build` wrote the Agent's Rule pack into each beside the repository's own;
with one repository per Agent (since 2026-12-12) the two are the same. In the
Cleanup a finding about one repository goes to that repository's layer, and one
that holds for several, such as a practice of every app, to the Personal layer.

**An Agent's main session is the Operator's way in, and only that.** It starts in
the Agent's repository. The Operator plans and talks there and watches the other
sessions (Agent-first, since 2026-12-12), so it is always free for them: it does
no implementation, also not a small one, and every repository change goes to a
worker session. It keeps what needs no worker: questions, lookups, decisions,
design talk, the text of a plan while it is discussed, memory and rules, the
upkeep of Tasks and requests, and the read-only check of a worker's proof.
Separate pieces start as separate workers that run side by side, and the main
session ends its turn after the start instead of waiting for them. At first it
still did a change of a few steps itself, and while it worked on an
implementation the Operator could not start a new task in it. A small change
costs a worktree and a new session more than before; what it buys is a session
that answers at once.

No other session types into the main session (amended 2026-12-12, the Operator's
choice). Until then a worker's result was typed into it as a prompt, which
started a turn the Operator had not asked for and took the session from them
while it ran. What the work reports now waits, and reaches the main session as
background with the Operator's next prompt: a worker's result, the end of an
orchestrator's work, and the outcome of a request that the main session sent
itself, whose questions and answers go to a request session of the asking side.
The price is that the main session learns of a result only when the Operator
writes there. Auto mode still resets the main session, since that is the
session's own upkeep.

A session with no role that the Operator opened in an Agent's repository works
the same way, since the Operator talks to it too. Both do so only in a session
of the host that starts workers and with the requests Module on
(`src/core/delegation.ts`): elsewhere `kalfa worker` cannot run, so the session
start says nothing of workers and the session does the work itself. After a Reset
such a session goes on by giving the work its Next names to a worker, while a
worker goes on with its own Task. The rule is text at the session start and in
the worker skill; no guard refuses an edit.

**Only the main sessions of the repositories in use are always live** (amended
2026-12-12, the Operator's choice). The session host (booster) resumes those when
it starts and starts one again when it exits; the others start when the Operator
opens them. As first decided every Agent's main session was always live. A live
session costs about 160 MB of memory (the mean of 15 on 2026-12-10) and saves no
tokens, since an idle session past the prompt cache costs the same on its next
prompt as a resumed one; what it buys is an answer at once and an Agent the
Operator can see. With an Agent per repository that would be about ten sessions,
most of them for repositories where nothing happens. The price is that the first
prompt to a quiet Agent waits for a session start. No request waits for it, since
a request reaches an Agent without a main session through the sessions of its
thread.

**Each request thread has sessions of its own.** As first decided, the main
session also received requests, answered what it could and gave larger work as
kalfa Tasks to worker sessions. In use the Operator works in the main session
too, and booster keeps a nudge until the agent's turn ends, so a request was
taken in the context of unrelated work: on 2026-12-11 the Infra main session took
a hosting request in the context of other work the Operator did there. Since then
(amended 2026-12-11, the Operator's choice) a nudge goes to a live session on the
thread for its side (the asking session, unless the Operator talks to it, or the
session that took it, then the request session kalfa started for that side); when
none lives, kalfa starts a new request session (role `request`) in the Agent's
repository with the nudge as its first prompt and records it in the thread. A
request session works only its side of its thread: as the receiver it takes the
thread, answers what it can and gives larger work to worker sessions; as the
asker it answers a question or checks an answer. It still does a small request
itself, because the Operator does not wait for it. When the thread is done or
dropped, kalfa has booster close its request sessions once their turn has ended
(`booster close -idle`), so a session may end the thread itself; the asking
session goes on. A main session's start lists the Agent's threads for the
Operator's view only. A new session loads only the session start, so a request
costs less than in a main session that has collected unrelated work; an open
thread costs one more live session until it ends. Two request sessions may work
in the main checkout at once; larger work goes to workers in their own worktrees.
The state lives in the request threads and Task Records, so a session resets at
logical points like any session in Auto mode and loses nothing; a request
session's start names the threads it is on.

**A worker session does one Task.** It works in its own worktree next to the
repository, on its Task's branch, so it never changes a checkout that the
Operator or another session works in. For a request thread its Task Record names
the thread, and its close notes the result there for the thread's own session to
check before it answers (added 2026-12-11; the main session until the amendment
of the same day). `kalfa worker` (added 2026-12-12) gives the Operator's own work
to a worker with no thread: until then a worker started only for a thread, so the
main session did the Operator's larger work itself, or the Operator opened a
session in the right repository by hand, which is the question of where to prompt
that the main session was meant to end. The Task Record names the session that
started the worker, and the close reports the result to it. A thread from an
Agent to itself was rejected for this, since a thread carries a request across
owners and has a take, hops and a request session that this work does not need. A
worker whose Done when holds closes its own session once its turn has ended, for
a thread as well: the result is in the Task Record, and finished workers would
fill the Operator's view of the Agent. One whose Done when does not hold, or
whose result could not be reported, stays open. A worker starts no workers.

**Work with several parts gets an orchestrator session** (added 2026-12-12, the
Operator's choice). Such work spans several repositories, or takes several
workers of one repository that depend on each other, so someone has to act on
each result and judge the whole. The main session cannot, since no result is
typed into it, and it would be busy with the work instead of free for the
Operator. It starts the orchestrator with the goal and the finish line and is
free again. The orchestrator starts the workers of its own repository, sends a
request to each other Agent, gets the results and answers as prompts, tests the
whole result against the finish line, reports and closes. What needs the Operator
it asks in its own session, which booster shows as waiting. One worker in one
repository gets none: the main session starts the worker itself, and so it does
for several workers that do not depend on each other. An orchestrator costs one
more live session, and the tokens of one, for as long as the work runs.

**Agents talk through request threads.** A request is a thread in the Memory
home: the asking Agent and session, the receiving Agent, a status (open, taken,
question, answered, done, dropped), a hop count, and the messages in order. The
thread is the record and the delivery only a nudge: kalfa types a short prompt
that names the thread into a session of the receiver through the session host
(its request session since 2026-12-11, first the main session), or starts that
session when none lives. The receiver marks the thread taken, which is the proof
of delivery; a thread not taken is nudged again and shown in booster, and the
session start of the receiving Agent lists its open threads, so a nudge lost
while the host was down loses no request. A question or an answer nudges the
asking session, or, when that one has ended or is one the Operator talks to, a
request session of the asking Agent. As with a background subagent, the asker
does not wait in its turn: the answer arrives as its next prompt. The first
message of a request is what a brief held (what, why, which commit), and the
asker checks the answer as proof (a merged commit, the live object) before it
marks the thread done. With ADR 0004 the threads live in the Shared home and
reach the Operator's other machine. Claude Code's own cross-session messages
(`SendMessage`) were rejected as the mechanism: they exist only in Claude Code,
address sessions rather than Agents and leave no record outside the transcripts;
they may serve later as a faster nudge.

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
write a precise request. A change to another Agent's repository or live systems,
or a decision that needs that Agent's context, goes to that Agent as a request;
a lookup stays local. This replaces the rule work-goes-to-its-owner-project and
its brief carried by the Operator.

## What this changes

The map of projects in the Personal layer stops holding ownership; the registry
does. kalfa's session start and the Cleanup learn the Agent of a session. booster
learns Agents: it keeps the main sessions of the repositories in use live and
starts the others when the Operator opens them, starts the request, worker and
orchestrator sessions, delivers the nudges, closes a session once its turn has
ended, and shows each Agent with its sessions and threads. booster has an Agent
of its own, so a change that needs both kalfa and booster is a request between
the two.

The amendments of 2026-12-12 on the Agent per repository, the main sessions and
the orchestrator are decided and not built yet. Until they are, the registry
holds the first three Agents, booster keeps each one's main session live, and a
worker's result is typed into the session that started it.

## Open points

*The Operator decides these; each answer then moves to its place above, and this
section goes away. The options of each point stand with the cheapest first,
measured by what the code holds on 2026-12-12.*

**Whose session is the orchestrator?** It can belong to the Agent where the work
began: that Agent's repository changes through its workers and every other one
through requests, as for any session of the Agent. It then loads only its own
repository's layer, and knows the others from their answers. Or it belongs to an
Agent of its own with no repository, which is neutral between the parts, but has
no layer to learn in and no repository to start its request sessions in, and
would need a request for every part, also the first one. Recommended: the Agent
where the work began, so that no Agent without a repository is needed.

**What is the orchestrator's record?** The work must survive a restart, so its
goal, its finish line and the list of its parts are written down.

- A Task Record in the orchestrator's repository, with one new field that lists
  its parts: the Tasks of its workers and its request threads, whose state is
  read from them and not copied. The goal, the Done when line, the session that
  started it, the report at the close, the Handoff, the go-on after a Reset and
  the Cleanup exist. A Task belongs to one repository, but so does the Agent, and
  the parts in other repositories are threads. It lives in the checkout's private
  folder, so it stays on one machine.
- A Plan, which has parts with finish lines and needs no new format. It is a
  tracked page, so each change of a part's state is a commit in a repository that
  may be public, and it names no session and reports to none.
- A thread from the Agent to itself. It has the messages and the nudges, but no
  finish line and no parts, both its sides are one Agent, and the requests its
  session makes would start at the second hop. It was rejected for `kalfa worker`
  already, as more than that work needs.
- A new kind of record in the Memory home. It fits exactly, and with ADR 0004 it
  reaches the other machine, but the Handoff, the Reset, the Recap, the Cleanup
  and booster's views would all have to learn it.

Recommended: the Task Record with its parts. Work that is large enough for a Plan
has one as well, named in the Task Record as today.

**Is the orchestrator a new role?** A session with no role can start workers and
send requests today, but it is what the Operator opens to talk: its start says so
and no result is typed into it, while an orchestrator lives on the results it
gets. A request session already does this work for its thread: it starts workers,
sends requests and tests the result before it answers. It is bound to a thread,
though, so for the Operator's own work it needs the thread to itself that the
point above argues against. A new role `orchestrator` is one more value in the
role lists of kalfa and booster, with its own text at the session start and the
close rule of a worker. Recommended: the new role, only for the work the Operator
starts; a request that spans several repositories stays with its request session.

**How do the orchestrator's requests count in the hops?** They can count as they
do today: it works on no taken thread, so each of its requests is the first of a
chain. The hops limit how far a request travels and not how many go out, so a
loop of ever new requests from one orchestrator would not stop by itself. Or the
start of the orchestrator counts as a hop, which stops each chain one Agent
earlier, although the Operator started the work. Or the number of parts gets a
limit past which the next one waits for the Operator, which needs a number that
no use has shown yet. Recommended: as today, with a follow-up to a part sent as a
reply in its thread and not as a new request; a limit on the parts only when a
loop is seen.

**Who checks the proof of a single worker?** With no orchestrator, the main
session can check it as it does today, only later: the result comes with the
Operator's next prompt, and the session answers that prompt first, then checks the
proof with read-only commands and tells the Operator. Until then the result rests
on the worker's own proof and the checks of its pull request. Or kalfa starts a
short session at each close that checks the proof at once, with fresh eyes, for
the price of a session start per Task, also the smallest. Recommended: the main
session, with the next prompt. A worker whose Done when does not hold stays open
in any case.

**How does a result reach an Operator who sends no prompt for hours?** booster's
Activity feed already lists a closed Task, but only for the Agent on the screen.
booster's desktop notice of an ended turn is withdrawn when the session ends, so
the one of a finished worker goes away with it. A notice of the result that stays
until the Operator has seen it, with a mark on the Agent, reaches them at the
machine whatever is on the screen. A message to the phone reaches them away from
it, and needs a sender and a choice of what is worth one. Recommended: the notice
and the mark in booster; the phone later, if the notice proves too little.

**Where is it kept which main sessions stay live?** booster can read it from what
it has: it already saves its live sessions with their Agent and role and resumes
them when it starts, so a main session that the Operator opened stays live until
they close it, and no list is kept. A lost session file or a new machine then
means opening them again. Or booster's settings name the Agents, which is
explicit and one more list to keep. Or the registry marks them, beside the rest
of what is known of an Agent, but the registry says who owns what on every
machine, and the live sessions are a matter of one machine's memory. Recommended:
booster's own session list.

**What are the new Agents called?** The name of the repository's Project in
booster, in lower case, is the one the Operator already sees: `kalfa`, `booster`,
`symbiosis`, `alarmi-mk`, `doma`, `pult` and the others in the same way. `infra`
keeps its name, since threads and records carry it. The last part of the project
key would need no booster, but a key may hold a dot, which an Agent's name
refuses, and it would rename `infra`. A name for the subject of the work, as
`infra` is one, reads well and is one more name to learn per repository.
Recommended: the Project's name.
