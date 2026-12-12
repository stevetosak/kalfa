---
name: worker
description: Starts a worker session for the Operator's own work with kalfa worker, checks its result, and says how a worker session works its one Task (ADR 0005). Use when the Operator asks a main session (or one with no role) for work that is larger than a few steps - a branch with tests, a pull request, work in another repository of this session's Agent, or several pieces at once - or when a prompt starts with "kalfa worker:" or "kalfa worker result:".
---

# Worker sessions

The Operator talks to one session of an Agent, its main session, and watches
the others. That session keeps the talk and the decisions; the work that would
fill it goes to worker sessions, one Task each, in worktrees of their own.

## Do it here, or start a worker

Do it in this session when it is a question, a lookup, a decision, a design
talk, or a change of a few steps. Start a worker when it is a branch with
tests, a pull request, work in another of the Agent's repositories, or a piece
that can run beside others. A repository of another Agent is a request to that
Agent, never a worker (the request skill).

Settle first what only the Operator can decide, and put the answer in the goal:
the worker sees the Task, not this talk.

```sh
kalfa worker --repo <project key> --branch <type>/<name> "<goal>" \
  --done-when "<what is true when the Task is done, and its proof>"
```

`--repo` is a repository this Agent owns (`kalfa agent list`). The command
makes a worktree next to it on the new branch (from origin's default branch;
`--base <ref>` for another start), starts the Task there with this session as
its starter, and starts the worker through booster with the Task as its first
prompt. Tell the Operator in one line which worker runs and where, and do not
wait in the turn. A plan page, an issue or a Memory record that the work needs
belongs in the goal by name, since the worker can read it.

## The result

A prompt "kalfa worker result: Task <task> closed (Done when …)" comes to this
session (or to the Agent's main session, when this one has ended). Read the
Task's Handoff, check its proof yourself (the commit is on the default branch,
the live object holds the change), then tell the Operator in a few lines. When
its Done when did not hold, start another worker for what is left, or ask the
Operator.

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
