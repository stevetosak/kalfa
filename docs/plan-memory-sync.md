---
title: "Memory on more than one machine: a Task stops on one machine and goes on on another"
description: "The Personal layer, the listed Project layers with their Task Records, the Agent registry and the request threads sync through a private git remote, for one machine in use at a time; every other layer stays in a Local home that has no remote."
type: plan
status: active
topics: [agents, tooling]
---

[ADR 0004](adr/0004-memory-on-more-than-one-machine.md) holds the design and its
reasons; it is accepted since 2026-12-13.
Memory, the open Task Records and the request threads exist on one machine only,
so work that stops in the middle of a Task cannot go on on another machine. After
this Plan both machines have the same memory, the same open Tasks and the same
threads for the projects on the sync list, and nothing of any other project
leaves the machine it is on.

## What I Understood

**The problem.** The Operator wants the way of working not to depend on one
machine: work stops on one and goes on on the other with its context. So the open
Task Records matter more than the Long-term memory, and the code has to go with
them, since a Task stopped in the middle has edits that were not committed. The
Operator works on one machine at a time. What can still go on on the other one is
a worker, an orchestrator or a request session. The Operator also wants to use
booster on macOS, together with the sync, so the Agents and their workers are
there on both machines and not only the memory.

**Why this way.** Git was chosen over an export command because a manual step
gets forgotten, over a server because the Memory home already is a git
repository, and over one host that is always on because that host has to be paid
for and all work stops with it. Two homes were chosen over one with an ignore
list because a push carries history, and the old history stays out of the remote
for the same reason. A conflict stops the sync and is repaired by the agent with
the Operator: with one machine in use it should be rare, and a resolver for each
case would be work, and a risk, for something nobody has seen yet. The network
part is a Module, so a machine that does not sync runs none of it. booster's
notes use the same remote and the same boundary between projects, because a sync
of its own would build both a second time.

The Operator decided the open points of the ADR on 2026-12-13, and the Plan is
active since then. Two other Plans change the same ground and come before Part 2
here. The [memory revision](plan-memory-revision.md) still has three project
layers to move in its Part 5; the Personal, the kalfa and the infrastructure
layers are done. [An Agent per repository](plan-agent-per-repository.md) took a
layer out of `src/core/memory/session-layers.ts` in its Part 9 (2026-12-13), so
Part 2 here has three to place: the Personal layer, the repository's, and that of
an Agent the session host named for a folder no Agent owns.

## 1. Settle the design

**Done when:** the open points of ADR 0004 are decided with the Operator, the Booster Agent has the request for its window on macOS, a write through a deploy key to a private test repository has worked, and ADR 0004 is accepted or rejected.

- [x] Decide the open points of ADR 0004. Decided on 2026-12-13: the sync is a Module, booster's notes travel through the Shared home and its Project list does not, and booster gets its window on macOS. Two rules were confirmed with them: a request between a Shared and a Local project is refused, and work that a session on the other machine holds starts nothing here until the Operator goes on with it.
- [x] The request to the Booster Agent for its window on macOS. Sent on 2026-12-13, and the Booster Agent took it. The request for the notes is a step of Part 2, since booster needs the place to write them.
- [x] ~~Read the second machine's layer counts.~~ Skipped: the design holds whatever its home contains, because that home becomes the Local home.
- [x] A private test repository and a deploy key with write access, created by the Operator, and the test with them on 2026-12-13 (git 2.34.1). A push, a clone and a twice forced push of a machine's ref worked. A push to another repository of the owner was refused, and so was a read of a private one. A read of the test repository without a login failed, so that check tells a private remote. The Operator deletes both after it.
- [x] Measure a fetch and a push with that key. Ten rounds: a push took 2.5 to 2.7 s, a fetch with one new commit 1.9 to 2.1 s, and one with nothing new 1.8 to 1.9 s. Most of it is the SSH login: over a connection that ssh keeps open a fetch with nothing new took 0.62 s, and only the first one 1.8 s. The session start's limit is 4 s; Part 5 has the reason.
- [x] Accept ADR 0004. Its terms in `CONTEXT.md` say that they are not built yet until their parts are.

## 2. Two homes

**Done when:** with a sync list, every read and write of a layer, a registry and a thread goes to the home ADR 0004 names, and without one nothing changes; a test for each command that writes proves that no write from a Local project changes the Shared home, and a test for each reader (session report, recall, search, Instruction files, board, the Agent registry, the threads) proves that a session in a Shared project gets nothing from the Local home; the Booster Agent has the request for its notes; local checks pass.

- [x] The sync list (patterns over project keys, with picomatch) and the machine name in the machine settings, checked by `kalfa doctor`; `kalfa sync add` for the current project, and the line at a Local project's session start. The settings are `sync-list:` and `machine:`; without the second the name is the first label of the hostname. `kalfa sync` is a command of the Core, where `kalfa sync init` (Part 5) joins it. `add` also moves the project's Agent and its threads, and is the way out for a project that a list edited by hand names. A list on a machine that already has rules leaves the Personal layer in the Local home until the import of Part 5; the session start and `kalfa doctor` say so.
- [x] The Core places a layer in its home; the callers of `memoryHome` ask for a layer's home instead (PR #98). `src/core/memory/homes.ts` is the one file that names a home from the environment, and a test reads the sources for it. It gives the home of a key, the homes a session reads and the one it writes to, and the locks of both in their order.
- [x] Personal writes from a Local project (records, rules, deferred items) go to the Local home, and `--layer agent` from a folder that no Agent owns writes nothing to the Shared home. A layer that a session may only read says so itself, and the functions that write a home refuse it, so a new command cannot forget the check. `test/homes-boundary.test.ts` takes every command from the usage texts and fails on one that is in none of its tables.
- [x] The local personal rules load only in the Local projects, from the session report alone and never from a file, in all their forms: a skill there is a line that says when to read its procedure.
- [x] A registry per home. A Local project's session reads both, a Shared project's only the shared one; `kalfa doctor` checks booster's Project list against both and names a Local project only in a Local project.
- [x] A thread lies in the home of both its Agents, and `kalfa request new` refuses one that would cross, with the reason. A live thread with a Local Agent stops `kalfa sync add` until it has ended or the list shares both projects.
- [x] `kalfa memory promote <id>`: shows the text, then moves a record from the Local home to the shared one, under the locks of both homes, taken in one fixed order. It runs in a Local project or outside every repository, for a record of the local Personal layer or of that project, and `--yes` moves it. A move that stopped between its two commits is finished by the same command.
- [x] The place of booster's notes in a Project's layer, one file per note, and the command that names it to booster: `kalfa notes [<folder>… | --all] [--json]`. kalfa does not read them, so they are no part of the format number, and the check of a merged result in Part 5 leaves them out too. What booster changed without the lock is committed like a hand edit (`commitHandEdits` in `src/core/memory/home.ts`), which the sync needs before its merge.
- [x] The request to the Booster Agent: the notes go there, and booster offers to clone or add the repositories the registry names and its Project list does not have. A note has become a card of booster's board since this was decided, so the request also named what a card carries from other Projects. It is answered and done: booster's cards and topics lie one per file at the place that `kalfa notes` names, and booster offers those repositories. Its sort reads all Local projects in one run, so the previews of `kalfa sync init` and `kalfa sync add` name the cards and topics that would leave, for the Operator to look at first. A card that booster writes in the moment of `kalfa sync add --yes` can stay at the old place; kalfa names it, and a second run of the command takes it.

## 3. Safe writes and the format number

**Done when:** two processes that write to one home at the same time both succeed and lose nothing; a write in a home with an unfinished merge or with conflict markers is refused with the reason; a home with a newer format number is not fast-forwarded and is still readable; local checks pass.

- [x] A lock on the home (PR #94). `withHomeLock` holds it from the read of a file to its commit, not around `commitHome` alone, since a lock around the commit still lets the second writer put back what the first changed. The kernel ends it with the process; at 5 s a write fails with the reason.
- [x] `commitHome` refuses an unfinished merge or rebase and conflict markers, instead of committing them as hand edits. The refusal names the files and the way out, and the session start and `kalfa doctor` name them too. Only changed files are searched for markers, because a committed record can be about them.
- [x] The format number, in `format.yaml` at the root of the home, and a test that fails when a file format changes without it: records, Rule packs, Task Records, the registry, threads, deferred items. The test holds the formats against the snapshot of the current number and reads a home of every number there was. Nothing fast-forwards a home yet; the check that Part 5 asks first is there and tested on a fetched commit.

## 4. Task Records in the home

**Done when:** Task Records, Checkpoints and Active days live in their project's layer; every command and Module that read them in `.kalfa/` reads them there; a record holds no path of one machine that another has to follow; a migration moves the existing ones of each repository, proved on a copy first; a worktree sees the same Tasks as its main checkout; local checks pass.

- [x] Task Records and Checkpoints in the layer, the archive in `archive/` beside them. `src/core/task-store.ts` is the one place that knows where a repository's are: it reads a fact written down per main checkout (`task-places/` in the data folder), so a repository that has not moved goes on in `.kalfa/`. Every write goes through `changeRecord`, which holds the home's lock from the read to the commit, also for the old place. The time of the last change is the header's `updated`. A project is shared only after its move: `kalfa sync add`, and `kalfa sync init` on the first machine, refuse it before and name the command. The check of a merged result reads the new places, and Sections that two machines add to one record stop the sync.
- [x] A Section's machine, its commit and the count of commits that were not pushed, beside the closing time it has, and the line about them at session start. The count is of the commits that no remote branch known to the checkout has, which also answers for a detached HEAD, a branch with no remote branch and a repository without a remote; a checkout without a commit has the machine alone. The Handoff has the line, so `kalfa task show --handoff` and a Reset give it too.
- [x] The name of a host session gets its machine, in the Task Record (`starter`, `session`) and in the thread (the asking session, the taker, the request sessions). A session on another machine is never taken for one that ended. `isElsewhere` in `src/core/host-session.ts` is the one question. A nudge, the end of a thread and a Task's result for such a session start nothing and wait for nobody here, since the thread or the Task Record holds them; a worker whose result is for one stays open. `kalfa worker`, `kalfa orchestrator` and `kalfa request worker` refuse what it holds, until Part 6. A name without a machine is this machine's.
- [x] A part of an orchestrator's Task names its repository by project key, not by the folder of the checkout. A part that has the folder still reads.
- [x] Active days as one file per machine, in `active-days/` of the layer. A session start waits for the lock only a moment and else leaves the day to the next one.
- [x] The migration, `kalfa task migrate` with `--dry-run` and `--back`, proved on copies of every repository here with Task Records; it gives the existing names of sessions, in the records and in the request threads of the repository's Agent, the machine they ran on.
- [x] The migration run on the live repositories, one after the other (2026-12-14). Every Task Record, Checkpoint and Active day is in the home, and each command gave the same output before and after but for the places and the name of the machine. The backups stay, so `kalfa task migrate --back` still works in each of them.

## 5. Sync

A session start has to fetch before the rules are read, and a fetch takes about
2 s (Part 1). Two numbers follow from that.

**The limit is 4 s for the whole sync of a session start.** That is twice the
slowest fetch that was measured, so a slower network still gets through, and the
merge and the check of its result fit in: reading all 1,700 records and rules of
a home takes 0.3 to 0.5 s. It leaves more than half of the 10 s after which the
harness ends the hook. What is not done by then is left to the sync at the end of
the next turn, which runs in the background with no one waiting for it.

**No fetch when the last try was less than 2 minutes ago** (recommended).
Workers, request sessions and Resets start in the middle of work on the machine
in use, mostly soon after a turn whose end has synced, and several at once share
one fetch, so few of them wait. The wait stays where the fetch is worth it, at
the first session after the Operator comes from the other machine. The window is
that short because a change from there is missed only when the Operator has worked
on the other machine and is back within it, and the next sync brings that too. A
try that failed counts as well, so without a network not every start waits for
the limit; the report still names the last sync that succeeded.

Two other ways were weighed. A connection that ssh keeps open brings a fetch to
0.6 s, but the first one, the one on arrival, still takes 1.8 s. It leaves a
process behind that is logged in with the key, it can hang after the machine
slept or changed its network, and its socket path has a limit of 104 bytes on
macOS. It can be added later if the 2 s are felt. A fetch beside the start makes
nobody wait, but the report and the rules of that session are then the old ones
exactly on arrival, which is what the sync is for, and what comes late needs a
second way into the session.

**Done when:** on two homes and one remote, tests cover: changes to different files on both sides that merge; a record superseded on both sides, an id made twice, one Task Record with a Section from each side and one thread with a message from each side, which all stop the sync, leave the live files byte for byte as they were and are named at the session start; a repair that keeps both Sections and takes in what was written meanwhile; a clean merge whose result does not parse, which stops the same way; a remote that does not answer, a refused key, a remote that is not private, an interrupted push that the next sync completes, several turn ends at the same moment, a turn end that changed nothing and pushes nothing, and a remote with a newer format number, to which the live files do not move; a second session start within the window that does not fetch; with the Module off, no event reaches the remote; the session start stays within its limit in each case; local checks pass.

- [x] The Module (`modules/sync`), which a machine turns on in its settings. `kalfa sync init` turns it on and writes the sync list, the remote and the key. Without `--yes` it shows what would move, every personal record by id and summary, with what the secret scan says; `--copy-to` makes the Shared home as a copy to read. On the first machine the new home is made whole beside the old one, scanned, and put in place before the sync list names it and before the Local home loses anything, so a stop at any point leaves every session with its memory and the same command goes on. `kalfa sync` is a command of the Core that loads the Module's code only when one of its commands runs, so the hooks start as before.
- [x] The place in the Core that runs the sync before the rules are read. The Core asks a `HomeSync` (`src/core/home-sync.ts`) for it, whose code loads only on a machine that syncs; what it calls is `syncHome` in `modules/sync/sync.ts`: one function that takes a limit, the window of the last try and whether to push, and gives back what happened as data. It does not run for a subagent, nor after a compaction, whose session has read the home already.
- [x] Fetch, merge in a temporary worktree, parse the result, fast-forward under the lock. The merge runs with git's rename detection off, so an edit never lands in another file. The fast-forward runs inside `withHomeLock`, so it is synchronous and short; the fetch and the merge stay outside, and the sync compares the home's HEAD again once it has the lock. It moves to no commit that `newerFormat` refuses, and not at all while `commitHome` would refuse a write. Two things differ from what was planned. git's default strategy ignores the wish for no renames before git 2.50, so the merge names `recursive`. And kalfa puts the changed files in place itself, since git writes them where they lie and a read takes no lock.
- [x] The stop: what git cannot merge leaves the live files alone, and the worktree stays for the repair. `kalfa sync` shows both texts and finishes a repaired merge, once `git add` has named each file as joined, and `kalfa sync drop` starts again from both texts. The line at the session start and in `kalfa doctor` comes with the step for them below. No resolver.
- [x] The sync at session start, at Section close and Task close, at the end of each turn (a Core event `turn.end`, a Capability of the Adapter) and once after idle minutes (`idle-minutes` under `settings: sync:`, 10 when not given, 0 for none); one push for the writes of a turn. One sync at a time on a machine, held by a lock of its own, since a sync takes longer than a write waits for the home's. At the session start, the limit and the window from above; sessions that start together wait for the one fetch. The events start `kalfa sync background` in a process of its own, whose `sendWaiting` (`modules/sync/background.ts`) is where the machine's ref of Part 6 and the bundles of Part 7 join, each sent also while another is held up. That process also waits for the idle minutes, and any command that wrote to the Shared home makes sure that one does, since an interrupted turn raises no event. Work can keep it waiting for hours, so after a new build of kalfa it starts the new one for the send. The shim starts Node apart for `turn.end`, in a process group of its own and without the hook's output; that is plain bash, and only the `Stop` hook that raises the event is Claude Code's.
- [x] Its own key, no prompt, no hook, no signing; refuse a remote that is not private. kalfa makes no key and says how to. The tests have a stand-in for ssh and a web server on the machine, so that a real host refuses the read without a login and takes the key is proved only in Part 10.
- [x] A changed rule or skill reaches the session that synced it. Claude Code has read its rule files before its session start hook runs, and has listed its skills before that hook ends, so the files that kalfa writes there hold from the next session on. The report compares the Rule packs before and after the sync (`src/core/rules/news.ts`) and gives the text of what changed, the place of a changed skill, and the names of the rules that went. A sync in the background, `kalfa sync` and `kalfa away` write the files of the Personal layer too.
- [x] The sync line in the session report and in `kalfa doctor`: when the last sync came to its end, how many commits wait, and what stands in the way, or the files of a stop and the way to its repair. The Operator sees it in the summary, and a fault as a notice. Why nothing came in and why nothing went out are kept apart, since a session start fetches with success where a push is refused. The line does not give way to the harness's cap.
- [x] `kalfa away`, and the missing branches in the list of open Tasks. `away` syncs at once and names each open Task of a Shared project with commits or edits that are on this machine alone (`unfinishedTasks` in `src/core/task-branches.ts`); Part 7 sends those as bundles there. The session start and `kalfa task list` say of an open Task whose branch is not here whether it is on origin.
- [x] Export and import as a `git bundle`, with `kalfa sync export` and `kalfa sync import`, also on a machine without a remote.
- [x] Each push of the branch is scanned for secrets (the Operator, 2026-12-14), and so is an export. `scanOutgoing` (`modules/sync/outgoing.ts`) reads what the waiting commits add; a finding sends nothing of the branch, and its file, line and rule stand with the way out in the state of the sync, where the session start and `kalfa doctor` read them. Once the files are clean, `kalfa sync` makes one commit of those from the first finding on. It does so before it asks the remote, so an export goes on without a network, and it leaves the clean commits before that one as they are, since the remote can have taken them without an answer. The tests (`modules/sync/push-scan.slow.test.ts`) read every object of the remote, also after a `kalfa sync` that was killed at each step.

**A sync takes**, on a copy of a home with 2,000 files and a remote on the same
disk, 0.15 s with nothing new, 0.2 s with one commit to push, 0.26 s with one
that came in, and 0.7 s with a merge. Over ssh the 2 s of Part 1 for a fetch
come on top, and as much again for a push. With the Module off each hook takes
as long as in the build before, and the end of a turn 5 ms without Node; with it
on that is 11 to 15 ms, whatever the remote does. The secret scan adds 0.06 s to
the push of one commit and 0.5 s to one of 50, in the background where no one
waits. A session start that takes 1.3 s without the sync took 1.5 s with a
remote on the same disk, 3.6 s with one that answers after 2 s, and 5.6 s with
one that never answers: the 4 s of the limit on top. The first machine's
`kalfa sync init` took 4 s there with the scan of all it shares, the second
one's 1.2 s.

## 6. The machine in use, and work on the other one

**Done when:** with two machines in a test, each with a fake session host and one remote between them, the prompt the Operator types moves the mark at once, also with no remote, and a nudge, a worker's result, the first prompt of a worker and the continue word of a Reset do not; an open thread gets a request session on the machine in use only, also when both hosts run `kalfa request nudge`; a thread and a Task that a session on the other machine holds start nothing here until the Operator goes on with them; the session start names each other machine with its last sync and the workers in work there, and the Tasks that closed there; nothing is refused or blocked by the mark; local checks pass.

- [x] The machine's ref on the remote: its last sync, the time of the last prompt the Operator typed, and its worker, request and orchestrator sessions in work with their Tasks; replaced each time. `refs/kalfa/machines/<name>` holds `format.yaml` and `machine.yaml` (`modules/sync/machines.ts`), and `sendMachine` (`modules/sync/machine-ref.ts`) sends it, as the second part of `sendWaiting`; the folders of Part 7 go beside these files. The state counts for the home's format number, which is 5 from here on. In a home the refs are at `refs/remotes/kalfa/machines/` and what this machine sent last at `refs/kalfa/sent`, since a push and a fetch at one moment must not write one ref. `kalfa sync forget <name>` takes the ref of a machine that is gone off the remote.
- [x] The mark. The prompt hook notes the time of a prompt the Operator typed without starting Node, and the end of the turn sends it. What nobody typed is one pattern in `src/core/typed-prompt.ts`, which the build writes into the shim; it reads Claude Code's payload.
- [x] Request sessions start on the machine in use only: in the nudge of a new thread and in `kalfa request nudge`, which booster runs when it refreshes its view. Where another machine is known, a thread that was never nudged is due after one minute, so what waits starts soon after the mark moved. Only the nudge that asks a receiver to take a thread asks for the mark. A thread whose request session ended before it took it waits, when the mark is elsewhere by then, until the Operator types on that machine again or goes on with it here.
- [x] Going on here with what the other machine holds: `--here` on `kalfa worker`, `kalfa orchestrator` and `kalfa request worker` for the existing Task, and `kalfa request nudge <id> --here` for a thread (`modules/requests/elsewhere.ts`). Without it the command changes nothing and says what is known of the other side. The record or the thread then names the new session, and the session start on the other machine says so.
- [x] The lines at the session start: the other machines, their workers in work, the threads held there, and the Tasks of workers and orchestrators that closed there since the last session here. The first two are in `kalfa doctor` too, and `kalfa sync machines`, with `--json` for booster, names every machine, the one in use and the work on each without asking the remote.

**The mark costs** 0.5 ms for each prompt on a machine that syncs, and 5.5 ms for
one with a paste of 240 kB. On a machine without a sync list the shim took 32.7 ms
for a prompt before and after, and 27 commands and 6 hooks gave the same output on
a copy of a real home; only the number in `format.yaml` differs, from the next
write on.

## 7. Unfinished code

**Done when:** on two clones and one remote, tests prove that a Code bundle carries the branch's unpushed commits and its changed tracked files and leaves the checkout and its index unchanged; two worktrees with unfinished code give two bundles, and the end of a turn in one keeps the other's; untracked and ignored files are named and not sent; a secret finding stops the bundle; the ref is replaced, not added to; `kalfa pickup` applies a bundle in the Task's worktree and refuses a branch that went on and a worktree with changes of its own; the turn end with a bundle stays within a measured limit on the largest Shared project; local checks pass.

- [x] Choose the secret scanner and its options; it also serves Part 10. It is secretlint's rules as a library, with a few of kalfa's own for a value that only its name makes a secret (`modules/sync/secret-scan.ts`); the numbers are below.
- [x] The Code bundle of one checkout: the unpushed commits and a commit from a copy of the index; the names of the untracked files. `makeCodeBundle` writes it as a folder of two files, `code.bundle` and the manifest `bundle.yaml`; `readCodeBundle` reads the manifest alone, and `applyCodeBundle` puts the code on a worktree. The manifest has a schema number of its own and counts for the format number of the machine's ref. The same unfinished code gives the same commits, so the turn end can tell that nothing changed.
- [x] The bundles on the machine's ref, one per checkout with unfinished code; sent at the turn end and the idle run, for Shared projects only. One whose worktree is gone or whose work is pushed leaves the ref. The machine's ref has the manifests alone, in `bundles/<checkout>/`, and the code is in a ref for each checkout, `refs/kalfa/code/<machine>/<checkout>`, which only a pickup fetches. `lookAtCheckouts` (`modules/sync/look.ts`) makes the bundles of the checkouts where a turn ended and of those that had one, and `sendMachine` pushes both kinds of refs at once. `kalfa away` and `kalfa sync` look at every checkout of a Shared project. A bundle that was stopped holds up no other one; the reason is said on its own machine, and the others hear only that there is such code. The home's format number is 6 from here on.
- [x] The other machines' bundles at session start, and `kalfa pickup`, which makes the worktree as the start of a worker does. The session start, `kalfa doctor` and the lines on a Task whose branch is not here name the command (`modules/sync/code-words.ts`). `kalfa pickup` (`modules/sync/pickup.ts`) lists what there is, or takes the code of a Task or a branch. A checkout that the work left takes it back: a manifest says which code its work went on from (`from`), and what was there stays for 30 days under `refs/kalfa/kept/<branch>/<time>`, which `git stash apply` reads.
- [x] Measure the turn end with a bundle: below.

**The secret scanner** was chosen on 2026-12-13 from a set of made-up cases, 38
with a secret and 21 without, the 3,600 tracked files of eleven
repositories, and a text of 50 MB:

| | Secrets found | False alarms, made-up | False alarms, repositories | Small change | 50 MB | On each machine |
| --- | --- | --- | --- | --- | --- | --- |
| secretlint 14.1 (MIT) with kalfa's rules | 38 | 0 | 2 | 0.1 s | 0.4 s | nothing |
| secretlint 14.1 alone | 23 | 0 | not counted | as above | as above | nothing |
| gitleaks 8.30 (MIT) | 34 | 1 | 11 | 0.7 s | 5 s | a program of 22 MB |
| trufflehog 3.100 (AGPL) | 23 | 0 | not counted | 2.8 s | 4.5 s | a program of 38 MB |

kalfa's rules were written against these cases, so the first row flatters them. On
fresh made-up values they miss about one in twenty of 16 to 20 characters without
quotes, and fewer than one in a hundred of the longer ones. A finding that is
none is waived with `secretlint-disable-line` in a comment on its line.

**A turn's end with a bundle** keeps the session no longer than one without: its
process goes on alone. On a copy of the largest repository at hand, with 22,000
files, that process took 0.64 s with new code and 0.54 s with the same code as
before, and 0.44 s with nothing unfinished, with a remote on the same disk. A
bundle of 24 MB took 4.5 s there, again after each change of its code; over a
line of 10 Mbit/s it takes 20 s more, and the state of the machine goes out
before it. A session start took 0.36 s with three bundles waiting, 0.37 s when it
brought in ten more of 18 MB each, and the same with all thirteen. `kalfa pickup`
took 0.6 s for a small bundle and 1.4 s for one of 18 MB. Without a sync list
151 outputs in three folders and every hook time were those of the build before,
but for the help of the two commands and the number in `format.yaml`.

**A bundle takes** 0.5 s in a checkout of 32,000 files with a few edits and
commits, and 0.15 s in one of 700; with nothing unfinished it is 0.3 s and 0.1 s.
An ordinary one has 1 to 8 KB. In the one file that esbuild makes of kalfa today
the scanner adds about 15 ms to the start of every hook, also when it is loaded
only where it is used; with esbuild's `splitting` no difference was left. Part 5
turned that on: the build gives `dist/chunks/` beside the one file, and a hook
starts as fast as before. The entry file is replaced last, and the chunks of the
build before stay for an hour, for a process that started with it.

## 8. Records that belong to one machine

**Done when:** a record, Hub or rule can carry `machine:`; the session start names the machine and loads no rule and recalls no record of another one; search shows them last, with the name; the active personal records and rules that hold on one machine only carry the field; local checks pass.

- [x] The field in the record and Rule pack formats, the session start, recall and search. `src/core/memory/on-machine.ts` decides what holds here, and each reader asks it before it makes a view. `--machine <name>` and `--all-machines` set and clear the field: on `add` and `supersede` of a record, on `add` and `change` of a rule, and on `kalfa memory label`, which changes the field of a record in place. A machine without a name loads what names none, and while the settings cannot be read the files of the Personal layer stay as they are. `test/one-machine.test.ts` runs each reader on two machine names.
- [x] Label the existing personal records and rules. Only what is false on another machine has the label: its hardware, drivers, power and shell settings, installed programs and local paths. What names a version of a program holds wherever that program runs, so it has none. A build from before the field leaves a labelled file out, so from here on there is no plain way back to one.

## 9. A second platform: macOS

booster on macOS needs kalfa there: its sessions load kalfa's hooks, and its
views read kalfa's records. So this Part is ready for the go-live in Part 10. It
needs nothing of the other Parts and can run beside them.

The checks on macOS run on a Mac and not in CI, since GitHub's macOS runners
often came late or not at all. `npm run check:macos` is every one of them: the
types, all tests, the build, and the smoke on both Node versions and in the
environment of an app. It works on a copy of the tree with a HOME of its own, so
it is safe in the checkout that the machine runs kalfa from. A change made on the
Mac passes it before the merge. A change made on Linux merges on the Linux CI
alone, and the Mac checks it before kalfa is installed there: until then a fault
that only macOS has can be on main, but in no kalfa that a Mac runs.

**Done when:** the tests and the clean-state smoke pass on macOS in CI, with the system's own bash; every Module either works there or says why it does not.

- [x] A macOS job in CI, after a check that it costs nothing: `test-macos` runs the steps of the Linux job on a standard arm64 runner, which is free for a public repository (GitHub's runners reference, 2026-12-13), with `/bin` and `/usr/bin` first on PATH, so bash is the system's 3.2. Since 2026-12-18 these steps are a workflow of their own, `macos.yml`, which runs after each merge to main and each night. On 2026-12-22 `npm run check:macos` took its place.
- [x] The hook shim, the context probe and the status tap under bash 3.2, without `jq` where it is missing. bash 3.2 compares file times in whole seconds, so Node judges an event table the same way. Without `jq` Node starts on more events and no usage limits are saved; `kalfa doctor` says so.
- [x] The PATH of a hook. A harness that an app started, not a shell, has `/usr/bin:/bin:/usr/sbin:/sbin`, where no Node is, and every hook failed there. `kalfa install` records where Node is, and the hooks take that one when PATH has none. `kalfa link` says when `~/.local/bin` is not on PATH, which is so on a new Mac.
- [x] One file under two names: the temp folder is behind a symbolic link, and the file system ignores case. Paths from a session host, a link or a settings file are compared as files, in `src/core/same-path.ts`.
- [x] What booster needs of kalfa there, from the Booster Agent's list of 2026-12-13, each point checked with booster's own build on a macOS 26 arm64 runner: `kalfa` and Node on the PATH of the login shell; its reads with `--json`, with one document and nothing else on stdout, and `request nudge`, each in about a second or less against its limit of 10 s; the hooks in the sessions it starts; `booster` found as a script on PATH; folders named as on disk; the project key. One did not hold: for a repository that booster's Project list has by another name (another case, a symbolic link), a worker's folder got that name, which git then listed, and an orchestrator did not find its Task. `mainCheckout` now gives the name on disk. The smoke has a step that does what booster does, and `test-macos` runs it once more in the environment of a login shell that started with the PATH of an app.
- [x] Where the managed instruction file and the harness settings live on macOS. The user's files are in `~/.claude` as on Linux. The managed ones are in `/Library/Application Support/ClaudeCode/` instead of `/etc/claude-code/`; kalfa reads and writes neither.
- [x] The Modules. Each one works: proved on a macOS 26 arm64 runner with Herdr 0.9.5, Apple's git and Claude Code 2.1.346, whose session start ran kalfa's hook with the PATH of an app. Without booster a request thread is kept and says that nothing was nudged, and `kalfa worker` refuses with the reason. The Modules in other repositories hold rules and skills only and run nothing at install.

## 10. Live

**Done when:** the Operator has stopped a Task on the first machine in the middle of a Section and gone on with it on the second, and the other way round, with no copy by hand and with code that was not committed; a worker that was still in work on the machine they left was named on the other one, and its closed Task too; booster on the second machine has shown a main session, a worker and a request session there, and a note written on the first; a record written in a Local project is in no commit of the Shared home; a secret scan of the Shared home's whole history finds nothing.

- [ ] Build the Shared home on the first machine on a copy, and run the secret scanner of Part 7 over it.
- [ ] After the Operator's yes: the private repository and a deploy key per machine, created by the Operator; the import; the first push.
- [ ] The second machine: upgrade kalfa, keep its home as the Local home, clone the Shared home.
- [ ] booster on the second machine: a main session, a worker and a request session started there, and a note from the first machine. If the port or the notes are late, the sync goes live without this step, and the step follows when booster is ready.
- [ ] One week on both machines; then look at each stop of the sync and its repair, and decide whether one of them came often enough for a resolver.

`test/built/two-machines.story.ts` goes through such a change of machine before
it is live: two simulated machines, each with its own HOME, clones and a
stand-in for booster, share one bare repository, and every act is a process of
the built kalfa. A Task stops on one and goes on on the other and back, with a
remote that goes away, a secret in a Section and one Task Record written on both
sides in between; at the end every object of the remote is read. It takes one
minute, and CI runs it after the build (`npm run test:built`), in a pull request only when the change can reach the sync.
What it cannot show is a real host, a real harness and booster itself.

The steps were rehearsed on 2026-12-14 on a copy of a real home of 2,400 files,
with a remote on the same disk: 3 s for what `kalfa sync init` shows, 6 s for
the first machine with `--yes`, 2 s for the second, and 4 MB at the remote.
`kalfa install` has to follow on each, for the approvals of the new commands.
Two machines with one name are found at the first sync of the second. Sessions
that are open while the first machine starts go on.

## Order

Part 1 decided that the rest is built. Part 9 runs beside the other Parts,
because it is useful without the sync. Parts 2 and 3 come before anything syncs,
because they hold what must never go wrong: a Local project in the Shared home,
and a broken record in a commit. Parts 4 and 8 change file formats, so they come
before the first push, which fixes those formats for two machines. Part 6 needs
the names of machines from Part 4 and the remote and the turn end of Part 5, and
Part 7 needs the machine's ref of Part 6. Part 10 is last and the only one that
touches the remote for real.

booster's work is the Booster Agent's and runs beside this Plan. Its window on
macOS is wanted at the go-live, but the sync does not depend on it: until booster
is there, a session on that machine does its work itself, and until the notes
have moved they stay on the machine they were written on.

The syncs that booster starts by itself, their state on its screen and going on here
with one click have a Plan of their own: [the sync in booster](plan-sync-in-booster.md).
