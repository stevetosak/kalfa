---
name: worker
description: Gives the Operator's work to worker sessions with kalfa worker, checks their results, and says how a worker session works its one Task (ADR 0005). Use when the Operator asks a main session (or one with no role) for any change in the repository of this session's Agent, also a small one, or for several pieces at once - or when a prompt starts with "kalfa worker:" or "kalfa worker result:", or the result of a worker or an orchestrator comes as background with a prompt. Also says when work with several parts gets an orchestrator session (kalfa orchestrator).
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
kalfa worker --repo <project key> --branch <type>/<name> "<goal>" \
  --done-when "<what is true when the Task is done, and its proof>"
```

`--repo` is this Agent's repository, its store (`kalfa agent list`). The command
makes a worktree next to it on the new branch (from origin's default branch;
`--base <ref>` for another start), starts the Task there with this session as
its starter, and starts the worker through booster with the Task as its first
prompt. Tell the Operator in one line per worker which one runs and where, then
end the turn: never wait for a worker in it, since the Operator cannot talk to
this session while it waits. A plan page, an issue or a Memory record that the
work needs belongs in the goal by name, since the worker can read it.

An open Task that this session itself has in work goes to a worker too. Commit
its changes on their branch, start the worker on a new branch with `--base
<that branch>` and a goal that names the Task, then close the Task: its Done
when is "not met", and its Next names the worker's Task.

## Work with several parts: an orchestrator

One change in one repository is one worker, and several that do not depend on
each other are several workers. Work that needs someone to act on each result,
and to test the parts together, gets an orchestrator session: a change in
several repositories, or several workers of one repository where one needs the
other's result. This session cannot hold it, since a result waits here for the
Operator's next prompt.

```sh
kalfa orchestrator --name <short name> [--plan <Plan page>] "<goal>" \
  --done-when "<what is true when the whole is done, and its proof>"
```

It starts a Task of that name in this Agent's repository, with this session as
its starter, and a session there that starts the parts: workers, and requests to
other Agents. The goal says what the whole is for and what the Operator decided;
the parts and their order are the orchestrator's to choose. Tell the Operator in
one line which one runs, then end the turn. It asks the Operator in its own
session, and the result of its Task comes here as a worker's does.

A booster older than the role refuses the start, and the command says so. The
Task stays, and the same command runs again with it once a newer booster runs.
Until then, or when the Operator does not want to wait, start the parts here:
those that depend on nothing now, the others when a result has come.

## The result

The result waits for this session, and nothing is typed here; booster tells the
Operator with a notice that it waits. It comes once, as background with the
Operator's next prompt ("Work that ended while this session waited …: Task
<task> closed by its worker …"), also after a `/clear`; when this session has
ended, the Agent's main session gets it. Answer the prompt first. Then read the
Task's Handoff, check its proof yourself with read-only commands (the commit is
on the default branch, the live object holds the change), and tell the Operator
in a few lines. When its Done when did not hold, start another worker for what
is left, or ask the Operator.

Only a session the Operator does not talk to, an orchestrator, gets the result
as a prompt of its own, "kalfa worker result: Task <task> closed (Done when …)";
the orchestrator skill says how it goes on.

A worker whose Done when holds closes its session once its turn has ended. One
whose Done when does not hold stays open, so the Operator can look at it.

## In a worker session

A first prompt "kalfa worker: …" gives this session one Task, for a request
thread or for the session that started it. Work only on that Task, in its
worktree, under the repository's rules; a step that needs the Operator's yes
still waits for it here. Record each logical Section with `kalfa section
close`, and close the Task with `kalfa task close` when its Done when holds or
cannot hold. The close reports the result; do the Cleanup in the same turn,
then end it. A worker starts no workers.
