---
title: "The planner: the work data in one core Module, and booster's cards and the deferred items as one Note"
description: "The steps of ADR 0006: core and optional Modules, the Module planner in place of plans, the Note with its JSON contract, booster as a consumer that writes through kalfa, and the move of the cards, topics and deferred items with none lost."
type: plan
status: proposed
topics: [tooling, memory]
---

[ADR 0006](adr/0006-planner-and-the-note.md) has the design and its reasons. This
Plan has the steps, their order over two repositories and two machines, and the
points that the Operator still decides.

**Done when:** the core Module `planner` and the Note are live on kalfa's main;
booster reads and writes Notes through kalfa only; the cards, topics and deferred
items are moved with equal counts before and after; a Note written in booster shows
in kalfa and one written in kalfa shows in booster, on both machines; and neither
program holds code for the old forms. Work found on the way that this line does not
need becomes a Note or a new Plan, not a new step.

## What I Understood

**The problem.** The Operator writes ideas into booster's inbox and has work put
off as deferred items in kalfa. Both are work for later, in two places, two forms
and two lists, and kalfa cannot read the first. The Operator wants one place, in
kalfa, which does not depend on booster; booster reads it and shows it as needed.
The rest of the work data belongs with it, as one part of kalfa that is always
there.

**Why this way.** The files of both kinds lie in the same layers of the same homes
already, so the place and the sync stay as they are; what is missing is one form
and one writer. One writer is possible now because kalfa reads the form and a
command takes about 0.15 s, which the board hides by drawing the change first. The
fields that only the board needs stay in the file, in a block that kalfa does not
read, so booster can go on changing its board without waiting for kalfa. The move
is the one dangerous step, since it touches the Operator's own words. So both
programs learn to read both forms first, the move shows what it will do, proves each
file by converting it back, and can be taken back until the very end.

## 1. The Operator's yes

Each point has a recommendation, which is what the ADR describes.

**Done when:** the Operator has answered each point below, the ADR and this page say
so, the ADR is `accepted` and this Plan `active`, and both are merged.

- [ ] **The five states**: `inbox`, `deferred`, `ready`, `done`, `dropped`. Recommended as they are. The alternative is no `dropped`, with the reason in a `done`; then a list of finished work also holds what was never made.
- [ ] **Who may defer.** booster's sort sets Later by itself today: it did so for 6 of the 7 cards that have the mark. Later becomes `deferred`, and an agent defers only on the Operator's word. Recommended: the sort stops doing it and leaves such a Note in the inbox; the 7 cards move as `deferred`, as they stand on the board now. The alternative is to let the sort defer what nobody gave a place, with less to look through in the inbox and the risk that an idea leaves it unseen.
- [ ] **A deferred item that is taken on.** Recommended: it becomes `done` and its result names the Plan or the Task, which is the record from then on. The alternative is that it stays open until that work is finished, which shows one piece of work twice.
- [ ] **A Note of no project stays on its machine.** Recommended, as today. The alternative is the Personal layer, which travels; an idea from a folder that nobody shared would travel with it. A Note that is true everywhere can be put into the Personal layer by name.
- [ ] **`ready` needs `--operator`, which an agent's shell refuses.** Recommended. It guards against a mistake and not against an agent that hides the command. A real wall would be a secret that only booster's window has, which is more to build and to lose.
- [ ] **What ends.** Recommended: `kalfa notes`, `kalfa defer` and `migrate --back` end with part 8, and the skill `/defer` stays. Commands have no short names by the Operator's decision on the CLI, and `defer` would be a second name for Notes in one state. The alternative is to keep it as `kalfa planner defer`, with the familiar `take` and `drop`.
- [x] **The names and the order with the new shape of the CLI** (ADR 0007, Task `docs-cli-shape`). Decided by the Operator on 2026-12-18: every command is `kalfa <module> <command>`, with no short form, so it is `kalfa planner note`; the step with the names is built first, then this Plan with the output form beside it, and the commands of `planner` get the new output last.

## 2. Core Modules, and planner in place of plans

This part changes no file of the Memory home.

**Done when:** in a scratch repository with no Module turned on, the session start counts the deferred items and the three skills are there; with `modules: [plans]` in the machine settings or in `kalfa.yaml` every command, hook and build works and one notice names `planner`; `kalfa module list` shows the kind of each Module; a `kind: core` in a folder of `module-dirs` is refused; local checks pass.

- [x] **kalfa: the two kinds.** `kind: core` in `module.yaml`, read by `src/core/module-source.ts`. A core Module is on in `isModuleOn`, in the Dispatcher, in the build and in the install, and `kalfa init` does not offer it. In a repository that does not ignore the files of a core Module the build leaves them out with a note, since nobody turned the Module on there.
- [x] **kalfa: the Module `planner`** with what `modules/plans/` holds now. A short list of names that are gone maps `plans` to `planner`; the CLI's Plan needs the same list for `requests`, which becomes `agents`, and whichever step comes first builds it. The Dispatcher at a session start, `kalfa doctor`, `kalfa build`, `kalfa install` and `kalfa module list` turn it into the notice.
- [x] **kalfa: the Plan, Task and Recap parts of the session report go to the Module**, with the continue word, the compaction handlers and the task list. The order of the report and what gives way to the harness's cap stay as they are; a test compares the report before and after. The Core's report takes these parts from the Module instead of a second handler giving them, because the room for the memory follows from their length and the Recap comes first. The count of the deferred items follows the report directly; before, its place was that of `plans` in the list.
- [x] **kalfa: the terms and the older ADRs.** `CONTEXT.md` gets Core Module, Optional Module and Planner. ADR 0001, 0002 and 0004 point to ADR 0006 where it changes them.
- [ ] **Operator: `plans` leaves the machine settings** of both machines, once this kalfa runs there, and the links to the three skills in `~/.claude/skills` go from `modules/plans/skills/` to `modules/planner/skills/`. Nothing breaks before that: `modules/plans/skills` stays as a link until then, and goes after it.

## 3. kalfa reads both forms and writes the new one

**Done when:** in a home with the number 6 `kalfa planner note list` shows the cards and the deferred items as Notes, every other command behaves as before and the installed booster works unchanged; in a home with 7 each command of the ADR's contract does what it says, and a test covers each refusal (a stale base, the Operator's fields, `ready`, a word of a Local project by its key, a move to the Shared home); two processes that write at once lose nothing; the same holds in the built kalfa; local checks and the sync tests pass.

- [ ] **kalfa: the number that is known and the number of the home** are two things in `src/core/memory/home-format.ts`. The first write raises an empty home only, and a machine's ref says which number its kalfa knows.
- [ ] **kalfa: the form of the Note and of the topic** in `src/core/planner/`, with the readers of the two card files and of the deferred item beside it. Times and the block `booster` go through unchanged; the tests have times with nine digits.
- [ ] **kalfa: `kalfa planner note`** with `add`, `change`, `list`, `show` and `apply`, the versions, and the JSON shapes in `src/cli/json.ts`. An `add` that is repeated with its id adds nothing.
- [ ] **kalfa: the rights.** `--operator` in the command, and the Module's refusal of it and of `apply` in an agent's shell.
- [ ] **kalfa: what read deferred items reads Notes**: `kalfa defer`, the line at the session start, the memory search, the check of a merge in the sync, the preview of `kalfa sync add`, and `kalfa doctor`, which names files in the old form in a home with 7.
- [ ] **kalfa: the skills.** `/defer` writes a Note in the state `deferred`, `/kalfa-status` shows the Notes by state, and both say what an agent may do alone.

## 4. The move as a command

**Done when:** on a copy of both homes of the machine in use, `kalfa planner note migrate` shows the counts and changes nothing, `--yes` gives equal ids, states, words and times, `--back` gives every file back byte for byte, a second `--yes` works after changes in between, and a run that is killed at any step is finished or taken back by the next one; with a machine that does not know the number, with a file that cannot be read and with one id twice it changes nothing and says why.

- [ ] **kalfa: `kalfa planner note migrate`**, with the dry run, the backup, the proof by converting back, the one commit and the count after it.
- [ ] **kalfa: what a taken item became** comes from the messages of the commits that took it, in both homes. For the 4 items of today they are in the Local home, from before the projects were shared.
- [ ] **kalfa: `--back`**, with the changed and the new Notes in the old form.
- [ ] **kalfa: the test of two machines** with a kalfa from before this Plan on the second one, through its upgrade and the join of both histories.

## 5. booster works with both

A request to the Booster Agent, with the contract in the ADR as its base. It can
start once the JSON shapes of part 3 are merged.

**Done when:** booster's tests run the board against a real kalfa in a place with the form 1 and in one with the form 2, with every action of the board in both; a write that fails or times out loses no text and adds no second Note; a change from outside shows on the board within a second or two; a card that an agent got before the move is not given again after it; booster's checks pass.

- [ ] **booster: read through `kalfa planner note list`.** The folders are watched only as a sign to ask again. A Note without words, one with an id that is a slug, one of the Personal layer and the state `dropped` all have a way to be drawn.
- [ ] **booster: write through `kalfa planner note apply`** where the form is 2. A change shows at once, a stale base is made again on the current Note, and a text waits in the state folder until kalfa has answered.
- [ ] **booster: its own block** with its schema number, and the asides and starts where they are now.
- [ ] **booster: `booster card`** shapes and links through kalfa, with the rights of an agent. What only the board knows (`wait`, the marks, the pull request) stays there. The sort follows the Operator's answer in part 1.

## 6. The releases, and the move

The order is fixed: each step works with everything that was installed before it.
Nothing here starts without the Operator's yes to that step.

**Done when:** both machines run the kalfa of parts 2 to 4 and the booster of part 5; the counts after the move equal those before it on the machine in use and on the other one; no card was given to an agent a second time.

- [ ] **The request on the cards that lost their topic is done** (booster, from the memory sync), so the move does not carry an open fault along.
- [ ] **Operator: kalfa on both machines**, then a sync on each, so each one's ref says that it knows the number.
- [ ] **Operator: booster on both machines**, with its core restarted.
- [ ] **Session with the Operator: the dry run on the live homes.** It counts again, since the 55 cards, 5 topics and 30 items of 2026-12-18 will have changed. The Operator looks at the list by id and title on their own screen.
- [ ] **Session with the Operator: the move** with `--yes`, while nobody uses the board and no sort runs. Then the count, and a look at the board.
- [ ] **Operator: the second machine syncs**, and `kalfa planner note list --everywhere --all` gives the same ids and states there.

## 7. The proof

**Done when:** each line below was seen live, and the Task Record names the ids.

- [ ] A Note that the Operator writes in booster shows in `kalfa planner note list`, and one that an agent adds in kalfa shows on the board.
- [ ] `/defer` gives a Note that stands among the deferred ones on the board, with its condition.
- [ ] An agent's try to set `ready` is refused; the Operator's move to Ready in booster starts the work once.
- [ ] A change on one machine shows on the other after a sync, and a Note of a Local project or of no project does not.

## 8. The end of the old forms

After a week or more of use, since `--back` ends here.

**Done when:** no code in kalfa or booster reads or writes a card file or a deferred item in the old form, `kalfa notes` and `kalfa defer` are gone, the rules for a second writer in the Memory home are gone, and both machines run these versions; local checks pass in both repositories.

- [ ] **booster: the old way of the form 1 goes**, and with it its own reading and writing of files in the homes.
- [ ] **kalfa: the old readers, `migrate`, `kalfa notes`, `kalfa defer` and the four rules of ADR 0004** for files that another program writes go. This kalfa is installed after that booster.
- [ ] **kalfa: the Task, Plan and Recap files go to `src/core/planner/`**, and their commands to `modules/planner/`. It moves files and changes nothing else, in one pull request, at a moment when no other branch works on them.
- [ ] **kalfa: the glossary.** `CONTEXT.md` gets Note, Words and Topic, and loses Deferred item.

## Order

Part 1 comes first, and the step of the CLI's Plan that gives the commands their
names comes before part 2. Part 2 and part 3 can go side by side in kalfa, but for the
handlers, which part 2 moves. Part 4 needs the form of part 3, and part 5 its JSON
shapes. Part 6 needs all of them, and part 8 the proof of part 7.
