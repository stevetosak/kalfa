---
name: request
description: Asks another Agent for work it owns, and works the requests of this session's Agent, through kalfa request threads (ADR 0005); a main session answers a small request itself and gives a larger one to a worker session. Use when a prompt starts with "kalfa request <id>" or "kalfa worker:", when the session start lists request threads or names a main session, or when the work needs a change in a repository or live system that another Agent owns, or a decision that needs its context.
---

# Request threads

An Agent changes only what it owns (`kalfa agent list` shows who owns what).
A change in another Agent's repository or live system, or a decision that
needs its context, goes to that Agent as a request; a lookup stays local, since
any repository may be read. Never carry such work through the Operator as a
brief to paste, and never use the harness's own cross-session messages for it:
the thread is the record.

## Ask

```sh
kalfa request new --to <agent> --summary "<one line>" <<'EOF'
What: the change or the decision, precise enough to act on.
Why: what it serves here.
Where: the commit, branch or file it builds on.
Proof: what the answer must show (a merged commit, the live object).
EOF
```

Do not wait in the turn: the answer arrives as a later prompt. Go on with other
work, or end the turn. A request made while this session works on a taken
thread is one hop further in its chain; if the session works on more than one,
name the one it serves with `--for <id>`. The fourth request in a chain waits
for the Operator; tell the Operator its id, never release it.

## Receive

A prompt "kalfa request <id>: Agent … asks …" is a request to this session's
Agent.

1. Read it: `kalfa request show <id>`.
2. Take it at once: `kalfa request take <id>`. The take is the proof of
   delivery; a thread not taken is nudged again.
3. Ask when something is missing: `kalfa request ask <id>` with the question
   on stdin. End the turn; the reply arrives as a later prompt.
4. Choose who does the work. Do it in this session when it is small: a
   lookup, a decision from this Agent's context, or a change of a few steps
   that you finish and prove here. Give it to a worker session when it is
   larger: a branch with tests, a pull request, or work that would fill this
   session's context. A main session keeps its context for its requests.
5. Note each step in the thread: `kalfa request note <id>` with the step on
   stdin (what you found, the worker you started, what waits for the
   Operator). A note nudges no one; the asker and booster read it there.
6. Do the work under this Agent's own rules: a step that needs the Operator's
   yes (infrastructure, payments, secrets, a push or a merge) still waits for
   it. Note that it waits, and tell the Operator.
7. Answer with the proof: `kalfa request answer <id>` with what was done and
   its proof on stdin (the merged commit, the live object, the command and its
   output).

Work that is not this Agent's: drop it with the owner's name,
`kalfa request drop <id> "<why; whose it is>"`.

## Give the work to a worker

```sh
kalfa request worker <id> --repo <project key> --branch <type>/<name> "<goal>" \
  --done-when "<what is true when the worker's Task is done, and its proof>"
```

`--repo` is a repository this Agent owns (`kalfa agent list`). The command
makes a worktree next to it on the new branch (from origin's default branch;
`--base <ref>` for another start), starts the worker's Task there with the
thread in its record, starts the worker session through booster with the Task
as its first prompt, and notes the worker in the thread. Do not wait in the
turn. Write the Done when line so that the answer to the asker can rest on
it; the worker's own rules still hold, so a push or a merge waits for the
Operator's yes.

When the worker's Task closes, its result is noted in the thread and a prompt
"kalfa request <id>: the worker's Task <task> closed …" comes to this session.
Read the result (`kalfa request show <id>`, and the Task's Handoff), check its
proof yourself, then answer the thread with that proof. When its Done when did
not hold, start another worker for what is left, ask the asker, or drop the
thread with the reason.

## In a worker session

A first prompt "kalfa worker: …" gives this session one Task for a thread.
Work only on that Task, in its worktree, under the repository's rules; record
each logical Section with `kalfa section close`, and close the Task with
`kalfa task close` when its Done when holds or cannot hold. The close reports
to the main session, which answers the thread; a worker starts no workers.

## Check

A prompt "kalfa request <id>: Agent … answered …": read the answer, then check
its proof yourself (the commit is on the default branch, the live object holds
the change). Then `kalfa request done <id>`, or `kalfa request reply <id>` with
what is still missing. A question: `kalfa request reply <id>` with the answer.
