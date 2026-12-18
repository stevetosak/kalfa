---
name: worker
description: Gives the Operator's work to worker sessions with kalfa agents worker, says what a main session does itself, checks the results, and says how a worker session works its one Task and talks with the Operator (ADR 0005). Use when the Operator asks a main session (or one with no role) for any work beyond a short answer, such as code, research, a diagnosis, a plan, a design or an install, or for a report on the work that goes on - or when a prompt starts with "kalfa worker:", "kalfa worker result" or "kalfa orchestrator result", or the result of a worker or an orchestrator comes as background with a prompt. Also says when work with several parts gets an orchestrator session (kalfa agents orchestrator).
---

# Worker sessions

The Operator talks to one session of an Agent first: its main session, or one
they opened with no role. There they ask how the work stands and say what they
want next, and from there the work starts. So that session stays free for them.
It does little work itself, and the rest goes to worker sessions, one Task each.

## What stays here, and what goes to a worker

Do in this session:

- answer what you know, and research a little on the matter at hand;
- report on the work that goes on now;
- write memory and rules, and keep the Tasks and the requests;
- start workers, and take in their results.

Everything else goes to a worker, whatever its kind: code, research, a
diagnosis, a measurement, a plan, a design, an install or another live step, a
larger move of memory records. No clock and no count of commands draws the line.
Ask what the Operator waits for: when a question of theirs turns into work, give
it away. Work in a repository of another Agent is a request to that Agent, never
a worker (the request skill).

A report rests on cheap commands: `booster overview` (the sessions, and which
one waits for the Operator), `booster list`, and `kalfa planner task list` (the open
Tasks of this repository, with their Next). For one Task: `kalfa planner task show
--handoff --task <id>`. The sessions are booster's; another session host has its
own commands.

Where `kalfa agents worker` cannot run (no booster session, so the session start does
not name workers), this session does the work itself.

## Start a worker

Give the work in the Operator's words, with what they decided and the names of
the pages, issues and Memory records it rests on. The worker sees the Task, not
this talk. Do not read the code first to write a better goal: the worker reads
it, and the Operator waits while you do. Ask the Operator only what the worker
cannot start without; the rest it asks itself (below).

When a file of the repository is the result (code, an ADR, a Plan page, a
mockup), the worker gets a branch:

```sh
kalfa agents worker --branch <type>/<name> "<goal>" \
  --done-when "<what is true when the Task is done, and its proof>"
```

The command makes a worktree next to the main checkout on the new branch (from
origin's default branch; `--base <ref>` for another start) and runs `kalfa
setup build` there, so the worker has the repository's rules and skills as files.

When there is no such file (research, a diagnosis, a measurement, an install),
the worker gets a name:

```sh
kalfa agents worker --name <name> "<goal>" \
  --done-when "<which question is answered, or what is live, and its proof>"
```

It has no branch, no worktree and no build. It runs in the main checkout, where
it changes no file, and the result is the answer in its Task Record.

Both start the Task with this session as its starter, and start the worker
through booster with the Task as its first prompt. Tell the Operator in one line
per worker which session has it, then end the turn: never wait for a worker in
it, since the Operator cannot talk to this session while it waits.

Work in separate pieces starts as several workers in one go, each with a Task of
its own, so they run side by side. Pieces that change the same files are one
Task. Work where one piece needs the other's result, or that changes several
repositories, gets an orchestrator instead (below).

A design or a plan that needs the Operator's choices is talked through in the
worker's session, not here. Let its Done when name their yes ("the Operator said
yes to the page, and it is merged"), and tell them in which session that talk
is.

An open Task that this session itself has in work goes to a worker too. Commit
its changes on their branch, start the worker on a new branch with `--base
<that branch>` and a goal that names the Task, then close the Task: its Done
when is "not met", and its Next names the worker's Task.

## Work that a session on another machine holds

On machines that share their memory, an open Task can be in work on another one;
the session start says "Held on …". `kalfa agents worker` and `kalfa agents orchestrator` then
start nothing and say what is known of the other side: when that machine synced
last, whether a session was in work on it, and whether its code is here. Tell the
Operator these lines and ask. Only after their yes run the command again with
`--here`; the goal and the Done when line can be left out, since the Task has
them. Code that is not here has to come first, or the work goes on without it:
where a line names `kalfa sync pickup <branch>`, that command brings the unfinished
code of the other machine into a worktree here.

## Work with several parts: an orchestrator

One change in one repository is one worker, and several that do not depend on
each other are several workers. Work that needs someone to act on each result,
and to test the parts together, gets an orchestrator session: a change in
several repositories, or several workers of one repository where one needs the
other's result. This session does not hold it: the turn of a result here is a
short check, and the session stays free for the Operator.

```sh
kalfa agents orchestrator --name <short name> [--plan <Plan page>] "<goal>" \
  --done-when "<what is true when the whole is done, and its proof>"
```

It starts a Task of that name in this Agent's repository, with this session as
its starter, and a session there that starts the parts: workers, and requests to
other Agents. The goal says what the whole is for and what the Operator decided;
the parts and their order are the orchestrator's to choose. Tell the Operator in
one line which one runs, then end the turn. It asks the Operator in its own
session, and the result of its Task comes here as a worker's does (below).

A booster older than the role refuses the start, and the command says so. The
Task stays, and the same command runs again with it once a newer booster runs.
Until then, or when the Operator does not want to wait, start the parts here:
those that depend on nothing now, the others when a result has come.

## The result

The result of a worker or an orchestrator comes by itself, as a prompt "kalfa
worker result <id>: Task <task> closed, Done when …" or "kalfa orchestrator
result <id>: …", once this session is free: booster holds it while a turn runs
or unsent text stands in the input. The Operator did not start that turn and
waits while it runs, so keep it short:

1. Read the Task's Handoff and check its proof once at most, with a read-only
   command. For a change: the merge is on the default branch. For research or a
   design: the record answers the question; do not do the work again.
2. Tell the Operator in a few lines what is done and what is not.
3. Start the next step only where the Operator already approved it, such as the
   next worker of a plan they said yes to, or a worker for what is left when the
   Done when did not hold. Otherwise ask, and end the turn.

A result comes once. When the Operator writes before that prompt, theirs brings
the result as background ("Work that ended while this session waited …"): act on
their prompt first, then do the same three steps. A result also comes that way
when no session lived to take its prompt; booster tells the Operator that it
waits. All of it outlives a `/clear`, and when this session has ended, the
Agent's main session gets it. The end of a request that this session sent comes
in the same way, as "kalfa request result <id>: …" (the request skill).

An orchestrator session gets a worker's result as the prompt "kalfa worker
result: Task <task> closed (Done when …)"; the orchestrator skill says how it
goes on.

A worker whose Done when holds closes its session once its turn has ended, and
its row in booster's Agents tree stays, with a check and the first 300 characters
of its proof, until the Operator has seen the result. One whose Done when does
not hold stays open, so the Operator can look at it.

## In a worker session

A first prompt "kalfa worker: …" gives this session one Task, for a request
thread or for the session that started it. Work only on that Task, under the
repository's rules; a step that needs the Operator's yes still waits for it
here. Record each logical Section with `kalfa planner section close`, and close the Task
with `kalfa planner task close` when its Done when holds or cannot hold. The close
reports the result; do the Cleanup in the same turn, then end it. A worker
starts no workers.

Never stand still in a turn for CI. Start the wait as a background command whose
end wakes the session (the skill `wait-for-ci`, where there is one), go on with
the Task, and end the turn when nothing else is left. The Task stays open until
the checks have ended and the merge is proved.

A worker on a branch works in its own worktree. One with a name works in the
repository's main checkout, beside the Operator and other sessions: change no
file of a repository there, switch no branch and commit nothing. Scripts and
notes go to the scratch folder, where the harness gives the session one (Claude
Code does), else to a new folder under the system's temporary one. The result is
the answer, so write it whole into the Task Record: what was found, the proof,
and what follows from it. When the work turns out to need a change of a file,
say so in the close, with what to change, and the session that started this one
gives it to a worker with a branch.

### Talk with the Operator

A choice that is the Operator's is asked in this session, not in the one that
started it. For a design or a plan:

1. Read first: the code, the records and the pages, so that no question asks
   what they already answer.
2. Ask with a short Background (how it works today and what is at stake), the
   options with their trade-offs, and a recommendation.
3. Ask with the harness's question tool where there is one (in Claude Code
   `AskUserQuestion`), since booster marks a session that waits on it. Elsewhere,
   or when the question does not fit the tool, it is the last paragraph of the
   turn. The answer can come hours later: the idle guard lets it pass.
4. Go on for as many rounds as it takes. The decision, with its reason and what
   was rejected, goes into the Task Record and into the page the Task makes, and
   the Task closes after the Operator's yes.
