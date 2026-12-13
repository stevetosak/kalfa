---
title: "An Agent per repository: the main session as the way in, and an orchestrator for work with several parts"
description: "The amendments of 2026-12-12 to ADR 0005 in steps: booster starts a main session when its Agent is opened, each result of work it started comes to a free main session as a prompt, the app practices move to the Personal layer, the registry gets one Agent per repository, and an orchestrator session holds one change in kalfa and booster together."
type: plan
status: active
topics: [agents, tooling]
---

[ADR 0005](adr/0005-agents.md) was amended on 2026-12-12, after the first days
with the three Agents of the [Plan for Agents](plan-agents.md). This Plan builds
the amendments in kalfa, booster and the Agent registry.

**Done when:** each repository in booster's Project list has an Agent of its own
and no Agent has two, the Work Agent is gone and its store archived; another
session types into a main session only the result of work it started, and only
when that session is free; one real change in kalfa and booster together has
gone from one prompt of the Operator through an orchestrator to merged commits
in both repositories, while the main session stayed free; and kalfa no longer
holds code for an Agent with several repositories. Work found on the way that
this line does not need becomes a Memory record or a new Plan, not a new step.

## What I Understood

**The problem.** The Operator talks to an Agent's main session, and two things
stood in the way. An Agent over several repositories does not say what the work
is about, and its main session plans a repository without that repository's
records, Plans and Tasks, since a session loads the layer of the folder it runs
in. The Operator said of it: "each agent being responsible for multiple repos is
not a good paradigm". And the main session was not always free, although it is
the one place to start new work: a worker's result was typed into it as a prompt
and took the next turn, and work over several repositories had no session to
hold it together but this one.

**Why this way.** The request threads already carry work between Agents, so one
Agent per repository needs no new mechanism, only another registry. What the
common owner of the apps was for, the practices they share, goes to the Personal
layer, which every session loads. A main session is free whatever the work does,
because no work runs in it: a result only starts a short turn there once the
session is free (since 2026-12-13, part 2), and one that no session took waits
for the Operator's next prompt, with a desktop notice before that. The work that
needs someone to act on each result gets a session of its own, the orchestrator,
and only that work, since one worker in one repository needs none. The
orchestrator is built last because it needs the rest: a change in kalfa and
booster together is work over two Agents only when booster has its own.

## 1. A main session starts when its Agent is opened

Today booster's keeper starts a main session for each Agent with a store, and
reads the registry again every five minutes. Within five minutes of the registry
edit it would start a session that nobody asked for in each new Agent's
repository, eight of them on 2026-12-12. So this part is installed before part
5; it is the one hard order of this Plan.

**Done when:** in the installed booster, an Agent with no main session gets one when the Operator opens it, and only then; a main session that ended by itself starts again; a restart of the core brings back exactly the main sessions that were live, also one that had no turn yet; one the Operator closed stays closed until they open it again; booster's checks pass.

- [x] **booster: an opened Agent starts its main session.** A click on the head of an Agent with no main session in the Agents tree, or its row in Switch Project, starts one in the main checkout of its store and shows it; the head of such an Agent says that none runs.
- [x] **booster: the keeper keeps only what was opened.** It starts no main session for an Agent that has had none. A main session with no turn yet has no transcript to resume, so after a core restart it starts as a new one. The README and `docs/design.md` say how main sessions live now, and that an Agent has one Project. It is merged together with the step above or after it, never before, since without that step an Agent would have no way to a main session.
- [x] **Operator: booster is installed and its core restarted**, at a moment when no worker is in a turn. Check: `booster list -json` lists the same main sessions as before, and the core's log shows no start for another Agent. Done on 2026-12-13 with booster PR #53, and both checks held.

## 2. Results wait for the Operator's prompt

Two facts of the code shaped this part. A wake marker (`src/core/wake.ts`), which
makes the prompt hook run, has the harness's session id in its name. A closing
worker does not know that id, only the host's, and `/clear` changes it. And
`deliver()` in `modules/requests/nudge.ts` typed into the session that asked,
also when that was a main session.

Orchestrator, request and worker sessions still get typed prompts. booster's
rule that a typed prompt waits while the Operator's unsent text stands in the
input (booster PR #51) therefore stays useful and is no part of this Plan.

**Done when:** neither the close of a worker nor a question, an answer or the end of a request starts a turn in a session the Operator talks to; its next prompt brings each waiting result as background, once, also after a `/clear` or a Reset and when the session that started the work has ended; a request session gets its prompts as before; the tests cover each case with a fake host, and one worker's result has reached a main session this way in a scratch repository; local checks pass.

Changed on 2026-12-13, at the Operator's choice and after all steps below: a
worker's result waited unseen until they asked for it, so it is typed into the
session again, as a prompt of its own that booster holds until the session is
free. The end of a request and an orchestrator's result followed the same day.
Of the line above, the close of a worker and the end of a request now do start a
turn there. The rest stands: no question, no answer and no other nudge is typed.
The file of the result stays the one record of it, and it still comes once, also
when the Operator writes before the queued prompt. The steps below say what was
built first. [ADR 0005](adr/0005-agents.md) has the reasons and the price.

- [x] **kalfa: a waiting result has a place and a key.** It is kept by the host's session id, as the line of work is (`src/core/line-of-work.ts`), or by the Agent when that session has ended, and the shim runs the prompt hook when one waits for its session. The handler gives the result as background with the prompt, or at the session start when that comes first, and then takes it away. The text says to answer the prompt first, and then to check the proof with read-only commands and tell the Operator. Built as one file per result (`src/core/waiting-results.ts`, `modules/requests/results.ts`). Only a prompt brings it: a session start before a second `/clear` would lose it, so the start only tells the Operator that results wait.
- [x] **kalfa: a worker's close leaves its result there.** `reportResult` (`modules/requests/worker.ts`) types nothing into a main session or one with no role. When the session that started the worker has ended, the result waits for the Agent's main session, or for the next one that starts. A result that waits counts as reported, so the worker still closes its own session. Whether the session has ended is decided when a prompt comes, so one that ends after the close loses no result.
- [x] **kalfa: a request of a main session goes on without it.** `deliver()` passes over an asking session the Operator talks to and nudges or starts the request session of the asking side, which answers the questions and checks the answer. The end of the thread, done or dropped, waits for the main session as a result does. A main session that took a thread for the Operator is passed over in the same way.
- [x] **kalfa: the texts say so.** The session start of a main session, the worker and the request skills, and the Module's description no longer promise a prompt with the result.

## 3. The Operator learns of a waiting result

booster reads kalfa's Tasks only when a client asks for them, so a notice that
comes with no window open needs kalfa to tell booster at the close. booster's
side comes first, since kalfa calls it.

**Done when:** a worker that closes its Task while the Operator looks at another Agent, or has no window open, leaves a desktop notice that names the Task and whether its Done when holds; the notice outlives the worker's session; the Agent carries a mark; both go once the Operator has opened the session that the result waits for; proven live with the installed booster.

- [x] **booster: a notice for a waiting result, and the mark.** A command takes the session a result waits for and one line of text. Today `internal/attention` keeps one notice per session and withdraws it when that session ends, so this notice belongs to the session the result waits for, or to the Agent when none lives. A click on it opens the Agent's main session. The mark stands on the Agent's head in the Agents tree. Built as `booster result` (booster PR #54); its README says when the notice and the mark go.
- [x] **kalfa: a result that waits tells booster.** The Agent host (`src/core/agent-host.ts`) gets the call; an older booster without the command is no failure of the close. The call stands where each result is left (`leaveFor` in `modules/requests/results.ts`), so the end of a request thread makes it too. booster takes the mark away at the next prompt, also when a result did not fit in it; that prompt's own line says then that more wait.
- [x] **Operator: booster is installed and its core restarted**, as in part 1. Done on 2026-12-13 with booster PR #54; only the main sessions that had been open started again. The Operator saw the notices of two real worker closes the same day; the mark, and that both go once the session is opened, are not confirmed here yet.

## 4. The app practices in the Personal layer

The apps load the practices they share from the Work store's layer until part 5,
and from then on only their own layer and the Personal one. So the move comes
before the registry edit. It changes no repository: the main session does it, in
the Memory home.

**Done when:** no active record or rule of the Work store's layer holds a practice that an app still needs; a fresh session in two apps has those practices from the Personal layer, the ones for matching files once it touches such a file; a fresh session in kalfa loads none of those that hold only for some work; the Personal layer is inside its budget.

- [x] **Main session: the records move.** A practice of every app becomes a Personal record. A supersede stays in one layer, so a move is a new record with a new id, and the old one closes with a pointer to it. What holds for one app goes to that app's layer.
- [x] **Main session: the rules move.** A rule that holds for every repository is always loaded. One that holds only for some work (a database, a front end, a page) becomes a rule for matching files or a skill, which load only there (ADR 0003). What the store's instruction file says for every app goes the same way. Became three rules for matching files, one skill for a new app, and a sentence on apps in the git flow rule.
- [x] **Main session: the proof** in two apps and in kalfa, each from a fresh session, as the Done when line says.

## 5. The registry

The registry is one private file in the Memory home (`agents.yaml`), written by
hand. Its edit needs the Operator's yes, and parts 1 and 4 done. Until then the
Kalfa Agent owns booster, so its workers do the booster steps; afterwards those
steps are requests to the Booster Agent.

**The way back.** The old file stays beside the new one as a copy until the Work
store is archived. When a check below fails and the cause is not fixed at once,
the copy goes back in place: kalfa reads the file at each session start and
booster's keeper at its next read, so nothing else has to be undone but the
`kalfa build` of each repository, which runs again. The records of the Work
store are closed with pointers and not deleted. The archive comes last for this
reason.

**Done when:** `kalfa agent list` shows one repository for each Agent and no problem, and `kalfa doctor` says that each Project of booster has an owner; a fresh session in booster, in symbiosis and in an app names its own Agent and loads the Personal layer and that repository's layer only; booster started no session because of the edit, and an opened new Agent gets its main session; the Work store is archived.

- [x] **Main session: nothing is under way that the edit would cut.** No live thread from or to the Work Agent, and none to the Kalfa Agent about booster or symbiosis (`kalfa request list`); no session of the Work Agent but its main session, and no worker of the Kalfa Agent in booster or symbiosis (`booster list -json`). What is live ends first. Done on 2026-12-13, as were the other ticked steps of this part.
- [x] **Main session, with the Operator's yes: the edit.** Copy the old file, then write the new Agents in one edit: each has its repository as its store and no other, with the name of its Project in lower case, and `infra` stays as it is. The comment at the top of the file, which gives a new repository to Work, changes too. The Work Agent leaves the registry and its store leaves booster's Project list, since `kalfa doctor` reports a Project with no owner. The Operator closes the Work main session.
- [x] **Main session: the checks after it.** `kalfa agent list` and `kalfa doctor` as in the Done when line; `kalfa build` in each repository, which removes the rules it wrote there for the old owner; then, more than five minutes after the edit, `booster list -json` with no new session; a fresh session in booster, in symbiosis and in an app; one new Agent opened from the Agents tree.
- [ ] **Main session: the records follow.** The records on booster and symbiosis in kalfa's layer move to their own layers, as in part 4, and the Personal records that name the first three Agents are superseded. The Personal records are done. Three records on booster are still in kalfa's layer, because the index of booster's layer is over its limit.
- [x] **Operator: the Work store's repository is archived** on GitHub, after all checks hold.

## 6. The role orchestrator in booster

**Done when:** `booster new` takes the role `orchestrator`; such a session keeps its Agent and role over a core restart; the Agents tree shows it under its Agent with the workers it started and a way to the threads it sent, and in amber when it waits for the Operator; booster's checks pass, and it is installed.

- [x] **booster: the role.** One more value in the role list (`internal/kalfa/agent.go`), with its place in the order of an Agent's sessions, and kept in the saved session list. Built with the view in booster PR #56.
- [x] **booster: the view.** The orchestrator stands in the Agents tree over the workers it started, as a request thread stands over its own. How the threads it sent show is settled in this step, since a thread stands today only under the Agent that received it. Settled: each live thread it sent is one small line under it that leads to the thread, which stays under its receiver.
- [x] **Operator: booster is installed and its core restarted**, as in part 1. Done on 2026-12-13 at 16:57 with booster PR #56.

## 7. The orchestrator in kalfa

**Done when:** in scratch repositories with a test registry, a main session starts an orchestrator with a goal and a finish line and ends its turn; the orchestrator starts a worker in its own repository and sends a request to another Agent, gets both results as prompts, and its Task Record lists both parts with the state read from them; after a Reset it goes on from that record; it closes its Task, the result comes to the main session, and its session closes; a main session, a request session and a worker keep their ways of working; local checks pass.

The steps are built, and one run of the built command line with a stand-in booster went from the start to the close. The booster that knows the role is installed since 2026-12-13 (part 6), so orchestrators can start. On the same day one ran with live sessions in scratch repositories: the main session started it and ended its turn, it got the answer to its request as a prompt, its Task Record listed the thread, and its result came to the idle main session, after which its own session closed. Of the line above, its own worker and the go-on after a Reset are still open.

- [x] **kalfa: the role and its text.** `orchestrator` in `ROLES` (`src/core/agents.ts`), and its own lines at the session start: what it starts, what it never does itself, where it asks the Operator. No result waits for it, since it gets its results as prompts (part 2). A main session's start does not name the orchestrator yet, because its booster may refuse the role; the worker skill does, and says what to do then.
- [x] **kalfa: the parts in the Task Record.** One new field lists the Tasks of its workers and its request threads. `kalfa worker` and `kalfa request new` add to it when an orchestrator runs them, and the Handoff and `kalfa task show --json` give each part with the state read from its own record. Built as `parts:` (`src/core/task-record.ts`, read in `src/modules/parts.ts`). A part whose record cannot be read is named with the reason.
- [x] **kalfa: the command that starts an orchestrator.** It is for a session the Operator talks to: it takes the goal and the Done when line, starts the Task with its starter, and starts the session through the Agent host. A Task is named by its branch today, and an orchestrator changes no file itself, so its Task needs a name without one. The close reports and ends the session as a worker's does. Built as `kalfa orchestrator --name` (`modules/requests/orchestrator.ts`). The session finds its Task by its line of work and not by the branch (`src/core/own-task.ts`), so two orchestrators can share the main checkout; the Task Record and kalfa's JSON name that session (`session`), since booster's view starts from the Task. When booster refuses the start, the Task stays and the same command runs again.
- [x] **kalfa: the skills.** The worker skill says when work gets an orchestrator and when a worker is enough; the orchestrator's way of working stands in a skill of its own (the order of the parts, a follow-up as a reply in its thread and not as a new request, the test of the whole against the finish line); the request skill names it as an asker.

## 8. The proof

**Done when:** the change is merged in both repositories, its orchestrator has tested the whole against its finish line, reported and closed, the main session stayed free all along, and the step below names the commits.

- [ ] **Operator and main session: one real change in kalfa and booster together.** The Operator names the change and prompts Kalfa's main session once. The orchestrator gives kalfa's part to a worker and booster's part to the Booster Agent as a request, tests both together and closes. Watched on the way: no turn in the main session but the Operator's own, at least one other prompt answered there while the work ran, and the notice of the result. The first step of part 9 changes what booster reads from kalfa, so it can be this change.

## 9. The cleanup in kalfa

**Done when:** the registry refuses an Agent with several repositories, `kalfa build` writes no Agent's Rule pack into another repository, and `kalfa worker` runs without `--repo`; booster reads the new form of `kalfa agent list --json`; ADR 0005 says that its amendments are built; local checks pass.

- [x] **booster, then kalfa: one repository in the registry.** The `repositories` of an Agent leave the schema and the JSON output. booster reads that output (`internal/kalfa/types.go`), so it accepts both forms first. Built in kalfa on 2026-12-13: an Agent owns its store and nothing else (`src/core/agents.ts`), and a registry that still has the key is refused with a message that names the Agent and says what to do. `agents.yaml` keeps schema 1, since a file without the key reads as before. The JSON output has schema 2, in every document: a booster that knows only 1 then refuses the output, where with 1 it would show each Agent with no repository and say nothing. So the new booster is installed before this kalfa goes live. booster's part, which accepts both forms and both numbers, is booster PR #57.
- [x] **kalfa: one layer, one Rule pack.** The layer of the store between the Personal layer and the repository's own goes, and so do the rules `kalfa build` writes for an Agent beside the repository's own; `--layer agent` stays for a session in a folder that no Agent owns. Built on 2026-12-13, as were the two steps below. Only a session in such a folder has a layer from elsewhere (`hostedLayer` in `src/core/memory/session-layers.ts`), with its rules in the session report. The next build in a repository removes the files an earlier one wrote there for an Agent's pack, since it still records them.
- [x] **kalfa: `kalfa worker` and `kalfa request worker` without `--repo`.** The repository is the one of the session's Agent. A session that loaded the skills before still gives the option for some days: with the key of that repository the command runs and says that the option is not needed, and with another one it is refused, so no work starts in the wrong repository.
- [x] **kalfa: the ADR and the terms.** What this changes in ADR 0005 says what is built, and `CONTEXT.md` loses what was only for the first model.

## Order

The parts stand in the order they are built, and the steps of a part follow each
other unless the table says more.

| Part | Waits for | Can run beside |
|---|---|---|
| 1. Opened main sessions | nothing | 2, 4 |
| 2. Results wait | nothing | 1, 4 |
| 3. The notice | 1 for its booster step, since both change the Agent's head in the tree; 2 for its kalfa step | 4 |
| 4. App practices | nothing | 1, 2, 3 |
| 5. The registry | **1, installed by the Operator**, and 4; no booster step under way | 7 |
| 6. The role in booster | 5 by choice, as the first work of the Booster Agent; it needs only 1 | 7 |
| 7. The role in kalfa | 2 | 5 and 6; its proof in scratch repositories needs 6 installed |
| 8. The proof | 3, 5, 6 and 7 | nothing |
| 9. The cleanup | the archive in 5, since the way back needs the old form of the registry; its first step may be the change of 8 | nothing |

The hard order is part 1 before part 5, since the registry edit starts sessions
nobody asked for when it is broken. Part 4 comes before part 5 so that no app is
without its practices in between. The other waits only save a conflict or a
second proof. One install of booster may serve parts 1 and 3 together when both
are merged.
