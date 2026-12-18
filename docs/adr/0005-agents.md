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

An Agent has the name of its repository's Project in booster, in lower case,
since that is the name the Operator already sees. Infra keeps its name, which
the threads and the records carry. The last part of the project key would need
no booster, but it was rejected because a key may hold a dot, which an Agent's
name refuses, and because it would rename Infra. A name for the subject of the
work, as Infra is one, was rejected as one more name to learn per repository.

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
repository, since every project repository is public. A machine with a sync list
has one in each of its two homes (ADR 0004). kalfa reports a repository
in the Project list with no owner or with two. The registry gives an Agent one
repository key, its store. Until 2026-12-13 it could list further ones; one that
still does is refused, and the message says what to do.

**A session loads the Personal layer and the layer of its Agent's repository.**
The session's Agent is the owner of the repository it runs in, or the Agent its
session host names for a session in a free folder, which then loads the layer of
that Agent's repository beside the folder's own, if that is a repository too. No
new kind of layer is needed, because the repository's Project layer is the
Agent's layer. While an Agent owned several repositories, its store's layer
loaded in each of them between the two, and `kalfa build` wrote the Agent's Rule
pack into each beside the repository's own. With one repository per Agent the two
are the same, so a build writes one Rule pack and removes what an earlier one
left of the other (built 2026-12-13). Only a session in a free folder still has a
layer from elsewhere: the rules of its Agent load there from the session report,
since no build writes them into a folder the Agent does not own, and `--layer
agent` is how it writes to that layer. In the Cleanup a finding about one
repository goes to that repository's layer, and one that holds for several, such
as a practice of every app, to the Personal layer.

**An Agent's main session is the Operator's first interface.** It starts in the
Agent's repository. The Operator talks to it first: there they get a general
report on the work that goes on and talk about what comes next, and from there
workers start. So it stays free for them and does little work itself: it answers
what it knows, researches a little on the matter at hand, writes memory and
rules and keeps the Tasks and the requests. Everything else goes to a worker
session, whatever its kind: code, research, a diagnosis, a plan, a design, an
install. It passes on the Operator's words and decisions and does not read the
code first to write a better goal, since the worker reads it anyway. Separate
pieces start as separate workers that run side by side, and the main session
ends its turn after the start instead of waiting for them.

The line moved twice. At first the main session still did a change of a few
steps itself, and the Operator could not start a new task while it did. Since
2026-12-12 every change of a repository went to a worker, also a small one,
which costs a worktree and a new session and buys one that answers at once. But
the main session kept lookups, decisions, plans and design talk, with nothing
that said how large one may get, so it still did whole investigations in its own
turn while the Operator waited. Since 2026-12-14 (amended, the Operator's choice)
the kind of work no longer decides, and neither does a number. A limit in time
or in commands, or a reminder in a turn that runs long, was rejected: the session
would count instead of judge, and a little research on the matter at hand is part
of the talk. A background subagent of the main session would also leave it free,
but it was rejected because the Operator can neither see it nor talk to it, and
it leaves no Task Record.

The talk on a design or a plan is in the worker's own session. The worker reads
first, then asks with the background, the options and a recommendation, for as
many rounds as it takes; its Done when names the Operator's yes, and the decision
ends in its Task Record and its page. To keep that talk in the main session was
rejected: the reading behind each answer would take the session from the
Operator again, and two designs could not go on side by side. The price is that
the Operator changes sessions, so the main session says in which one the talk
is. A worker asks with the harness's question tool where there is one, since the
session host can mark a session that waits on it: today that is Claude Code's
tool and booster. Elsewhere the question is the last text of the turn. An answer
that comes after hours passes the idle guard, which otherwise stops the first
request of a large session past the prompt cache: in every session that waits
for the Operator's words their prompt and their answer pass, and in a request
session they do not.

The result of work that the main session started reaches it as a prompt of its
own: a worker's, an orchestrator's, and the end of a request it sent, done or
dropped. The session host types that prompt once the session is free: its agent
is idle, its input is empty and nobody has typed for a moment, so the prompt
never joins or sends a text the Operator is writing. Nothing else is typed into
the main session. The questions and answers of its request go to a request
session of the asking side. Auto mode still resets it, since that is the
session's own upkeep.

This was decided three times, each time by the Operator. At first a worker's
result was typed, which started a turn they had not asked for and took the
session from them while it ran. Since 2026-12-12 nothing was typed, and every
result waited for their next prompt. On the next day a worker was done for a
while before the Operator came back and asked whether it had finished, and they
wanted the session to go on by itself instead of waiting to be asked. So results
are typed again (amended 2026-12-13), a worker's first and the other two a few
hours later, since the reason is the same for all three. Now they come only into
a free session, and the turn is kept short: the session tells the Operator in a
few lines and starts the next step only where they approved it already;
otherwise it asks. Before that it reads the record of a closed Task and checks
its proof once at most: that a change is merged, or that research or a design
answers the question, with no repeat of the work. A done request was checked by
the asking side already, and a dropped one gives its reason. The price is a turn
that starts without the Operator. A message they send during it waits until it
ends, and a main session past the prompt cache reads its whole context again for
it. A session that ends the work itself gets no prompt for it, since it knows
the result.

Each result is a file of its own in the machine's cache, named by the Agent and
by the session host's id of the session that started the work (built
2026-12-13). That id outlives a `/clear` and a restart of booster's core, and a
closing worker knows no other; a wake marker, which makes the prompt hook run
once, was rejected as the place because its name holds the harness's id. A
result goes to the session it names, or to the Agent's main session when that
one no longer lives. For one that waits this is decided when a prompt comes and
not when the work ends, so a session that ends in between loses nothing. Only a
prompt brings a result. What a session start gives is gone when the session is
cleared before its first turn, and the session report already takes most of what
Claude Code reads of one hook, so the start only tells the Operator that results
wait. A result is removed once the harness has the hook's output: a prompt that
the idle guard holds does not use it up, and what finds no room comes with the
prompt after. A harness without a hook for prompts brings none that waits, and
the Task Record or the thread still holds the work.

The file is also what makes a typed result come once. It is left before the
prompt is sent, and the prompt names it. When the Operator writes first, their
prompt brings the result as background and the file goes; the prompt that was
still in booster's queue then finds no file, and the hook ends it before a turn
starts. The hook stops that prompt and does not block it. Claude Code puts the
text of a blocked prompt back into its input, where it is unsent text to
booster, and every further prompt in the queue waited until someone cleared it
(seen with both programs on 2026-12-13). A stopped prompt stays in the
conversation with the reason, and the next one follows. To leave the result out
of the Operator's prompt and let only its own prompt bring it would need no such
step, but it was rejected because it costs a second turn for what the first one
can say. When no session lives to take the prompt, or booster refuses it, the
result waits and comes as background with the next prompt.

The main session also checks the proof of a single worker, in the turn its
result starts. A short session that kalfa starts at each close would check with
fresh eyes, but it was rejected because it costs a session start per Task, also
for the smallest.

An Operator who sends no prompt for hours learns of a result that waits from
booster: a desktop notice that stays until they have seen it, and a mark on the
Agent. Nothing booster had before reached them: its Activity feed lists a closed
Task only for the Agent on the screen, and its notice of an ended turn is
withdrawn when the session ends, so the one of a finished worker goes away with
it. So kalfa tells booster of each result that waits once it has left it (built
2026-12-13), with the Agent and the session it is kept under and one line that
says what ended and whether its Done when holds; booster finds the receiver from
the two by the same rule as kalfa. A result that booster took as a prompt gets
no such notice: the bar over the session says that a prompt waits, and the end
of its turn makes booster's own notice. The result never depends on the notice:
when booster does not run or does not know the command, the close says that no
notice came. A message to the phone would also reach an Operator away from the
machine, but it needs a sender and a choice of what is worth one, so it comes
only if the notice proves too little.

A session with no role that the Operator opened in an Agent's repository works
the same way, since the Operator talks to it too. Both do so only in a session
of the host that starts workers and with the requests Module on
(`src/core/delegation.ts`): elsewhere `kalfa worker` cannot run, so the session
start says nothing of workers and the session does the work itself. After a Reset
such a session goes on by giving the work its Next names to a worker, while a
worker goes on with its own Task. The rule is text at the session start and in
the worker skill; no guard refuses an edit.

**Only the main sessions of the repositories in use are always live** (amended
2026-12-12, the Operator's choice). A repository is in use from the time the
Operator opens its Agent's main session until they close it. The session host
(booster) resumes such a session when it starts and starts it again when it
exits; the others start when the Operator opens them. As first decided every
Agent's main session was always live. A live session costs about 160 MB of
memory (the mean of 15 on 2026-12-10) and saves no tokens, since an idle session
past the prompt cache costs the same on its next prompt as a resumed one; what
it buys is an answer at once and an Agent the Operator can see. With an Agent
per repository that would be about ten sessions, most of them for repositories
where nothing happens. The price is that the first prompt to a quiet Agent waits
for a session start. No request waits for it, since a request reaches an Agent
without a main session through the sessions of its thread.

Which main sessions stay live is kept in no list of its own: booster already
saves its live sessions with their Agent and role and resumes them when it
starts. After a lost session file, or on a new machine, the Operator opens them
again. Names in booster's settings were rejected as one more list to keep, and a
mark in the registry because the registry says who owns what on every machine,
while the live sessions are a matter of one machine's memory.

**Each request thread has sessions of its own.** As first decided, the main
session also received requests, answered what it could and gave larger work as
kalfa Tasks to worker sessions. In use the Operator works in the main session
too, and booster keeps a nudge until the agent's turn ends, so a request was
taken in the context of unrelated work: on 2026-12-11 the Infra main session took
a hosting request in the context of other work the Operator did there. Since then
(amended 2026-12-11, the Operator's choice) a nudge goes to a live session on the
thread for its side (the asking session or the one that took it, unless the
Operator talks to it, then the request session kalfa started for that side); when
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

**A worker session does one Task.** Where the result is a file of the
repository, it works in its own worktree next to the repository, on its Task's
branch, so it never changes a checkout that the Operator or another session
works in. Work with no such file (research, a diagnosis, a measurement, a live
step) gives its worker a name instead (`--name`, added 2026-12-14): no branch,
no worktree and no build. That worker runs in the main checkout, where it
changes no file, and its result is the answer in its Task Record. A branch for
each worker would have kept one form, but it was rejected: nothing would be
committed there, and each one would leave a branch and a worktree to clean up
that look like work to merge. That the worker changes nothing in the checkout is
text and no guard, as for an orchestrator. For a request thread its Task Record
names the thread, and its close notes the result there for the thread's own
session to check before it answers (added 2026-12-11; the main session until the
amendment of the same day). `kalfa worker` (added 2026-12-12) gives the
Operator's own work to a worker with no thread: until then a worker started only
for a thread, so the main session did the Operator's larger work itself, or the
Operator opened a session in the right repository by hand, which is the question
of where to prompt that the main session was meant to end. Neither command takes
a repository, since it is always the one of the session's Agent. The Task Record
names the session that started the worker, and the close reports the result to
it. A thread from an Agent to itself was rejected for this, since a thread
carries a request across owners and has a take, hops and a request session that
this work does not need. A worker whose Done when holds closes its own session
once its turn has ended, for a thread as well: the result is in the Task Record,
and the live sessions of finished workers would fill the Operator's view of the
Agent. With the session its row went too, so the Operator did not see that a
worker had finished. Since 2026-12-14 the close names the Task and gives its
proof in one line (`booster close -idle -finished`), and booster keeps the row,
with a check, until the Operator has seen the result; an orchestrator's close
does the same, a request session's does not. A worker whose Done when does not
hold, or whose result could not be reported, stays open. A worker starts no
workers.

The worktree is built before the session starts (added 2026-12-13;
`src/cli/task-worktree.ts`, also for `kalfa space open --task`), since the
harness reads rule files and skills only at its start. Until then the rules of
the repository came in the session start text, and where the Rule pack is large
the open Plans and the Root Hubs gave way to it under the harness's cap. A
worktree that exists is built again, so its rules are the current ones. The
build writes only what git ignores there, so the worker finds no change it did
not make. Where git does not ignore the files or the branch tracks one, and after
any other fault, the worker starts with the rules in its text as before, and the
command says why. Claude Code reads the skills of the main checkout in a worktree
that has none, and only the worktree's own in one that has some: a skill put into
the main checkout by hand does not reach a worker there.

**Work with several parts gets an orchestrator session** (added 2026-12-12, the
Operator's choice). Such work spans several repositories, or takes several
workers of one repository that depend on each other, so someone has to act on
each result and judge the whole. The main session does not, since it would be
busy with the work instead of free for the Operator: the turn of a result there
is a short check and no more. It starts the orchestrator with the goal and the
finish line and is free again. The orchestrator starts the workers of its own
repository, sends a request to each other Agent, gets the results and answers as
prompts, tests the whole result against the finish line, reports and closes.
What needs the Operator it asks in its own session, which booster shows as
waiting. One worker in one repository gets none: the main session starts the
worker itself, and so it does for several workers that do not depend on each
other. An orchestrator costs one more live session, and the tokens of one, for
as long as the work runs.

It belongs to the Agent where the work began, and it changes that Agent's
repository through workers and every other one through requests, as any session
of the Agent does. It loads only its own repository's layer and knows the others
from their answers. An Agent of its own for this work, with no repository, would
be neutral between the parts, but it was rejected: it has no layer to learn in
and no repository to start its request sessions in, and it would need a request
for every part, also the first one.

Its record is a Task Record in that repository, so the work survives a restart.
One new field lists the parts, which are the Tasks of its workers and its
request threads; their state is read from them and not copied. The rest is what
a Task Record already has: the goal, the Done when line, the session that
started it, the report at the close, the Handoff, the go-on after a Reset and
the Cleanup. A Task belongs to one repository, but so does the Agent, and the
parts in other repositories are threads. The record is in the project's layer of
the Memory home, as every Task Record is since
[ADR 0004](0004-memory-on-more-than-one-machine.md), and a part names its
repository by project key, so both can be read on another machine. A Plan was
rejected as the record
because it is a tracked page: each change of a part's state would be a commit in
a repository that may be public, and it names no session and reports to none.
Work large enough for a Plan has one as well, which the Task Record names. A
thread from the Agent to itself was rejected as for `kalfa worker`: it has no
finish line and no parts, both its sides are one Agent, and the requests made
under it would start at the second hop. A new kind of record in the Memory home
would fit and reach the other machine as well, but the Handoff, the
Reset, the Recap, the Cleanup and booster's views would all have to learn it.

A Task is otherwise found by the checked-out branch, and an orchestrator runs in
the main checkout, where the branch is not its own and another orchestrator may
run beside it. So its Task has a name and no branch, and the session finds it by
its line of work, which kalfa keeps by the session host's id of the session and
which outlives a `/clear` (built 2026-12-13; for a worker with a name too since
2026-12-14). The line stays on that Task also when the session writes to another
one, as an orchestrator does to the Task of one of its workers. The Task Record
names that session as well, also after the close, so booster, which looks for a
Task by its branch, can show this one at its session. A worktree and a branch for
each orchestrator were rejected as for a worker with no file as its result.

An orchestrator is a role of its own (`orchestrator`), with its own text at the
session start and the close rule of a worker, and only for work the Operator
starts. A session with no role can start workers and send requests too, but it
is what the Operator opens to talk, so an answer to a request is not typed into
it and a result starts only a short turn, while an orchestrator lives on the
results and answers it gets. A request session does this work for its thread
already, so a request that spans several repositories stays with it; as the
orchestrator of the Operator's own work it was rejected because it would need
the thread to itself.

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
marks the thread done. A thread lies in the home of both its Agents, so kalfa
refuses one between the Agent of a Shared project and that of a Local one, and
those in the Shared home reach the Operator's other machine, where a new request
session starts only while that is the machine in use (ADR 0004). Claude Code's
own cross-session messages (`SendMessage`) were rejected as the mechanism: they
exist only in Claude Code, address sessions rather than Agents and leave no
record outside the transcripts; they may serve later as a faster nudge.

**A request starts at once.** The receiving Agent's session takes it on without
the Operator, as autonomous as the work allows. The receiving Agent's own rules
still hold: a step that needs the Operator's yes (infrastructure, payments,
secrets) waits for it, and booster shows the Agent as waiting. A chain of
requests goes on by itself for three hops before it waits for the Operator,
which stops two Agents from handing work back and forth. A hop is one request: a
request that a session makes while it works on a taken thread is one hop further
than that thread, so the fourth request of a chain waits until the Operator
releases or drops it. Questions and answers inside one thread are no hops, since
they are how a receiver gets the context it needs (amended 2026-12-10 at the
Operator's choice, for now: counting each message that crosses would have
stopped a request with one question at its answer). The requests of an
orchestrator count the same way: it works on no taken thread, so each of them is
the first of its chain, and a follow-up to a part is a reply in its thread and
not a new request. The hops limit how far a request travels and not how many go
out, so a loop of ever new requests from one orchestrator would not stop by
itself. To count the orchestrator's start as a hop was rejected because it stops
each chain one Agent earlier, although the Operator started the work, and a
limit on the number of parts because no use has shown the number yet; it comes
when such a loop is seen. An Agent never asks another to do what its own session
may not.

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
the orchestrator are built in steps by the Plan [An Agent per
repository](../plan-agent-per-repository.md). Since 2026-12-13 booster starts a
main session when the Operator opens its Agent and keeps only those live, each
result comes to a main session as a prompt once it is free, booster tells the
Operator of one that no session took, and the practices of the apps are in the
Personal layer. The orchestrator is built in kalfa and booster since the same
day: one has run with live sessions up to its result in the main session, but
not yet with a worker or over a Reset. The registry holds one Agent per
repository since the same day too, and what kalfa held only for an Agent with
several is gone: the layer of the store apart from the repository's own, an
Agent's Rule pack in other repositories, and the `--repo` of `kalfa worker`. So
these amendments are built; what the Plan still has open is their proof in use
and the move of a few records.

Since 2026-12-18 the Module that holds all this is called `agents` and no longer
`requests`, since the requests are one part of it beside the registry and the
sessions. Its commands are `kalfa agents list`, `kalfa agents request`, `kalfa agents
worker` and `kalfa agents orchestrator`; the names in this ADR go on as their old
names ([ADR 0007](0007-cli-shape.md)). A `modules:` list that still has `requests`
turns the Module on as before.
