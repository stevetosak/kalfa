---
status: accepted, partly superseded by ADR 0003
date: 2026-10-31
---

# Memory: Standing memory in the Core, Recall memory in a replaceable file-first Module

[ADR 0003](0003-short-and-long-term-memory.md) replaces Standing and Recall memory with Short-term and Long-term memory and moves the rules out of memory; its last section lists what of this ADR still holds.

The old setup kept the agent's memory in a handful of hand-edited Markdown files
that the harness loaded natively in every session. They grew to about 45 KB,
loaded in full in every repository whatever its subject, had no history, and
recorded a superseded decision only by the word "SUPERSEDED" in its prose. The
Logs written for each pull request were meant to serve both the Operator and the
agent; in practice the Operator rarely read them, because of their volume. So
memory and human-facing documentation are separated: this ADR fixes the agent's
memory, and a later design decides the human `docs` Module.

**Memory does two jobs, and they get two owners.** Standing memory, the rules,
facts, decisions and open items that must be present wherever they apply, is
the Core's: it loads in every session whether any Module is on or not, so a
safety rule never depends on an experiment. Recall memory, which captures,
searches, promotes and checks knowledge on demand, belongs to a `memory` Module
that can be replaced. That is the point of the split: a trial memory system can
take the Module's place while the default stays as the fallback.

**The Core injects the private layers; Rule packs stay native.** The Personal
layer and the Project layer are injected at `session.start` by the Adapter,
which is the same in every harness and enforces the budget exactly on every
start, including after a compaction. The Rule packs of the Modules are public,
generic and stable, so `kalfa build` keeps writing them as native harness files,
where a harness can load them lazily by path. The cost is that a private rule
cannot be scoped to file paths; a rule that needs that belongs in a Rule pack.

**A Memory record is one file, and its layer is its scope.** Each record has a
type, a status, an optional `superseded-by`, a `confirmed` date and a one-line
summary. There are four types, and the type decides how much loads: a rule loads
in full, because it must be exact; a fact, a decision or an open item loads as
its summary line and id, and its body is read on demand. Active work is not
memory: the Plans and Task Records hold it, and the Core already reports them.
There is no scope field. A record that belongs to neither the Personal layer, nor
one repository, nor one Module's Rule pack is in the wrong place, and a small
personal Module carries a rule meant for some repositories only.

**All private memory lives in one Memory home outside every repository.** The
Personal layer and every Project layer sit under one private folder with its own
git history, committed by the CLI on each write. A project is keyed by its
`origin` URL, so its work trees and clones share one Project layer; a git-ignored
folder inside a work tree would be lost with the work tree, and a folder beside
a public repository is one `.gitignore` mistake away from being published. The
Task Record stayed in the repository at first, because it belongs to one branch,
with a copy in the Memory home at Task close;
[ADR 0004](0004-memory-on-more-than-one-machine.md) moves it there as a whole.

**The agent writes through the CLI, and approval follows the source.** `kalfa
memory add`, `supersede` and `confirm` check the record, set its dates, write
the supersede link and refuse a write that takes a layer over its budget. What
the Operator states is written at once. What the agent finds is a Memory
candidate in the Task Record, put to the Operator in one question at Task close;
an unanswered candidate waits in the inbox, and `session.start` says how many
wait. Accepting candidates only from the Operator is the answer to the main
weakness of automatic memory, which extracts wrong or duplicate memories without
anyone noticing.

**Budgets count rules, and bytes for the rest.** How reliably a model follows
its instructions falls as their number grows, so the rules of a layer are
limited by count; the index lines cost context, so they are limited by bytes.
The values are settings, first set a little above the measured size of the
sorted memory. Over budget, the Core injects every rule, fills the rest by the
most recently confirmed, and prints a visible line; it never blocks a session,
because an empty session would lose its safety rules.

**Staleness is reported, never hidden.** A record is confirmed only when someone
checked it, with the proof written to its history. Each type has an age limit
(none for a decision, whose change is a supersede), and the lint reports records
past it together with broken links, budget overruns and likely duplicates. A
stale record still loads.

**Search is keyword search over everything curated, and starts at the session.**
The `memory` Module indexes the Memory home, the Task Records, the project's
documentation and the old archives with MiniSearch, a pure-JavaScript library
that fits kalfa's single bundle on every supported Node; the index is a cache
in the user's cache folder, built again when a source changes. At
`session.start` it searches with the open Task's goal and next step and injects
a few index lines; the agent searches on demand at any time. Searching on every
prompt is a setting, off by default, for a trial against this default.

## Considered options

- **mem0.** Built to personalise chat applications; it needs an LLM for every
  write, an embedding model and a vector store, it only adds memories so
  contradictions accumulate, and its published results come from its hosted
  platform. An independent memory-hallucination benchmark measured its
  extraction recall falling sharply on long histories.
- **agentmemory.** The closest fit: local, Node, usable without an API key. Not
  now, because it is pre-1.0 with a high rate of change, needs a daemon and its
  own runtime, adds its own hooks for the events kalfa owns, and records every
  tool's input and output into a store no one reviews. It is a good first trial
  of a replacement `memory` Module.
- **The harness's own automatic memory.** Plain Markdown, but bound to one
  harness, and a second write path beside kalfa's. kalfa turns it off at install.
- **Automatic decay**, as in the LLM Wiki pattern. It suits chat memory, where
  old means less relevant; here old often means rare but critical, and decay
  would hide exactly those rules.
- **Embeddings and hybrid search.** Deferred until keyword search is shown to
  miss; the search sits behind one function of the Module, so a library with
  vectors can replace MiniSearch later.

## Amendment 2026-10-31: a generic Rule pack and a platform Module

The workspace deployment doctrine was one 22 KB file that loaded in every
repository of the workspace, including those that deploy nothing. It describes
one Operator's cluster, so it does not fit a Rule pack, which is generic and
publishable. It became a platform Module of its own, which only the deploying
repositories turn on; the generic infrastructure rules from the memory sort
became the Rule pack of `infra`, and the rules about one cloud provider went
with the platform. Most of the doctrine is a template or a checklist that
matters only while one kind of file is written, so those parts are path-scoped
rules, and one short rule that always loads names them. A path-scoped rule
arrives only with the result of the first read or write of a matching file, so
that short rule tells the agent to read the matching rule before it creates
such a file. The scoping is Claude Code's; a harness without it loads every
part. The platform Module is not part of the kalfa package: it lives in the
infrastructure repository it describes, and kalfa finds it through the machine
setting `module-dirs` (ADR 0001, amendment of the same day).

## Amendment 2026-11-08: budgets decide what loads, never what is stored

The rule that refused a write over budget made memory the Operator's work. The
budgets had been set a little above the measured size, so every layer was full
from the first day; within a week the project layer of the infrastructure
repository refused a rule the Operator had just stated, the opposite of "what
the Operator states is written at once". The session start never needed the
refusal: it already loaded every rule and left out the index lines that did not
fit. The history showed the cost of the refusal instead: 64 supersedes, many of
them merges made only to free bytes, and summaries cut down to "Body has all",
an index line that tells the agent nothing.

**A write is never refused for space.** `add`, `supersede` and `activate` store
the record whatever the layer holds; only the length of a rule is still
checked, because it is about a rule being exact, not about room.

**A layer has two tiers.** The Loaded tier is every active rule and the index
lines that fit the budget; the Stored tier is every other active record. A
Stored record is not lost and not hidden: the session start names how many
there are and how to reach them, and recall at the session start and on demand
searches them with everything else. The budget is now only the price of the
context, so the project layer's default is 8192 B.

**The Loaded tier is ranked by use.** A record's rank is the later of the day
it was last confirmed and the day it was last used: read with `kalfa memory
show`, or returned by `kalfa memory search`. Automatic recall does not count, so
a record does not keep itself loaded. The days of use live in the cache folder,
one file per layer, outside the Memory home: they change on every read, and
their loss only falls back to the confirmed date.

**Upkeep happens at Task close.** When a layer is over budget, the Task-close
question also carries the agent's proposals to merge likely duplicates and to
close finished open items. The Operator answers once; no work waits on it.

**Deferred work is not memory.** A deferred item is work the Operator has not
taken on, so it moves from the Memory records to a deferred list that the
`plans` Module keeps in the Memory home, private as the Project layer is, and
reports at the session start beside the Plans. [ADR 0006](0006-planner-and-the-note.md)
puts the core Module `planner` in the place of `plans` and makes a deferred item a
Note in the state `deferred`.

## Amendment 2026-11-12: the session context fits the harness

The session start sent every part of Standing memory in one hook output, and
the budgets counted each layer, never the whole. Claude Code caps a hook's
`additionalContext` at 10,000 characters, measured for each hook command on
its own, and above the cap it gives the model only a 2,000-character preview
and the path of a file it does not ask the model to read. In the kalfa
repository the output was 18,064 characters: the model saw about half of the
Personal rules, and none of the Project layer, the Plans or the Tasks. The
instruction files of the harness have no such cap: Claude Code loads a
CLAUDE.md, its `@` imports and the files in `~/.claude/rules/` in full, up to
4 MiB, at the stable start of the prompt. Splitting the output over several
hook commands was set aside, because the number of hooks would have to grow
with memory and each one would load the project again.

**The Personal layer goes to an instruction file.** A Capability,
`instruction-file`, says the harness loads a user file of instructions in full
at every session start; the Claude Adapter names
`~/.claude/rules/kalfa-memory.md`. `kalfa install` writes the file and records
it in `install.yaml`, and `kalfa uninstall` removes it. Every write to the
Personal layer, and every session start, writes it again from the Loaded tier,
so the next session has the current records; the file says it is generated and
that a change goes through `kalfa memory`. The Personal layer is the largest
part and the same in every repository, so it gains most from a place without a
cap. Under a harness without the Capability, or before `kalfa install`, the
Personal layer stays in the session report.

**The session report has one budget.** What changes with the repository stays
in the hook: the Project layer, the Recap, the Plans, the Tasks, recall and the
deferred items. The Adapter states its cap, and the report is fitted under it
with room left for the other Modules: rules always load, and the Project
layer's index lines fill what the Recap, the Plans and the Tasks leave, the
rest going to the Stored tier. The open Tasks other than the branch's are
named in one line each, only the three most recently written, with a count of
the rest. A report past nine tenths of the cap prints a line to the Operator
at that session start, and `kalfa doctor` shows its size against the cap. The
amendment of 2026-12-13 on parts that give way says what happens past the cap.

## Amendment 2026-12-13: one writer at a time

Workers, request sessions and orchestrators write to the one Memory home side by
side, and nothing kept them apart. Two commits could meet on git's own index
lock, and one could take the half-done write of the other into its commit of
hand edits. The larger fault was before the commit: a write reads a file of the
home, changes it and writes it whole, so the second of two writers put back what
the first had changed. A request session that took its thread while the asking
session was still noting whom it had reached lost its take that way.

**A change holds the home's lock from its read to its commit.** Every write goes
through `commitHome`, which takes the lock itself; a command whose text comes
from a file of the home (a thread, a record, a Rule pack, a deferred item, the
list of Task Records that leave for the archive) takes it before it reads. A
call inside a change of the same process runs under the lock that is held. What
takes long stays outside: the start of a session, a nudge, the text on stdin. A
change that follows one of these reads the file again. `withHomeLock` is the only
place that knows the lock, so anything else that moves the home's files can take
the same one.

**A read takes no lock.** Each file is replaced in one step, so a read sees the
old text or the new one.

**The kernel holds the lock, not a file that says who has it.** It is SQLite's
write lock on an empty file beside the home, through the SQLite that is part
of Node (22.13 and later). It ends with the process that holds it, also when that
one is killed. A lock file with a process id was rejected: to judge one stale
goes wrong when the id was used again, between two sandboxes that cannot see
each other's processes, and when two waiters remove the same one. The npm
packages either work that way too, with a lock that is stale only after seconds
without a sign of life, or need a compiled add-on. The `flock` program is not on
macOS.

**Those that wait stand in a line** (2026-12-18). The line is six more locks of
the same kind, in a folder beside the lock; a change enters at the last one and
moves up. With one lock alone, a process that writes many times in a row took it
again before the others looked: the last of six processes with five writes each
waited for all 25 writes of the others, which was over the limit on a slow
machine. With the line it waits for about six.

**At its limit a write fails and says so.** A write waits 5 s, which is under the
10 s of a hook; with 80 writers at the same moment the last one waited 3 s. Then
it stops with the reason before it has written anything, and the command can run
again. A git command run by hand in the home is waited for in the same way, for
2 s. An index lock older than a minute was left by a git that was killed, and
the next write removes it.

## Amendment 2026-12-13: parts of the context give way at the cap

The budget of the session report (2026-11-12) held only for what the Core
measured. Goals grew to some thousand characters once sessions wrote them for
workers and orchestrators, each Module added lines of its own, and nothing
looked at the sum: a session start had up to 23,100 characters, a Handoff after
a Reset 23,900, and the recall of a first prompt 15,800. What a harness cuts
then is the end, whatever stands there, and the agent is not told.

**A handler names what can give way.** Beside its context it gives the parts of
it that can get shorter: what each is, the command that shows it whole, and how
it looks in less room. The Dispatcher adds up the contexts of all Modules and,
past the cap, shortens those parts in one order (`core/context-fit.ts`), each
only as far as needed. The last line of the context names what was cut with its
command, and the Operator reads the same line. Every event of a hook goes
through this, not the session start alone. The output of a command that raises
an event, such as the Cleanup's steps, is no hook context and has no cap.

**What one command shows again gives way first.** The order is the open Plans,
the Tasks of other sessions, the recall, the Root Hubs and index lines, the
Recap, the request threads, the Handoff, and last the rules, which bind also an
agent that does not look them up. The Agent, the role's way of working and the
session's own Task in short never give way. A single order for every role was
chosen over one per role, since a reader can then tell from one list what a
session has lost.

**A Handoff is cut inside, never at its end.** Its Next stands last and matters
most, so each text keeps its start, the parts of an orchestrator's work keep
their state, and the first line tells the agent to read the whole with
`kalfa task show --handoff` before it goes on.

Giving each Module a fixed share of the cap was set aside: most sessions have
room, and a share would cut texts that fit.
