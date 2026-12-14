---
name: worker
description: Gives the Operator's work to worker sessions with kalfa worker, checks their results, and says how a worker session works its one Task (ADR 0005). Use when the Operator asks a main session (or one with no role) for any change in the repository of this session's Agent, also a small one, or for several pieces at once - or when a prompt starts with "kalfa worker:", "kalfa worker result" or "kalfa orchestrator result", or the result of a worker or an orchestrator comes as background with a prompt. Also says when work with several parts gets an orchestrator session (kalfa orchestrator).
---

# Worker sessions

The Operator talks to one session of an Agent, its main session or one they
opened with no role, and watches the others. That session plans and talks, and
it is always free for the Operator: it does no implementation, also not a small
one. Each repository change goes to a worker session, one Task each, in a
worktree of its own.

## What stays here, and what goes to a worker

Do in this session what needs no worker: questions, lookups, decisions, design
talk, the text of a plan while it is discussed, memory and rules, the upkeep of
Tasks and requests, the start of workers and the read-only check of their
proof. Everything that changes a repository goes to a worker, whatever its
size. A repository of another Agent is a request to that Agent, never a worker
(the request skill).

Where `kalfa worker` cannot run (no booster session, so the session start does
not name workers), this session does the work itself.

Work in separate pieces starts as several workers in one go, each with its own
branch and Task, so they run side by side. Pieces that change the same files are
one Task. Work where one piece needs the other's result, or that changes several
repositories, gets an orchestrator instead (below).

Settle first what only the Operator can decide, and put the answer in the goal:
the worker sees the Task, not this talk.

```sh
kalfa worker --branch <type>/<name> "<goal>" \
  --done-when "<what is true when the Task is done, and its proof>"
```

The worker works in this Agent's repository. The command makes a worktree next
to its main checkout on the new branch (from origin's default branch; `--base
<ref>` for another start), runs `kalfa build` there, so the worker has the
repository's rules and skills as files, starts the Task there with this session
as its starter, and starts the worker through booster with the Task as its first
prompt. Tell the Operator in one line per worker which one runs and where, then
end the turn: never wait for a worker in it, since the Operator cannot talk to
this session while it waits. A plan page, an issue or a Memory record that the
work needs belongs in the goal by name, since the worker can read it.

An open Task that this session itself has in work goes to a worker too. Commit
its changes on their branch, start the worker on a new branch with `--base
<that branch>` and a goal that names the Task, then close the Task: its Done
when is "not met", and its Next names the worker's Task.

## Work that a session on another machine holds

On machines that share their memory, an open Task can be in work on another one;
the session start says "Held on …". `kalfa worker` and `kalfa orchestrator` then
start nothing and say what is known of the other side: when that machine synced
last, whether a session was in work on it, and whether its code is here. Tell the
Operator these lines and ask. Only after their yes run the command again with
`--here`; the goal and the Done when line can be left out, since the Task has
them. Code that is not here has to come first, or the work goes on without it:
where a line names `kalfa pickup <branch>`, that command brings the unfinished
code of the other machine into a worktree here.

## Work with several parts: an orchestrator

One change in one repository is one worker, and several that do not depend on
each other are several workers. Work that needs someone to act on each result,
and to test the parts together, gets an orchestrator session: a change in
several repositories, or several workers of one repository where one needs the
other's result. This session does not hold it: the turn of a result here is a
short check, and the session stays free for the Operator.

```sh
kalfa orchestrator --name <short name> [--plan <Plan page>] "<goal>" \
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

1. Read the Task's Handoff and check its proof yourself with read-only commands
   (the commit is on the default branch, the live object holds the change).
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
thread or for the session that started it. Work only on that Task, in its
worktree, under the repository's rules; a step that needs the Operator's yes
still waits for it here. Record each logical Section with `kalfa section
close`, and close the Task with `kalfa task close` when its Done when holds or
cannot hold. The close reports the result; do the Cleanup in the same turn,
then end it. A worker starts no workers.
