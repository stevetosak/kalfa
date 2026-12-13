---
title: "Memory on more than one machine: a Task stops on one machine and goes on on another"
description: "The Personal layer, the listed Project layers with their Task Records, the Agent registry and the request threads sync through a private git remote, for one machine in use at a time; every other layer stays in a Local home that has no remote."
type: plan
status: proposed
topics: [agents, tooling]
---

[ADR 0004](adr/0004-memory-on-more-than-one-machine.md) holds the design and its
reasons; it is a draft. Memory, the open Task Records and the request threads
exist on one machine only, so work that stops in the middle of a Task cannot go
on on another machine. After this Plan both machines have the same memory, the
same open Tasks and the same threads for the projects on the sync list, and
nothing of any other project leaves the machine it is on.

## What I Understood

**The problem.** The Operator wants the way of working not to depend on one
machine: work stops on one and goes on on the other with its context. So the open
Task Records matter more than the Long-term memory, and the code has to go with
them, since a Task stopped in the middle has edits that were not committed. The
Operator works on one machine at a time. What can still go on on the other one is
a worker, an orchestrator or a request session.

**Why this way.** Git was chosen over an export command because a manual step
gets forgotten, over a server because the Memory home already is a git
repository, and over one host that is always on because that host has to be paid
for and all work stops with it. Two homes were chosen over one with an ignore
list because a push carries history, and the old history stays out of the remote
for the same reason. A conflict stops the sync and is repaired by the agent with
the Operator: with one machine in use it should be rare, and a resolver for each
case would be work, and a risk, for something nobody has seen yet.

The Plan waits for the Operator's go. Two other Plans change the same ground and
come before Part 2 here. The [memory revision](plan-memory-revision.md) still has
three project layers to move in its Part 5; the Personal, the kalfa and the
infrastructure layers are done. [An Agent per
repository](plan-agent-per-repository.md) still takes a layer out of
`src/core/memory/session-layers.ts` in its Part 9, where Part 2 here places the
homes.

## 1. Settle the design

**Done when:** the open points of ADR 0004 are decided with the Operator and the Booster Agent has the requests that follow from them, a write through a deploy key to a private test repository has worked, and ADR 0004 is accepted or rejected.

- [ ] Decide the open points of ADR 0004: the sync as a Module, booster's own data, booster's window on macOS.
- [ ] After that: the requests to the Booster Agent for what the last two need. None is sent before.
- [x] ~~Read the second machine's layer counts.~~ Skipped: the design holds whatever its home contains, because that home becomes the Local home.
- [ ] After the Operator's yes: a private test repository and a deploy key with write access, created by the Operator; push, fetch, a forced push of a machine's ref and a refused push to another repository; then delete both.
- [ ] Measure a fetch and a push with that key, and set the session start's limit from it.
- [ ] Accept ADR 0004; its terms in `CONTEXT.md` lose the word proposed as their parts are built.

## 2. Two homes

**Done when:** with a sync list, every read and write of a layer, a registry and a thread goes to the home ADR 0004 names, and without one nothing changes; a test for each command that writes proves that no write from a Local project changes the Shared home, and a test for each reader (session report, recall, search, Instruction files, board, the Agent registry, the threads) proves that a session in a Shared project gets nothing from the Local home; local checks pass.

- [ ] The sync list (patterns over project keys, with picomatch) and the machine name in the machine settings, checked by `kalfa doctor`; `kalfa sync add` for the current project, and the line at a Local project's session start.
- [ ] The Core places a layer in its home; the callers of `memoryHome` ask for a layer's home instead.
- [ ] Personal writes from a Local project (records, rules, deferred items) go to the Local home, and `--layer agent` from a folder that no Agent owns writes nothing to the Shared home.
- [ ] The local personal rules load only in the Local projects.
- [ ] A registry per home. A Local project's session reads both, a Shared project's only the shared one; `kalfa doctor` checks booster's Project list against both and names a Local project only in a Local project.
- [ ] A thread lies in the home of both its Agents, and `kalfa request new` refuses one that would cross, with the reason.
- [ ] `kalfa memory promote <id>`: shows the text, then moves a record from the Local home to the shared one.

## 3. Safe writes and the format number

**Done when:** two processes that write to one home at the same time both succeed and lose nothing; a write in a home with an unfinished merge or with conflict markers is refused with the reason; a home with a newer format number is not fast-forwarded and is still readable; local checks pass.

- [ ] A lock around `commitHome`, which a crashed process cannot hold for ever. Parallel workers need it today already, so this step can come before the rest of the Plan.
- [ ] `commitHome` refuses an unfinished merge or rebase and conflict markers, instead of committing them as hand edits.
- [ ] The format number, and a test that fails when a file format changes without it: records, Rule packs, Task Records, the registry, threads, deferred items.

## 4. Task Records in the home

**Done when:** Task Records, Checkpoints and Active days live in their project's layer; every command and Module that read them in `.kalfa/` reads them there; a record holds no path of one machine that another has to follow; a migration moves the existing ones of each repository, proved on a copy first; a worktree sees the same Tasks as its main checkout; local checks pass.

- [ ] Task Records and Checkpoints in the layer, open and archived ones together.
- [ ] A Section's machine, its commit and the count of commits that were not pushed, beside the closing time it has, and the line about them at session start.
- [ ] The name of a host session gets its machine, in the Task Record (`starter`, `session`) and in the thread (the asking session, the taker, the request sessions). A session on another machine is never taken for one that ended.
- [ ] A part of an orchestrator's Task names its repository by project key, not by the folder of the checkout.
- [ ] Active days as one file per machine.
- [ ] The migration, with `--dry-run`; it gives the existing names of sessions the machine they ran on.

## 5. Sync

**Done when:** on two homes and one remote, tests cover: changes to different files on both sides that merge; a record superseded on both sides, an id made twice, one Task Record with a Section from each side and one thread with a message from each side, which all stop the sync, leave the live files byte for byte as they were and are named at the session start; a repair that keeps both Sections and takes in what was written meanwhile; a clean merge whose result does not parse, which stops the same way; a remote that does not answer, a refused key, a remote that is not private, an interrupted push that the next sync completes, several turn ends at the same moment, and a turn end that changed nothing and pushes nothing; the session start stays within its limit in each case; local checks pass.

- [ ] Fetch, merge in a temporary worktree, parse the result, fast-forward under the lock. The merge runs with git's rename detection off, so an edit never lands in another file.
- [ ] The stop: what git cannot merge leaves the live files alone, and the worktree stays for the repair. `kalfa sync` shows both texts and finishes a repaired merge. No resolver.
- [ ] The sync at session start, at Section close and Task close, at the end of each turn (a Core event `turn.end`, a Capability of the Adapter) and once after idle minutes; one push for the writes of a turn, and one sync at a time on a machine.
- [ ] Its own key, no prompt, no hook, no signing; refuse a remote that is not private.
- [ ] A changed rule or skill reaches the session that synced it.
- [ ] The sync line in the session report and in `kalfa doctor`.
- [ ] `kalfa away`, and the missing branches in the list of open Tasks.
- [ ] Export and import as a `git bundle`.

## 6. The machine in use, and work on the other one

**Done when:** with two machines in a test, each with a fake session host and one remote between them, the prompt the Operator types moves the mark at once, also with no remote, and a nudge, a worker's result, the first prompt of a worker and the continue word of a Reset do not; an open thread gets a request session on the machine in use only, also when both hosts run `kalfa request nudge`; a thread and a Task that a session on the other machine holds start nothing here until the Operator goes on with them; the session start names each other machine with its last sync and the workers in work there, and the Tasks that closed there; nothing is refused or blocked by the mark; local checks pass.

- [ ] The machine's ref on the remote: its last sync, the time of the last prompt the Operator typed, and its worker, request and orchestrator sessions in work with their Tasks; replaced each time.
- [ ] The mark. The prompt hook notes the time of a prompt the Operator typed without starting Node, and the end of the turn sends it.
- [ ] Request sessions start on the machine in use only: in the nudge of a new thread and in `kalfa request nudge`, which booster runs when it refreshes its view.
- [ ] Going on here with what the other machine holds: `kalfa worker` and `kalfa orchestrator` on the existing Task, a request session on the taken thread. The record then names the new session, and the session start on the other machine says so.
- [ ] The lines at the session start: the other machines, their workers in work, the threads held there, and the Tasks of workers and orchestrators that closed there since the last session here.

## 7. Unfinished code

**Done when:** on two clones and one remote, tests prove that a Code bundle carries the branch's unpushed commits and its changed tracked files and leaves the checkout and its index unchanged; two worktrees with unfinished code give two bundles, and the end of a turn in one keeps the other's; untracked and ignored files are named and not sent; a secret finding stops the bundle; the ref is replaced, not added to; `kalfa pickup` applies a bundle in the Task's worktree and refuses a branch that went on and a worktree with changes of its own; the turn end with a bundle stays within a measured limit on the largest Shared project; local checks pass.

- [ ] Choose the secret scanner and its options; it also serves Part 10.
- [ ] The Code bundle of one checkout: the unpushed commits and a commit from a copy of the index; the names of the untracked files.
- [ ] The bundles on the machine's ref, one per checkout with unfinished code; sent at the turn end and the idle run, for Shared projects only. One whose worktree is gone or whose work is pushed leaves the ref.
- [ ] The other machines' bundles at session start, and `kalfa pickup`, which makes the worktree as the start of a worker does (`src/core/worktree.ts`).
- [ ] Measure the turn end with a bundle.

## 8. Records that belong to one machine

**Done when:** a record, Hub or rule can carry `machine:`; the session start names the machine and loads no rule and recalls no record of another one; search shows them last, with the name; the active personal records and rules that hold on one machine only carry the field; local checks pass.

- [ ] The field in the record and Rule pack formats, the session start, recall and search.
- [ ] Label the existing personal records and rules.

## 9. A second platform: macOS

**Done when:** the tests and the clean-state smoke pass on macOS in CI, with the system's own bash; every Module either works there or says why it does not.

- [ ] A macOS job in CI, after a check that it costs nothing.
- [ ] The hook shim, the context probe and the status tap under bash 3.2, without `jq` where it is missing.
- [ ] Where the managed instruction file and the harness settings live on macOS.
- [ ] The Modules: herdr, meter, guardrails, requests with no booster on the machine, and those in other repositories.

## 10. Live

**Done when:** the Operator has stopped a Task on the first machine in the middle of a Section and gone on with it on the second, and the other way round, with no copy by hand and with code that was not committed; a worker that was still in work on the machine they left was named on the other one, and its closed Task too; a record written in a Local project is in no commit of the Shared home; a secret scan of the Shared home's whole history finds nothing.

- [ ] Build the Shared home on the first machine on a copy, and run the secret scanner of Part 7 over it.
- [ ] After the Operator's yes: the private repository and a deploy key per machine, created by the Operator; the import; the first push.
- [ ] The second machine: upgrade kalfa, keep its home as the Local home, clone the Shared home.
- [ ] One week on both machines; then look at each stop of the sync and its repair, and decide whether one of them came often enough for a resolver.

## Order

Part 1 decides whether the rest is built. Parts 2 and 3 come before anything
syncs, because they hold what must never go wrong: a Local project in the Shared
home, and a broken record in a commit. Parts 4 and 8 change file formats, so they
come before the first push, which fixes those formats for two machines. Part 6
needs the names of machines from Part 4 and the remote and the turn end of Part
5, and Part 7 needs the machine's ref of Part 6. Part 9 can run beside Parts 4 to
8. Part 10 is last and the only one that touches the remote for real. It does not
wait for booster's part of the open points: without booster's data the notes stay
on their machine, and without booster on macOS a session there does its work
itself.
