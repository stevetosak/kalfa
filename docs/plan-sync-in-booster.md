---
title: "The sync in booster: it starts by itself, shows its state, and a Task goes on here with one click"
description: "booster starts the memory syncs of kalfa by events and a timer, shows whether this machine is in step and why not, and goes on with the work of another machine in one click; kalfa stays the one sync engine and gives booster the commands for it."
type: plan
status: active
topics: [agents, tooling]
---

The [memory sync](plan-memory-sync.md) carries the memory, the open Tasks and the
unfinished code between the Operator's machines, and
[ADR 0004](adr/0004-memory-on-more-than-one-machine.md) has its design. After this
Plan nobody has to think of it: booster starts the syncs, says when a person has to
act, and brings the work of the other machine here.

## What I Understood

**The problem.** The Operator changes machines at any time and wants the work to be
there already: "The syncs should be native to booster so i dont have to worry about
not being synced when i switch to my other machine, at any time." Today a sync
follows the work of an agent. A machine that wakes with its sessions open starts
none, so it asks the remote for nothing, and the end of a turn asks only when
something waits here or the last try failed. A sync that is blocked is told at the
next session start, which may be hours away. And going on with a Task of the other
machine takes several commands, in the right order.

**Why this way.** More syncs alone do not help a machine whose sync is blocked, so
the state has to be seen as well, with its reason and the way out. booster can do
both, since its core runs also when no session starts, and it has the screen. The
sync itself stays in kalfa, which knows the homes, the merge and the secret scan.
So kalfa gives commands with one answer that a program can read, and booster
decides when they run and what the Operator sees.

## The statements

A run of the sync → the state of this machine → what booster shows → whether the
Operator has to act.

1. A run receives and sends. It always asks the remote, also when nothing waits here.
2. A run never finishes what waits for a person: a repaired merge, or the commits that are joined after a secret was taken out. Only `kalfa sync now` does.
3. `kalfa sync run --json [--code] [--limit <seconds>]` is one run and gives the state after it. `kalfa sync state --json` gives the same document from this machine's own files, without the network. Both are for a program, and both end with 0 whenever they give a document, also for a blocked state.
4. The state is one of [in-step, waiting, offline, blocked].
   - in-step: the last run came to its end, and nothing waits here.
   - waiting: something waits here, and the next run sends it.
   - offline: the remote did not answer or did not take it, and the next run tries again by itself.
   - blocked: a person has to act.
5. A blocked state has a block, and its kind is one of [old-kalfa, merge, secret, file, remote, name, settings, other]. A reader takes a kind it does not know as other.
   - old-kalfa: the Shared home has a newer format than this kalfa knows.
   - merge: two texts have to be joined.
   - secret: the scan found something in what waits.
   - file: a file here cannot be read.
   - remote: the remote is not private, or it refuses the key.
   - name: two machines have one name.
   - settings: the settings or the Shared home are not right.
   - other: all else.
6. A block says its reason in one line (`reason`), when it began (`since`), and what a person does about it where the reason does not say so (`way-out`). For merge, file and secret it names the `files`.
   - It is the same block, with the same `since`, while its kind and its files stay the same. Another kind or other files are a new block.
   - A run that did not reach the remote proves nothing about a block, so the state stays blocked.
   - An old-kalfa block ends as soon as a kalfa that knows the format runs, also without the network.
7. The document also says whether another process is at a sync now (`busy`), when the last sync came to its end (`synced`), when the last one was tried (`tried`), when something was last taken in (`taken`), and how many commits wait (`waiting`). After a run it has the paths that changed here (`changed`) and the commits that went out (`sent`). On a machine that does not sync it says that alone (`syncs: false`).
   - It lists the checkouts here whose unfinished code cannot go to the other machines (`code-held`), each with its reason, in a list that is empty when there is none. This changes no state: the memory can be in step while such code stays.
   - A run without `--limit` that finds another sync at work returns at once, with `busy` and the last document.
   - A run with `--limit` waits for that one inside the limit and then does its own work, so the run before sleep still sends the code. When the limit ends first, it says `busy`.
8. The document also names the other machines whose kalfa is too old for the Shared home (`old-kalfa-on`), in a list that is empty when there is none. `kalfa sync machines --json` says the same of each machine, with `"old-kalfa": true`.
9. With `--code` a run also looks for unfinished code in every checkout of the Shared projects here, so code that was edited by hand goes too. The memory goes first and the code after it, so a short limit loses the code and not the memory.
10. Continue here goes on with an open Task whose session or code is on another machine. `kalfa agents continue --json` lists these Tasks. `kalfa agents continue <task> --json` goes on with one in a single step: the code comes, the Task moves to this machine, and a session here works on it. The click is the Operator's yes, and the Task's result goes to the Agent's main session here.
11. A Task comes back to the session that held it here before, when that one is still open and idle in its worktree: it gets the newer code and a prompt to read the new Sections. While it is at work the step is refused. Without such a session a new one starts.
12. The list says what the Operator should know before the click: the machine, when it was last heard of, whether a session was in work there then, the branch, the commits and changed files that come, how many files git does not track stay behind, and why code did not go out when it did not.
13. A refusal is a document too, `{refused: {reason, message}}`, with its reason from a closed list. Nothing is left half done: the same command finishes a step that was stopped.
14. The session that lost its Task is marked as moved. Its machine learns it with the next sync, and `kalfa planner task list --json` says which session here it was and on which machine the Task is now.

## The steps

The design has the Operator's yes. The steps of kalfa and those of booster are built
side by side, booster against a stand-in for the commands until kalfa's main has
them. booster's steps are a request to its Agent. Work found on the way that the line
below does not need becomes a Note or a new Plan, not a new step.

**Done when:** the Operator stops a Task on one machine, opens the other one and goes on with one click in booster, in both directions, with no sync command typed; a blocked sync shows its reason in booster in less than one minute after wake; both are proved on two real machines, with an old kalfa, a session that stayed open and a closed lid; the Operator picked the pictures of the sync's screen before its build and said yes to the result; all pull requests are merged in kalfa and booster with their checks green.

- [x] **1. kalfa: a run of the sync for a program.** `kalfa sync run` and `kalfa sync state` give the document of statements 3 to 8; `kalfa sync machines` names an old kalfa. Tests reach each state and kind of block.
- [x] **2. kalfa: a Task that is not here starts one sync.** A command that names it takes in what the others sent, in 4 s at most, and looks again. When nothing came in, its error says why.
- [ ] **3. booster: the syncs start by themselves.** At the core's start, wake, window focus, network return and card changes, and every 2 minutes while the window is open. A failed one runs again after a short wait.
- [ ] **4. booster: the state on the screen.** The island shows in step, syncing, offline or blocked with its reason. A notification comes once per block; "Update kalfa" is one click. The Operator picks from pictures first.
- [ ] **5. Continue here.** One click in booster brings the code and the Task of the other machine, and a session here goes on with it. The Operator picks from pictures first.
  - [ ] kalfa: `kalfa agents continue`, proved in both directions with two simulated machines.
  - [ ] booster: the list, the click, and the mark on a session whose Task moved.
- [ ] **6. Nothing stays behind at sleep.** What waits goes out before the machine sleeps, and so does code that was edited by hand, with no turn of an agent.
  - [x] kalfa: `--code` and `--limit`, which holds also with a remote that hangs.
  - [ ] booster: the signal before sleep on Linux and macOS, and a run that holds the sleep until it ends.
- [ ] **7. The proof on two real machines.** First two simulated machines, then an install on each real one and the Done when line above. Each install and each step on a machine in use has the Operator's yes.

## The Operator's decisions

- **A timer.** booster syncs every 2 minutes while its window is open, beside the events of step 3. The memory sync was decided to have no timer. That changes for booster only: kalfa still has none, and the limits of a session start stay.
- **One click updates kalfa.** booster says that kalfa is too old, and the Operator chooses the moment.
- **One click for Continue here.** No Task goes on elsewhere by itself.

Rejected:

- Syncs at events alone, because a window that stays open and in focus raises none and misses what the other machine sent.
- An update of kalfa by itself, because kalfa would be built again under open sessions.
- A Continue here by itself, because two machines would work on one Task, with sessions nobody asked for.
- A second sync engine in booster, because the remote, the key, the conflicts and the boundary between projects would all be built twice (ADR 0004).

## The limits that stay

- A file that git does not track does not travel, because it can hold a secret. booster shows how many stay behind.
- The conversation of a session does not travel. The work goes on from the Task Record and the code.
- What a machine could not send before it went offline waits there until it is online again.
