---
status: accepted
date: 2026-12-01
---

# Memory on more than one machine: a shared home that syncs, a local home that never does

ADR 0003 keeps all memory on one machine. The Memory home is a git repository
without a remote, and the Task Records and Checkpoints of the recent work lie in
each repository's git-ignored `.kalfa/`. Since [ADR 0005](0005-agents.md) the
home also holds the Agent registry and the request threads, so who owns a
repository and what one Agent asked of another is known on one machine only as
well. A second machine gets the code through git and nothing else: it does not
know which Tasks are open, what their Sections found or what comes next. Work
that stops in the middle of a Task can only go on where it started.

The Operator's machines should hold the same memory, the same open Tasks and the
same requests, so work that stopped on one goes on on another. Not every project
belongs in that: some are done for someone else, and their memory is worth
keeping where it is. What syncs is therefore a property of the project. kalfa has
no notion of a kind of machine, and the same choice holds on each of them.

**One machine is in use at a time** (the Operator's choice, 2026-12-13). The
design is made for work on one machine after the other. Two at once must stay
safe, not smooth: nothing that was written on either may be lost or half merged,
but a person may have to join two texts. Two histories still part with one
Operator, because a machine is closed before its push, is offline, or has a
worker that goes on after the Operator left it.

**A machine has two homes.** The Shared home holds the Personal layer and the
Project layers on the sync list, and it has a remote. The Local home holds every
other layer and never has one. The sync list is patterns over project keys, such
as `github.com/<owner>/*`, or `**` for every project, with `!` to exclude;
`kalfa sync init` asks for it and proposes the owners of the projects it finds.
It describes the projects, so it is the same on every machine, but it is a
setting of each: neither a repository nor the remote can widen what leaves a
machine. A project that no pattern matches is a Local project, and its session
start says that its memory stays on this machine and how to share it. Without a
sync list there is one home, as today.

The home from before the list is the Local one, with its place and its history,
and the Shared home is a new one beside it. `kalfa sync add` shares the project
it runs in: it shows what moves, and with `--yes` it puts the project key on the
list and then moves the layer, the project's Agent and the threads between
Agents whose projects are then all shared, in one commit on each side. A move
that stops half-way, or a list that was edited by hand, leaves a project on the
list with its memory still in the Local home. A session there does not fall back
to it; its start and `kalfa doctor` say so, and the same command finishes the
move. A text that the Shared home already has in another form stops it, since
nothing joins two texts.

Sharing every project by default, with an exclude list, was rejected: the list
would have to name projects that do not exist yet, and a project shared by
mistake stays in the history of the remote, while one kept local by mistake is
shared with one line. Turning memory off in the other projects would need no
second home, but their memory is worth as much to the work in them. A separate
user account on the machine would be the strongest boundary, at the price of a
second setup of every tool. One home with an ignore list was rejected because
the remote gets whole commits with their history, so one commit made before a
line was added to the list is enough to publish it.

**The boundary holds in both directions.** In a Local project, a write to the
Personal layer, whether a record, a rule or a deferred item, goes to the Local
home's own Personal layer, which a session there reads beside the shared one. A
change of what the Shared home holds (a confirm, a supersede, a close, a changed
rule) is refused there with the way out. A session in a Shared project does not
read the Local home at all, because what it reads can end up in a record of the
Shared home. The local personal rules are for that reason not written to the
user's Instruction files, which load in every project; they come with the
session report of the Local projects. The files that `kalfa build` writes into a
repository could not hold them either: they would stay there when the project is
shared later, and a harness loads them before any hook of kalfa runs. A session
outside any repository has no project key, so no pattern matches it and it
counts as a Local project. When its session host names an Agent, it still reads
that Agent's layer, but `--layer agent` writes nothing there if the layer is in
the Shared home. The session host itself asks from such a place, so it sees the
Agents and the threads of both homes; the one write it has in a Shared thread
from there is the mark of a nudge. Moving a record from the Local home to the
shared one is an explicit command that shows the text first. Letting the agent
judge which finding is confidential was rejected, because one wrong answer
cannot be taken back.

That command is `kalfa memory promote`. It runs where the Local home is read, so
in a Local project or outside every repository, and takes a record of the local
Personal layer or of the project around it to the shared Personal layer. It shows
the whole file and the links in it that would break there, because their records
stay, and moves it with `--yes`, byte for byte and in one commit on each side.
Records that stay and link to it have their links put right in the same commit.
The commit in the Shared home does not say which project the record is from. For
the same reason its older history, whose lines name that project, is shown only
where the Local home is read. An id that one of the Personal layers has is
refused, since a session that reads both knows a record by its id alone.

The Agent registry and the request threads follow the same line. Each home has a
registry of the Agents whose repositories it holds, so the name of a Local
project is not in the shared one. Two Agents with one name, or an entry in the
wrong registry, are told in the Local projects only. A request thread lies in
the home that holds the layers of both its Agents, and kalfa refuses a request
between the Agent of a Shared project and that of a Local one: both sides read
the whole thread, so text would cross the boundary whichever home held it. The
Operator carries such a request by hand, as all of them were carried before ADR
0005.

**The Shared home starts without the old history.** Its first commit is an
import of the listed layers, their Agents and the threads between them as they
are that day, scanned for secrets before the first push. The old home becomes the
first machine's Local home with its history intact, and the history shown for an
imported record comes from both. Pushing the old history was rejected: it holds
every text that was ever written, including the layers of projects that are not
listed, and a scan of it proves less than leaving it out. A home that already
exists on the second machine becomes its Local home in the same way, so nothing
in it moves unless it is moved by name.

**Git carries it, through a private remote.** The home already is a git
repository with one file per record, so most changes of two machines merge with
no conflict. Four other ways were weighed:

- One host that is always on, with every session on it and the other machines
  only looking in, needs no sync at all. It was rejected (the Operator's choice,
  2026-12-13): it is a machine to pay for and to keep free for this work, and all
  work stops with it. Such a host can join later as one more machine.
- An export and import command is a manual step, and forgetting it is the fault
  this ADR answers. It stays as the fallback for a machine without a network, as
  a `git bundle`, which merges like a fetch.
- A file synchroniser such as Syncthing copies files without merging them, and
  copies of a live `.git` folder can break it.
- A server of kalfa's own, or a CRDT library such as Automerge, needs hosting,
  accounts and an offline mode for one person on a few machines.

**A merge never happens in the live files.** A spike on 2026-12-01 ran two homes
against one remote. A `pull --rebase` that met a conflict left markers in a
record; kalfa then refused to read or write that layer, and its next write to
another layer committed the markers, because a write first commits everything
that changed by hand. So kalfa fetches, merges in a temporary worktree, parses
every file of the result, and only then moves the live files with a
fast-forward. In the spike a conflict handled this way left the live files
untouched and kalfa went on reading and writing. `git merge-tree --write-tree`
was rejected because it needs git 2.38, and Ubuntu 22.04 has 2.34.

kalfa moves the live files itself, each one replaced whole, and moves the branch
after them. `git merge --ff-only` removes a file and writes it again in its place,
so a session that reads beside it, which takes no lock, could miss a record or get
half of one. A sync that is killed between the files and the branch loses nothing:
what it wrote is what the remote has, so the next sync joins the two without a
conflict.

A merge that someone starts by hand in the live home does no harm of that kind
any more. While a merge or a rebase is unfinished there, or a changed file holds
conflict markers, every write to that home is refused with the file and the way
out, and the reads go on. Markers in a file that is already committed are left
alone, since a record can be about them.

One machine runs many sessions side by side, since each worker, request and
orchestrator has its own. The fast-forward takes the lock that every write holds
(ADR 0002, amendment 2026-12-13). Each home has its own, so a change of both
takes the two in one fixed order. The lock is made for a change of some
milliseconds, and a write gives up on it after 5 s, so the fetch and the merge
stay outside, and the sync looks under it whether the home moved meanwhile. That
one sync at a time runs on a machine needs a lock of its own for the same reason:
a whole sync can take longer than a write waits. A sync that finds another one
running leaves the work to it.

**A conflict stops the sync, and the agent repairs it with the Operator.** What a
plain `git merge` joins is joined. Anything else, a result that does not parse
included, leaves the live files as they were. Every session of that machine goes
on reading and writing, but the whole home neither sends nor receives until the
repair, also for the projects the conflict is not about; the other machine is not
affected. The session start and `kalfa doctor` name the file. The agent joins the
two texts in the temporary worktree, shows the result to the Operator, and
`kalfa sync` finishes the merge, with what was written meanwhile, and checks it
like any other.

A resolver for each conflict that can be foreseen (a record superseded on both
machines, an id made twice, confirm dates and statuses, the Sections of a Task
Record) was rejected for now. With one machine in use these should be rare, and
each resolver is a rule that must be right every time without anyone looking. One
is added when real use shows that the same repair comes back.

For one Task Record this means that Sections closed on both machines always stop
the sync, because both were added at the end of the same file. No Section is
lost: each machine keeps its own record and goes on with it. The repair keeps the
Sections of both in the order of their closing times and writes one Next for the
two, which is the part that no rule could have joined, since it has to say which
of two lines of work goes on. A Task closed on one machine and gone on with on
the other stops in the same way. Two messages added to one request thread do too.

**The open Task Records move into the home.** The Task Records and Checkpoints of
a project live in its layer from their start, open and closed ones together, and
the archive is a folder of the same layer instead of another store. Each change
is a commit under the home's lock, like that of a Memory record. A mirror of
`.kalfa/tasks` was rejected, because two copies that can both change need a rule
for which one is right. `.kalfa/` keeps what belongs to one checkout: the event
table, the wake markers and the session stamp. Active days become one file per
machine in the layer, read together, so two machines age a closed Task alike and
never write the same file. A record must then mean the same on every machine, so
the part of an orchestrator's work that names a folder names the project key
instead, and the time of its last change is a field in it, since git carries no
file times.

**A repository moves when it is told to.** Where the records of a repository are
is written down on the machine for its main checkout. It is not guessed from the
folders that exist, so an agent that writes a stray file to the old path turns
nothing back. A repository whose records are still in `.kalfa/` goes on there as
before, and one without any record starts in the home. `kalfa task migrate`
moves one repository. It makes a backup that stays, writes the layer in one
commit, writes the new place down and then removes the old files. It holds the
home's lock from the first read to the last step, and every write to the old
place takes the same lock, so sessions can stay open in that repository. The next
run takes back one that stopped half-way and starts again. `--back` takes a whole
move back: what nobody changed since returns byte for byte, and what was written
since returns as it is. A move of each repository by the first write of a new
kalfa was rejected, because it touches the records of open work, so someone
should read its dry run first. `kalfa doctor` names the repositories of the
machine that have not moved. `kalfa sync add` refuses one, and `kalfa sync init`
does on the first machine, since the layer moves and its Tasks would stay behind.
On another machine, where init moves nothing, it only names them: their records
can move into the Shared home later.

A repository that gets another `origin` keeps its records in the layer of the old
key until the same command moves them to the new one. Without a remote the key is
the name of the folder. Such a repository no longer finds its records after its
folder is renamed, and of two with one folder name the second is refused its
first Task Record, because both would write into one layer.

**A Section says where it was made.** A Section has its closing time since
2026-12-12, but nothing in it shows that its code is on another machine. It also
gets its machine, the commit it was closed at and how many commits were not
pushed. A session start on another machine shows them and says when that commit
is not here, so the two likely faults, a Task that moved without its code and a
Task that both machines go on with, are seen before the work starts. A lock on
the Task was rejected: it is as old as the last sync, so it fails offline, where
it is needed most, and a forgotten one blocks the machine the Operator sits at.

**A session on another machine is not one that has ended.** Task Records and
threads name sessions by the session host's id: the one that started a worker,
the one that has an orchestrator's Task, the ones on each side of a thread. kalfa
asks the local host whether such a session lives, and starts another or passes
its result on when it does not. With records that travel every session of the
other machine would count as ended, so the name of a session gets its machine.
What a session on another machine holds, an open Task as much as a taken thread,
stays with it until the Operator goes on with it here. Then a worker starts on
the same Task, the command that started an orchestrator starts one again with the
record it has, and a thread gets a request session here. The word for it is
`--here` on each of these commands. Without it they change nothing and say what is
known of the other side: when that machine synced last, whether a session there
was in work on it, and whether its code is here. With it the record or the thread
names the session here, the session start on the other machine says who has the
work now, and a session that still writes to it there does not take it back.

An orchestrator's Task needs this most. It has no branch, and its session finds
it by the line of work, which is kept on the machine. On another machine it is
found by its name in the list of open Tasks, with its parts, whose own records
travel as well.

The machine's name is part of these names from 2026-12-13 on, so it has to stay:
after a change, the sessions and Sections written under the old name count as
those of another machine, and their threads and Tasks wait for a machine that is
no longer there until the old name is back or `--here` takes them. Without a
setting the name is the hostname's first label, which is why `machine:` in the
machine settings exists.

**The machine in use is a mark, not a lock.** It is the machine where the
Operator typed last. A prompt that kalfa had the session host type, such as a
nudge, a worker's result or the continue word of a Reset, does not move it. Only
on that machine does the session host start request sessions, so one open thread
does not get a session on each. The mark decides nothing else: every session goes
on where it is, also when the mark is old or its machine is offline, and the next
prompt the Operator types on a machine moves it there at once, without the
remote. The price is that a request sent by work on the machine the Operator left
waits until the one in use has synced. Two machines that are both offline can
both hold the mark and take one thread twice, which the conflict in the thread
shows. So can two clocks that differ: the newest time wins, and a clock that runs
ahead by some minutes keeps the mark for as long after a prompt elsewhere. Nothing
is built against that.

The prompt hook notes the time without Node, in a file that is there only on a
machine that syncs. It knows what nobody typed by how the prompt starts, which it
reads in the payload of Claude Code; a harness with another payload needs its own
pattern. A plain "continue" counts as typed.

**Each machine says of itself what the others need.** It has a ref on the remote,
`refs/kalfa/machines/<name>`, beside the branch: one commit without a parent, which
it replaces and no other machine does, so nothing there is merged and no history
grows. It holds the format number and one file with the last sync, the time of the
last typed prompt, and the worker, request and orchestrator sessions in work with
their Tasks or threads. Of a Local project it holds nothing, also no count. It goes
out at the end of a turn when one of these changed or the branch went out, also
while a conflict holds the branch, and it comes in with the fetch of the branch.
The time of the last sync alone is news once it is half an hour newer than the one
the others know: without that, a machine that syncs all day with nothing to say
would look closed since its last work, and a push for each sync would say no more. A
state in a newer format is named and left alone. Two machines with one name would
replace each other's ref, so each has a random word of its own in it, and the
second one sends nothing and says why. `kalfa sync forget <name>` takes away the
ref of a machine that is gone.

**A sync failure is visible and harmless.** The session start syncs with a short
limit and goes on without the remote when it fails, with one line that says when
the last sync succeeded and how many commits wait. The push runs in the
background, and what was pushed is read from git, never from a note that kalfa
sent it. A sync runs without hooks, prompts or signing, as the home's commits do,
and with a key of its own: in the spike a merge commit under the Operator's git
settings waited on a signing key, and a fetch through an SSH agent fails when the
agent is not there. On GitHub the key is a deploy key with write access, one per
machine. It opens one repository only, and a lost machine is cut off by deleting
its key. It usually has no passphrase, so whoever reads that machine's disk can
read and write the Shared home until the key is deleted. A test on 2026-12-13
pushed, fetched and replaced a machine's ref with such a key, and GitHub refused
it at the owner's other repositories. kalfa refuses a remote that it cannot show
to be private: a read of it without any login has to fail. Only a host that
answers such a read by asking for a login shows it. No answer, a fault of the
network or the page of a hotel's login proves nothing, and nothing is pushed
before there was one proof; it is asked again once a day. The branch is
`memory`, so the rule against a push to a protected branch holds for kalfa's own
pushes too.

**Each push of memory is scanned for secrets** (the Operator's choice,
2026-12-14). Records get new text all day, so the scan of the import says nothing
of what is written after it, and what reached the remote once cannot be taken
back. Before a push of the branch the scan of the Code bundles reads every line
and message that the waiting commits add. On a finding nothing of the branch
goes out. What the other machines sent still comes in, and the machine's ref and
the unfinished code still go out. The session start, `kalfa doctor`,
`kalfa sync` and `kalfa away` name the file, the line and the rule, never the
text. A line that holds no secret gets the comment `secretlint-disable-line`.
`kalfa sync export` writes a file that leaves the machine as well, so it refuses
in the same way.

A commit keeps what a later one took away, so a clean file is not enough. Once
the value is in no file any more, the Operator's own `kalfa sync` makes one
commit of those from the first finding on, with the files as they are. The
commits before it stay, since they are clean and the remote can have them
already, also when its answer never came. No file changes. A run in the
background never joins commits and only says what stands in the way, so no
history changes without a person. The price is the history between these
commits: it shows one change where there were several. The old commits stay among
the git objects of that machine until git clears them away, after a month at the
earliest. Nothing sends them, so this needs no step.

**Each machine has a ref of its own beside the branch.** It holds the state of
the machine (when it synced, when the Operator typed there last, and which
worker, request and orchestrator sessions were in work, with their Tasks) and
what its Code bundles are. It is replaced each time, so it makes no history, and
no other machine writes it, so it cannot conflict and still goes out while a
conflict holds the branch. A file per machine in the home was rejected for this,
because every turn would be a commit. The code of the bundles is in refs beside
it, one for each checkout, that no session start fetches: a bundle can have 25
MB, and a start has 4 seconds. One push replaces a machine's ref and the refs of
its code together, so the one never names code that is not there. With one ref
for all the code, a small change in one checkout would send the large bundle of
another one again.

**The Shared home has a format version.** Record headers are strict, so a kalfa
that meets a field it does not know refuses the file and every write to its
layer, and adding a field did not raise the schema number in the past. The home
carries a format number that every change of a file format raises, those of the
registry, the threads and the machine's ref included. A kalfa that finds a newer
number does not fast-forward: it keeps its last state, still writes, and says
that it must be upgraded. The same holds in a home that already has a newer
number, because another build of kalfa wrote to it: the files it knows are read,
one with a field it does not know is left out, and the number is never lowered.
The first write of a newer kalfa raises the number in the same commit, so a home
from before the number gets it without a step of its own. A test compares the
formats with the snapshot of the current number, so a change that forgets to
raise it fails there and not on another machine.

**A record can name its machine.** A fact about one machine's hardware, shell or
network is true on that machine only, but worth finding from another. Such a
record, Hub or rule carries a `machine:` field. The session start loads the
rules and recalls the records of this machine and the ones without the field,
and names the machine when it syncs or when something names another one. Search
shows the others last, with their machine's name, and the links to them stay.
The lint does not call them stale, because only their own machine can confirm
them, and the budget of a layer does not count them. The name is a machine
setting, because a hostname can change with the network. A third layer per
machine was rejected: it would hide these facts from the other machines, and the
Local home already holds what must not travel.

The files of the Personal layer are made on each machine, so they hold its rules.
The rule files of a project can be tracked in its repository, where two machines
would change them in turn, so a project's rule that names a machine goes into no
file and loads from the session report. A Root Hub names no machine, since it is
the map of its layer on each of them. A name that no machine has is not refused,
because a machine cannot know the names of all the others; `kalfa doctor` counts
the records and rules for each name instead.

The Plan for [the sync in booster](../plan-sync-in-booster.md) adds to what follows:
booster starts syncs too, by events and a timer of its own.

**The sync runs when a turn ends.** A sync that waits for a command gets
forgotten, and a timer does not run on a machine that was just closed, which is
the moment the Operator leaves it. Idle compaction cannot carry the sync either:
it is the harness's own timer, and kalfa only receives its hooks. kalfa therefore
gets a Core event at the end of each turn, a Capability that Claude Code's `Stop`
hook provides, and syncs in the background when the turn changed the home, the
code or the mark. A harness without that event syncs at Section close. One more
run after ten idle minutes, a machine setting, catches what the Operator changed
by hand after the last turn, and a turn the Operator interrupted, for which
`Stop` does not run. The writes of a turn go out in one push, and turns of
several sessions that end together share one. `kalfa away` does the same at once
and shows the result.

The harness waits for a hook and for whatever holds its output, so the sync runs
in a process of its own, in a process group that outlives the harness and its
window. There is no daemon: each turn that ends starts the sync, and one such
process of the machine stays for the idle minutes, syncs once more and ends. It
only sleeps, so it keeps no machine awake, and it ends at a logout. On a machine
that does not sync the shim finds no Module for the event and starts no Node.
Nothing in the background can tell a person what went wrong, so the sync notes
it, and the next session start and `kalfa doctor` say it: why nothing came in,
and, apart from that, why nothing went out.

**Another program can run the sync and read how it stands.** What follows the
turns of sessions does nothing on a machine that wakes with its sessions open, and
the end of a turn asks the remote only when something waits here. booster is there
at those moments, so it starts syncs of its own
([Plan](../plan-sync-in-booster.md)), through two commands that print one JSON
document (`SyncStateJson` in `src/cli/json.ts`). `kalfa sync run` receives and
sends once, and always asks the remote. `kalfa sync state` gives the same document
from the files of this machine, without a network. A run is as careful as the sync
in the background: a merge that was repaired and commits with a secret that is out
of the files wait for `kalfa sync now`.

The document says whether the machine is in step, has something that waits, is
offline, or is blocked, which means that a person has to act. The kind of a block is
said where the sync stops, and is kept beside the words. A reader of the words would
break with the next better sentence, and could not tell an old kalfa from a secret.
Only what git and ssh say of the remote has to be read, since git ends in the same
way for a network that is gone and for a key that is refused
(`modules/sync/remote.ts`). An answer that kalfa does not know is a block of the
kind `other`, not a remote that is offline: it is told once too often then, and not
hidden for weeks. Unfinished code that cannot go out, such as code with a secret in
it, stands in a list beside the state (`code-held`) and changes none: the memory goes
on without it, but `in-step` alone would hide it from a person who is about to
change machines.

A block belongs to the step it stops: the home here, what comes in, or what goes
out. It ends when a sync comes past that step, and keeps the time it began while its
kind and files stay the same. A sync that did not reach the remote says nothing of
it. Without that rule a laptop would be offline for a moment after each wake, and
the same block would be new each time. A block for a format that is too new is
checked against the kalfa that runs, so it is over with the update. For a merge the
time is the one at which it began to wait, also when a part of its files is joined.
The session start, and the error of a command whose Task is not here, tell the same
block in the same words (`modules/sync/block-here.ts`), also when the last try only
failed for the network.

A run without a limit does not wait for another sync, since that one does the work.
With a limit it waits inside it and then does its own, which is what a machine needs
that is about to sleep. The limit holds for the whole program, with a remote that
hangs too: the memory goes first, then the code, and large code gets no extra time.
Time that went to the wait is no fault of the remote, so such a run says that
another sync is at work and notes nothing.

With `--code` a run also takes the code that was edited where no turn ended. A full
look at a checkout takes about 0.16 s, so forty of them took 6.6 s on 2026-12-26. A
quick look comes before it now, for every send (`modules/sync/glance.ts`): git says
what is changed and what `origin` does not have, and a mark of that, with the times
of the changed files, tells whether anything is new since the last full look. A run
with `--code` over 41 checkouts then took 1.3 s on two busy cores, against 0.4 s
without any code. To watch the files instead was rejected, because it needs a
process that stays, for a gain of one second in two minutes.

**Unfinished code travels as a Code bundle.** A Task whose code stays on the
machine that was closed cannot go on elsewhere. A push of unfinished work to the
project's own remote is not kalfa's to make: it starts CI, and it is public in
an open repository. kalfa instead packs the unfinished code of a Shared
project's checkout with `git bundle`: the branch's commits that `origin` does
not have, and a commit built from a copy of the index with every changed tracked
file, so the checkout and its index stay as they are. A worker's Task has a
worktree of its own, so there is one bundle per checkout with unfinished code,
and the end of a turn renews that of its own checkout only. In a spike on
2026-12-01 a bundle took 40 ms and 831 bytes, and a second clone without the
branch got both the commit and the edits from it. Untracked and ignored files
are left out, so a local `.env` stays where it is, and the bundle names the
untracked ones. The remote can keep a replaced object for a while. The Operator
gave a standing yes for this push, because it reaches only the private remote.

A secret scan runs before each bundle and stops it, with a line, on any finding.
It reads every line and message that the commits add, so a key that a later
commit took away again is found too. It is a library, secretlint, with a few
rules of kalfa's own, and not a program such as gitleaks, which found less, gave
more false alarms and would have to be installed on every machine.

Some unfinished work gives no bundle but a line with the reason. A merge or a
rebase in the middle would arrive as plain edits that no longer say what they
are, and a checkout on no branch has nothing the other machine could go on with.
A file over 10 MB is left out and named, and so is one whose content git keeps
elsewhere, with git-lfs or in a submodule. A commit that holds a file that large
stops the bundle, because a commit goes whole or not at all.

On the other machine the session start names the bundle and `kalfa pickup`
applies it; nothing applies it by itself. `kalfa pickup` makes the Task's
worktree as a worker's start does, so it changes no checkout that another session
works in. It fetches `origin` when the bundle's base commits are missing, and
refuses a branch that went on there since and a worktree with changes of its own.
A file in the way is refused as well, also an ignored one, which git itself would
write over. The edits arrive as edits that are not staged, so a commit there
holds only what someone adds to it. Where the branch is checked out here already,
as the one of a main checkout is, the code goes there, since git gives a branch
no second worktree; not while another session works in it.

**The work can come back.** The checkout it left still has the code of before, so
it would be refused as one with changes of its own. A bundle therefore names the
code that its work went on from, and a checkout that has exactly that code moves
on to the newer one, however often the work goes there and back, and also when
all that is left of it are commits on `origin`. What the checkout had stays for
30 days under a ref of kalfa in that repository, in the form of a git stash. In
every other case nothing changes, and joining the two is left to a person. A
pickup that was stopped at any point is finished by the same command.

A work-in-progress branch on the project's remote was rejected for the reasons
above, and a copy of the whole checkout because it carries untracked files and
secrets.

**Arriving is visible.** The session start says when each other machine synced
last and whether a worker, an orchestrator or a request session was still in work
there, with its Task or thread. `kalfa sync machines` says the same at any time,
with the machine in use, and as JSON for booster. The session start lists the
open Tasks as today, with the branches this machine does not have yet, the Code
bundles of the other machines, and the threads that a session there holds. The
time alone is not enough: an old one can mean a machine that was closed with
nothing left to send, and a worker in work there means that more may come.

A Task can also start elsewhere after the last sync here. A command that names a
Task which is not on this machine therefore takes in once what the others sent,
within the limit of a session start, and looks again: `kalfa planner task show`,
`close` and `reconciled`, `kalfa planner section close`, `kalfa herdr continue`,
and a start with `--here`. It sends nothing, and tries of the last 10 seconds
count, also the ones that failed, so the commands of one step share a try. When
not all came in, the error gives the line of the session start with the reason
and the way out, and it does not propose to start a Task of that name, since the
two would have to be joined. A start with `--here` that has a goal goes on with a
new Task and says the same, because no other machine holds up work. Nothing waits
where a sync can bring no Task: on a machine that does not sync, in a Local
project, for a Task in the archive, and in a hook.

**What belongs to a running session stays on its machine.** The transcripts of a
harness, the live sessions, the lines of work and the results that wait do not
travel, so a Task goes on elsewhere only from what its Sections, Checkpoints and
Code bundles hold. A result that waits is a file in the cache, and that file is
what makes it come once; in the Shared home each machine would give it again.
The closed Task Record travels in its place: the session start names the Tasks
of workers and orchestrators that closed on another machine since the last
session of the repository here that the Operator talks to. A Task that was taken
over closes on this machine, where its starter does not live, so its result goes
to the Agent's main session here, as it does today when a starter has ended.

**The sync is a Module that a machine turns on.** The Core must place every read
and write in one of two homes, so the homes, the sync list, the lock, the format
number and the names of machines in the records are its part, with or without a
sync. The network part is the Module: the remote, the key, the merge, the
machine's ref and the Code bundles. A machine that does not sync then runs no
network code in its hooks, and the part can be tested and replaced as a whole,
the reason ADR 0002 gave for the memory Module. The price is one new place in the
Core: Modules run after the Core's own handlers, but the sync must come before
the Core reads the rules. `kalfa sync init` turns the Module on and writes the
sync list in one command. A sync in the Core, switched on by the sync list alone,
would need neither the place nor a second switch. It was rejected (the Operator's
choice, 2026-12-13) because every machine would carry the code and a fault in it
would reach sessions that never sync.

**A machine can stop syncing.** Without `sync` among the Modules of its settings
it sends nothing and takes nothing in, and its two homes stay as they are; with
it back, the next sync sends what waited. To give up the Shared home altogether,
the files of its last commit (`git archive HEAD`) go into the Local home and are
committed there, both registries are joined by hand, the folders `memory-shared`
and `memory-shared.sync` are moved away, `sync`, `settings.sync` and `sync-list`
leave the settings, and `kalfa install` follows. There is no command for it,
since nobody is expected to need it twice. What went to the remote stays in its
history until the repository is deleted.

[ADR 0006](0006-planner-and-the-note.md) changes what follows on booster's notes:
kalfa reads and writes them itself, as Notes, with a command for each write.

**booster's notes travel through the Shared home.** booster keeps the Operator's
notes in its state folder, as cards of its board. It will write each one as a
file of its own in the layer of its Project, at the place a kalfa command names,
and kalfa carries it without reading it. So there is one remote, one key and one
boundary: the notes of a Local project stay local by the same rule, and a note
changed on both machines stops the sync like any other file. The price is that
booster depends on kalfa for its notes. A sync of booster's own was rejected
because the remote, the key, the conflicts and the boundary between projects
would all be built a second time, and leaving the notes where they were written
because an idea noted on one machine would be missing on the other.

`kalfa notes <folder>` names the place: the folder `notes/` in the layer of the
repository around that folder, with or without a `kalfa.yaml`, and whether it is
in the Shared home. A folder in no repository, one that is gone and a note with
no Project have a place at the root of the Local home. It is in no layer, because
the Local home's Personal layer goes to the Shared home when a machine starts to
sync, and a note from such a folder must not go with it. A folder that is gone
gets it even below a repository, since nothing says that the note belonged to
that one. `--all` names every place that holds notes, also of a project that has
no checkout on this machine.

booster writes, changes and removes these files itself, while kalfa commits and
moves them, and it does not take the home's lock. Four rules make that safe. A
file is written whole under a name that starts with a dot and then renamed, and
kalfa takes no file with such a name into a commit or a move. What booster
changed is committed by the next write of kalfa in that home, or by the next
sync, like a hand edit. A note that changes while git reads it is read again, and
one that does not hold still waits for the next commit, so a note never stops a
write of kalfa. And a note cannot look like a merge that stopped, since it is
JSON, where a string holds no line of its own. In the other direction a sync can
bring, change and remove notes while booster runs, so booster has to watch the
folder. A command of kalfa for each write, with its lock, was rejected: every
change of a note would start a process, and kalfa would own a form that only
booster uses.

booster's Project list does not travel, since the path of a checkout differs per
machine and the Agent registry, which travels, already names every repository.
booster shows the Agents whose repository is not in its list and offers to clone
or add it. Until then a request to such an Agent waits, as it does today for a
repository the list does not have. booster's saved sessions, recent files and
waiting results belong to the machine and stay.

**booster gets its window on macOS, and the sync does not wait for it.** When
this was decided, kalfa was tested on Linux only and booster ran only there.
Without booster a machine has no main sessions, workers, orchestrators or
nudges, so the way of working with Agents would end at a machine with macOS. The
Operator wants booster there together with the sync, and kalfa has to run on
macOS before it, because the sessions booster starts load kalfa's hooks and its
views read kalfa's records. The price is a second platform to build and check
for each change of both. The core alone with its page in the browser was
rejected: the core needs the port all the same, the browser keeps some of the
keys booster uses, and the page would have to be served safely outside its own
window. No booster on macOS was rejected for the reason above.

Tasks, memory and Code bundles need no booster, so the sync can go live before
the window is ready. kalfa then says nothing of workers there and the session
does the work itself. While such a machine is the one in use no request session
starts anywhere, and a request sent on it waits until the Operator types on one
with booster.

## What this changes in ADR 0002, ADR 0003 and ADR 0005

The Memory home becomes two homes, and the layers of a session depend on whether
its project is on the sync list. The Task Records and Checkpoints leave `.kalfa/`
for their layer in a home, and the archive is in the same layer. The Memory
record, the Rule pack file, the Task Record, the request thread and the home get
a format change (the machine, the format number). At session start the sync comes
before the rules and the Root Hubs, the one place where a Module runs ahead of
the Core, and a new Core event at the end of each turn syncs again. The personal
Instruction files are rewritten at session start, after the harness has read
them, and a layer counts as current once they are; a rule that a sync brought
would first hold in the next session, so the report of the session that synced
carries it. The order is proved with Claude Code 2.1.346: it reads its rule files
before the hook starts, and lists its skills before the hook has ended. A sync
that no session start waits for writes these files itself, or the next session
would read old ones and find nothing changed.

Of ADR 0005, the registry and the threads are in the home of their projects, the
name of a session holds its machine, request sessions start only on the machine
in use, a thread that a session on another machine has goes on here with `kalfa
request nudge <id> --here`, and the Task Record of an orchestrator no longer
stays on one machine. The way nudges and results reach a session does not change
on either machine.

Everything else stays: the file per record, the layers keyed by `origin`, the
Cleanup, the Root Hubs, recall and search, the Agents and what each one owns.
