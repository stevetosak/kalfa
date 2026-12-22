# kalfa

kalfa is a method and a toolset for working with coding agents across many
projects. It holds the workflow, the guardrails and the agent tooling once, and
each project turns on only the parts it uses. The name is the journeyman who
works under the master: the agent works, the operator decides.

## Language

### People

**Operator**:
The person who directs the agent, approves risky actions and owns every decision.
_Avoid_: user, owner, master

### Structure

**Core**:
The harness-neutral part of kalfa: the instruction fragments, the portable skills and the one CLI that holds all logic.
_Avoid_: base, kernel

**Adapter**:
The thin, per-harness part that translates one agent harness's hooks, files and features to and from the Core.
_Avoid_: plugin, driver, integration

**Harness**:
The agent program a session runs in, such as Claude Code, Codex, Cursor or Gemini CLI.
_Avoid_: agent (when the program is meant), client, tool

**Module**:
A package of skills, CLIs, rules, pinned third-party skills and overlays; it is a Core Module or an Optional Module. `kalfa setup modules` shows each Module of the Module folders, its kind and what turns it on.
_Avoid_: plugin, extension, pack

**Core Module**:
A Module that is always on, in every repository, and that no list names. Only the Module folder of the kalfa package holds one.
_Avoid_: built-in, default Module (an Optional Module that starts on), part

**Optional Module**:
A Module that a project turns on in its project file, or that the Operator turns on for every repository in the machine settings (`kalfa setup enable`).
_Avoid_: opt-in Module, add-on

**Default Module**:
An Optional Module that is on for every repository of a machine until the Operator turns it off there (`kalfa setup disable`, which the settings keep in `modules-off`): `agents`, `memory` and `sync`. The sync does nothing before `kalfa sync init`.
_Avoid_: core Module, recommended Module (one that is off, with an advice to turn it on)

**Planner**:
The Core Module `planner`, which holds the work data of every repository: Tasks with their Sections, Plans, the Recap and the deferred items.
_Avoid_: plans Module, tracker, ledger

**Project file**:
The committed `kalfa.yaml` at a repository's root that names the Optional Modules the project turns on.
_Avoid_: config, manifest

**Overlay**:
Text that kalfa appends to a third-party skill at build time, so the skill gets local rules without being edited in place.
_Avoid_: patch, fork

**Capability**:
A harness feature that a Module declares it needs, together with what the Module does when the harness lacks it.
_Avoid_: feature flag, requirement

**Audience**:
Who a command of kalfa is for: a person, an agent or a program. It decides what the help shows and who is told that a name is old, never who may run the command.
_Avoid_: role (a session has one), permission, visibility

### Events

**Core event**:
A harness-neutral moment in a session that Modules handle: `session.start`, `prompt.submit`, `command.before`, `tool.after`, `compact.before`, `compact.after`, `turn.end`, `section.close` or `task.close`. The end of a turn is for work that nobody waits for: its handlers run apart from the harness.
_Avoid_: hook (for the neutral event), trigger

**Dispatcher**:
The single entry point that receives a harness hook, turns it into a Core event and runs the handlers of the Core Modules and the enabled Optional ones.
_Avoid_: router, hook runner

### Work

**Task**:
One unit of work with one goal, closed when its Definition of Done holds.
_Avoid_: ticket, job, chunk

**Kind of work**:
What a Note or a Task may say of its work, so that the design before the build has a form that fits: small, screen, structure, direction or research. Work of which nobody said it has none.
_Avoid_: type, category, size

**Section**:
One logical step inside a Task, recorded when it closes, with the machine it closed on, the commit that was checked out and how many commits were not pushed.
_Avoid_: chunk, phase, step

**Task Record**:
The private file that holds one Task's Sections: what was done, findings with proof, decisions, the findings to keep and next steps, with the time the Task started, each Section closed and the Task closed. It is in its project's layer of the Memory home; in a repository that had Task Records before that, it stays in the git-ignored `.kalfa/` until `kalfa planner task migrate` moves them all. That of an orchestrator session, or of a worker whose work has no file of the repository as its result, has a name of its own instead of a branch's and names its session. An orchestrator's also lists the parts of its work; the state of a part is read from the part's own record.
_Avoid_: brief, notes, journal

**Handoff**:
A short view of a Task Record that a fresh session reads to continue the work.
_Avoid_: summary, context dump

**Checkpoint**:
The summary a harness wrote when it compacted a session that works on a Task, kept beside the Task Records; the newest one tells where the session stood.
_Avoid_: snapshot, save point

**Recap**:
Where the work of a repository stood, joined from its Plan, its last Task Record, the last Checkpoint and the commits since; a new session after some idle days starts with it.
_Avoid_: recap of a session (the harness's own `/recap`), status, summary

**Plan**:
A tracked list of the steps of a larger piece of work, with the state of each step.
_Avoid_: roadmap, backlog, todo

**Deferred item**:
Work the Operator has named but not taken on, with the condition that brings it back. It lives in the private deferred list of its Memory layer, not in the repository, and it is not a Memory record: it leaves the list when the Operator takes it on (it becomes a Plan or a Task) or drops it. A condition is only reported; it never starts the work.
_Avoid_: deferred record, backlog item, parked task

**Cleanup**:
The agent's reconciling of a closed Task Record into Long-term memory and the Rule packs, from the findings in its Sections' Remember parts, with the upkeep of a layer over its budget; kalfa gives its steps at Task close, and after it `kalfa planner task reconciled` marks the record reconciled. The records closed before the Cleanup existed had their findings sent to the inbox, so `kalfa memory migrate` marks them reconciled without one, once per repository. A closed record that missed its Cleanup is named at session start and taken in by the next Task close's Cleanup.
_Avoid_: consolidation, reflection, memory review, Memory candidate

**Remember part**:
The `**Remember:**` part of a Section: one bullet per finding the Cleanup takes into Long-term memory. The old part names Memory candidates and Lesson candidates are read as it.
_Avoid_: Keep part, Memory candidates, Lesson candidates

### Sessions

**Workspace**:
The Herdr workspace of one repository, labelled with the repository's folder name; its tabs hold the agent sessions and tools of that repository and of its worktrees.
_Avoid_: space, project window, session group

**Preset**:
A named, ordered list of tabs (agent tabs and command tabs) that a Workspace opens with; it is the Operator's own, kept in the machine settings.
_Avoid_: layout, template, profile

**Main checkout**:
The repository's first working folder, the one its worktrees point back to; it holds the private state of every worktree's Tasks.
_Avoid_: main worktree, primary clone

**Board**:
The list of every agent session in every Workspace, with its Task, state, context, idle time, cache state and Next.
_Avoid_: dashboard, overview

**Auto mode**:
A mode of a session that a session host (booster or Herdr) runs, in which the session resets itself at logical points past 100k tokens (a Section close where the work moves on, a Task close), after its turn ends; it never asks the Operator to compact.
_Avoid_: autonomous compaction (for the mode), smart compaction, autopilot

**Reset**:
A `/clear` at a logical point of a Task, after which the session goes on from the Task Record with a small context. In Auto mode the session host types it, without the Operator, and then the continue word that names the Task, so the session goes on by itself and asks at once what its Next needs from the Operator. The host types the `/clear` only at a moment when the session can take it, never over the Operator's unsent text; once the conversation goes on first, with a new prompt or a compaction, the Reset is dropped.
_Avoid_: compaction (a `/compact` is not a Reset), restart, handoff

**Line of work**:
The Task, and its repository, that a session of a session host worked on last, kept per host session so it outlives `/clear`; that of a session whose Task has a name and no branch (an orchestrator, some workers) stays on that Task. A continue word loads its Handoff wherever the session's folder is, and in a session without one it lists the lines of all sessions for the Operator to choose from.
_Avoid_: pointer, last task, context

### Agents

**Agent**:
A named owner of work: one repository, which is its Store, the live systems it owns and changes, and the sessions it runs (ADR 0005). Every repository in the session host's Project list has an Agent of its own, with the name of its Project in lower case; the Infra Agent is the one with live systems, and keeps its name.
_Avoid_: bot, persona, role, subagent (a harness's in-session helper)

**Store**:
The one repository of an Agent: the Agent works in it, and it holds the Agent's context, which is its instruction file, its Rule pack, its Plans and ADRs, and the Project layer of its key.
_Avoid_: context repo, home (the Memory home is another thing)

**Agent's layer**:
The Project layer of an Agent's Store. A session in the Store has it as its Project layer, and only one in a folder that no Agent owns sees it as a layer of its own: that of the Agent its session host names, with its rules in the session report. `--layer agent` writes to it there.
_Avoid_: Agent layer as a third kind of Memory layer (it is a Project layer)

**Agent registry**:
The private file in the Memory home that names each Agent, its Store and its live systems; each repository is the Store of exactly one Agent. With two homes each has its own, for the Agents of its projects. The Operator adds and removes an Agent (`kalfa agents add`, `kalfa agents remove`); a repository without one is the normal case.
_Avoid_: ownership map, project list (booster's list of repositories)

**Main session**:
The one session of an Agent that is the Operator's first interface to it: it starts in the Store, reports on the work that goes on, talks about what comes next, and stays free for the Operator. It does little work itself (what it knows, a little research on the matter at hand, memory and rules, the upkeep of Tasks and requests) and gives everything else to a worker session, whatever its kind, and work with several parts to an orchestrator session. The only thing another session types into it is the result of work it started (a worker's, an orchestrator's, the end of a request), as a prompt of its own once the session is free, which starts a short turn: it reads the record of a closed Task, checks its proof once at most, tells the Operator and asks before a step they have not approved. Each request thread has its own request session. Its session host starts it when the Operator opens the Agent and keeps it live until the Operator closes it. A session with no role that the Operator opened in an Agent's repository works the same way; where the session host starts no workers, the session does the work itself.
_Avoid_: entrypoint, coordinator, lead session, orchestrator (a session of its own)

**Orchestrator session**:
A session (role `orchestrator`) that holds together one piece of work of the Operator's with several parts, in several repositories or in several workers of one repository that depend on each other. It belongs to the Agent where the work began, and its record is a Task Record there that lists the parts: the Tasks of its workers and its request threads. The main session, or one with no role, starts it with the goal and the finish line (`kalfa agents orchestrator`), in the main checkout; it finds its Task by its line of work, starts the workers of its own repository, sends a request to each other Agent, gets their results as prompts, tests the whole against the finish line, reports and closes. It asks the Operator in its own session. Work that one worker can do has none, and a request that spans several repositories stays with its request session.
_Avoid_: coordinator, lead session, main session (the Operator's way in), request session (one side of one thread)

**Request session**:
A session kalfa starts through the session host for one side of one request thread, in the Agent's Store, when a nudge finds no live session on the thread for that side; the thread records it. As the receiver it takes the thread, does a small request itself and gives a larger one to a worker session; as the asker it answers a question or checks an answer. It closes once the thread is done or dropped and its turn has ended.
_Avoid_: thread session, receiver session (it may serve the asker)

**Worker session**:
A session an Agent's other session starts to do one Task. Where the result is a file of the Agent's repository it works in a worktree of its own, on the Task's branch; where it is none (research, a diagnosis, a live step) it has a name and no branch, and works in the main checkout, where it changes no file. It works for a request thread (its request session starts it, and the Task close notes the result in the thread and nudges the thread's own session), or for the Operator's own work (the main session, or one with no role, starts it for all but a little work, several side by side for separate pieces; an orchestrator session starts it for a part of its work), and the starting session gets the result as a prompt. Its Task Record names the thread or the starting session. A choice that is the Operator's, as in a design or a plan, it talks through with them in its own session. It closes once its Done when holds and its turn has ended; the session host shows it as finished, with its proof, until the Operator has seen the result. A worker starts no workers.
_Avoid_: subagent, child session

**Request**:
A thread from one Agent to another, in the Memory home that holds both (none goes between a Shared and a Local project), with a status (open, taken, question, answered, done, dropped) and its messages in order, among them the receiver's notes of each step of its work; the thread is the record, and the session host's prompt that names it is only a nudge.
_Avoid_: brief (what a request's first message holds), message, ticket

**Nudge**:
The one-line prompt that names a request thread, typed through the session host into a session of the other side: a live session on the thread for that side (the asking session or the one that took it, then its request session), else a new request session started with the nudge; never a session the Operator talks to, also not when that one sent or took the request. It carries nothing the thread does not hold; the session start lists what a lost nudge missed.
_Avoid_: notification, message, delivery (the take is the proof of delivery)

**Waiting result**:
What the closed Task of a worker or an orchestrator, or the end of a request thread, leaves for the session that started the work, where the Operator talks to it, or for the Agent's main session when that one no longer lives. It comes once, as a prompt of its own that the session host types once the session is free; a prompt of the Operator's before it brings the result as background, and the late one then starts no turn. It is kept by the session host's id of the session, so a `/clear` loses none. Of one that no session took as a prompt the session host is told in one line, so the Operator learns that it waits from a notice and a mark on the Agent, and the next prompt brings it.
_Avoid_: notification (the host's notice only tells of it), message, wake (a handler's own request for the next event)

**Hop**:
One request in a chain of requests: a request that a session makes while it works on a taken thread is one hop further than that thread. The fourth request of a chain waits for the Operator's release; questions and answers inside one thread are no hops, and each request of an orchestrator is the first of its chain.
_Avoid_: round, bounce, a message that crosses to the other Agent

### Memory

**Short-term memory**:
The detailed memory of a project's recent work: the Task Records and Checkpoints of its open Tasks, and of each closed Task whose Plan is still open, that an open Task names, or that closed only a few Active days ago. The agent cleans it up into Long-term memory; only then can a record leave it, and leaving moves the record and its Checkpoints to the archive of the project's layer, where search still finds it.
_Avoid_: working memory, session memory, journal

**Active day**:
A day with a commit or a session start in a repository, on any of the Operator's machines; the age of a closed Task counts in these, so idle days do not age it.
_Avoid_: working day, business day

**Long-term memory**:
The reconciled, lasting memory of the agent: Memory records in the Memory home, linked to each other, that the agent retrieves as the work needs them, not all at once.
_Avoid_: standing memory, recall memory, archive, knowledge base

**Hub**:
A Memory record that maps one subject: a short text and the links to the records of that subject.
_Avoid_: index, topic, map of content

**Root Hub**:
The top Hub of a Memory layer: a short map of the layer, with links to its subject Hubs, that loads at every session start. Its id is `root`; after a supersede, the record at the end of the chain takes its place.
_Avoid_: index, home page, MEMORY.md

**Memory layer**:
One of the two private scopes in the Memory home, each with its Long-term memory and its private Rule pack: the Personal layer and the Project layer.
_Avoid_: memory file, context

**Personal layer**:
The Operator's private layer that applies in every project: what the agent knows about the Operator and the work in general, and the rules that hold everywhere.
_Avoid_: global memory, user memory

**Project layer**:
The private layer of one repository: its decisions, environment facts and rules. It is kept outside the repository, in the Memory home, and every work tree and clone of the repository shares it. booster keeps the notes of the project in it (`kalfa notes`), which kalfa carries and does not read.
_Avoid_: local memory, repo notes

**Memory home**:
The one private place, with its own history, that holds the Personal layer and every Project layer. It is never inside a project repository. It carries one format number for all its files, so an older kalfa can tell that it must be upgraded. A machine with a sync list has two of them, a Shared home and a Local home (ADR 0004).
_Avoid_: memory store, memory dir

**Shared home**:
The Memory home that the Operator's machines have in common (ADR 0004): the Personal layer, the layers of the Shared projects with their Task Records, their Agents in the Agent registry, and the Requests between those Agents. Nothing from a Local project is written to it, but for a record that the Operator lets go there (`kalfa memory promote`). The sync Module carries it through one branch of a private remote: a session start takes in what the other machines sent, and the end of a turn sends what it wrote; `kalfa sync now` does both at once.
_Avoid_: remote memory, synced memory, cloud memory

**Local home**:
The Memory home whose content never leaves its machine (ADR 0004): every layer that is not in the Shared home, with a Personal layer, an Agent registry and the Requests between its Agents, and the notes of booster that belong to no repository. A session in a Shared project reads nothing of it.
_Avoid_: private home, offline memory

**Shared project**:
A project that the Operator's sync list matches (ADR 0004); its Project layer is in the Shared home, where `kalfa sync add` moves it.
_Avoid_: synced project, listed project, remote project

**Local project**:
A project that the sync list does not match (ADR 0004); its Project layer is in the Local home of each machine that works on it. Its sessions read both Personal layers and write to that of the Local home. A session outside any repository counts as one.
_Avoid_: private project, unlisted project, excluded project

**Machine in use**:
The machine where the Operator typed last (ADR 0004); a prompt the session host types for kalfa does not count. Only there does a new Request get its request session. It is a mark and not a lock: work on every other machine goes on. Each machine tells the others when that was, with its last sync and its sessions in work; `kalfa sync machines` shows it.
_Avoid_: active machine, primary machine, owner, lock

**Code bundle**:
The unfinished code of one checkout of a Shared project (ADR 0004), its commits that are not pushed and its changed tracked files, that kalfa sends to the Shared home's remote so another machine can go on with the work. It names the untracked files and does not hold them, and a secret in it stops it. The end of a turn sends it, the session start of another machine names it, and `kalfa sync pickup` puts it on a worktree there, or on the checkout that the work once left.
_Avoid_: snapshot (a Checkpoint is not code), WIP branch, stash

**Memory record**:
One piece of Long-term memory in one file, of one type: a fact (how something is), a decision (what was chosen and why), an open item (left open on purpose) or a Hub. It links to related records, has a status and the date it was last confirmed; a newer record can supersede it, and a closed one stays searchable. Its layer is its scope. One that holds on one machine only names it (`machine:`, ADR 0004): no session on another machine recalls it, and search there shows it last.
_Avoid_: memory entry, note, memory file

### Instructions

**Rule pack**:
A set of rules in harness-neutral files, each loaded at every session start, only when the agent touches a matching file, or as a skill when the work fits it. A Module's Rule pack is generic and public; a Memory layer's Rule pack is private and lives in the Memory home, where `kalfa rules` writes it. A rule of a Memory layer can name the one machine it loads on.
_Avoid_: domain memory, guidelines, rule records

**Instruction file**:
A harness file that kalfa writes from a Rule pack, so the harness loads its rules natively: always, or for matching paths. For Claude Code it is a file under `.claude/rules/` of the repository or of the user's home.
_Avoid_: rules file, CLAUDE.md, memory file

**Lesson**:
A rule that came from a fault, with a link to the Memory record that holds the proof of that fault.
_Avoid_: learning, takeaway
