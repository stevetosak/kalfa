---
name: request
description: Asks another Agent for work it owns, and works the requests of this session's Agent, through kalfa request threads (ADR 0005); each thread has its own request session, which answers a small request itself and gives a larger one to a worker session. Use when a prompt starts with "kalfa request <id>" or "kalfa request result", when the session start lists request threads or names a request or main session, or when the work needs a change in a repository or live system that another Agent owns, or a decision that needs its context.
---

# Request threads

An Agent changes only what it owns (`kalfa agents list` shows who owns what).
A change in another Agent's repository or live system, or a decision that
needs its context, goes to that Agent as a request; a lookup stays local, since
any repository may be read. Never carry such work through the Operator as a
brief to paste, and never use the harness's own cross-session messages for it:
the thread is the record.

## Ask

```sh
kalfa agents request new --to <agent> --summary "<one line>" <<'EOF'
What: the change or the decision, precise enough to act on.
Why: what it serves here.
Where: the commit, branch or file it builds on.
Proof: what the answer must show (a merged commit, the live object).
EOF
```

Do not wait in the turn: the answer arrives as a later prompt. Go on with other
work, or end the turn. In a session the Operator talks to (a main session, or
one with no role) no question and no answer is typed: a request session of this
Agent answers the questions and checks the answer, and it has only the thread,
so write down what it needs for that. Only the end of the thread comes here (the
end of a request, below). A request made while this session works on a taken
thread is one hop further in its chain; if the session works on more than one,
name the one it serves with `--for <id>`. The fourth request in a chain waits for
the Operator; tell the Operator its id, never release it.

An orchestrator session asks for the parts of its work that other Agents own.
Each request becomes a part of its Task and is the first of its chain, and the
questions and answers come to that session as prompts. What changes later is a
reply in the same thread, not a new request (the orchestrator skill).

## Where a thread is worked

Each thread has sessions of its own. A nudge goes to a live session on the
thread for its side (the asking session, the session that took it, or the
request session kalfa started for that side), but never to one the Operator
talks to; when no other lives, kalfa starts a request session in the Agent's
store with the nudge as its first prompt. So a request never lands in a session
that works on other work.

- On machines that share their memory a new request session starts on the
  machine in use only, the one where the Operator typed last. `kalfa agents request new`
  says so when the thread waits for that; nothing is wrong then.
- A thread that a session on another machine has ("taken on …" in the list) goes
  on there. To go on with it here, after the Operator's yes: `kalfa agents request nudge
  <id> --here` starts a request session for that side, and `kalfa agents worker --for
  <id> … --here` a worker on the Task it has. Without `--here` both change
  nothing and say what is known of the other side.
- A request session works its side of its one thread and nothing else. When
  the thread is done or dropped, kalfa closes it once its turn has ended.
- A main session, or a session with no role, takes or works a thread only when
  the Operator asks, and the nudges of that thread still go to a request
  session. Its session start lists the Agent's threads for the Operator's view;
  their own sessions are nudged again.

## Receive

A prompt "kalfa request <id>: Agent … asks …" is a request to this session's
Agent, in a request session started for it.

1. Read it: `kalfa agents request show <id>`.
2. Take it at once: `kalfa agents request take <id>`. The take is the proof of
   delivery; a thread not taken is nudged again.
3. Ask when something is missing: `kalfa agents request ask <id>` with the question
   on stdin. End the turn; the reply arrives as a later prompt.
4. Choose who does the work. Do it in this session when it is small: a
   lookup, a decision from this Agent's context, or a change of a few steps
   that you finish and prove here. Give it to a worker session when it is
   larger: a branch with tests, a pull request, or work that would fill this
   session's context. This session runs in the store's checkout, which another
   request session may share: check the checkout before a change there.
5. Note each step in the thread: `kalfa agents request note <id>` with the step on
   stdin (what you found, the worker you started, what waits for the
   Operator). A note nudges no one; the asker and booster read it there.
6. Do the work under this Agent's own rules: a step that needs the Operator's
   yes (infrastructure, payments, secrets, a push or a merge) still waits for
   it. Note that it waits, and tell the Operator.
7. Answer with the proof: `kalfa agents request answer <id>` with what was done and
   its proof on stdin (the merged commit, the live object, the command and its
   output). When the proof waits for CI, start the wait as a background command
   whose end wakes the session (the skill `wait-for-ci`, where there is one),
   end the turn, and answer after the merge.

Work that is not this Agent's: drop it with the owner's name,
`kalfa agents request drop <id> "<why; whose it is>"`.

## Give the work to a worker

```sh
kalfa agents worker --for <id> --branch <type>/<name> "<goal>" \
  --done-when "<what is true when the worker's Task is done, and its proof>"
```

The worker works in this Agent's repository. The command makes a worktree next
to its main checkout on the new branch (from origin's default branch; `--base
<ref>` for another start), starts the worker's Task there with the thread in its
record, starts the worker session through booster with the Task as its first
prompt, and notes the worker in the thread. Work that has no file of the
repository as its result, such as a diagnosis, a measurement or a live step,
gets `--name <name>` in place of `--branch`: no branch and no worktree, and the
answer stands in the worker's Task Record. Do not wait in the turn. Write the
Done when line so that the answer to the asker can rest on it; the worker's own
rules still hold (the worker skill says how it works).

When the worker's Task closes, its result is noted in the thread and a prompt
"kalfa request <id>: the worker's Task <task> closed …" comes to this session
(or to a request session for the thread, when this one has ended or is one the
Operator talks to).
Read the result (`kalfa agents request show <id>`, and the Task's Handoff), check its
proof yourself, then answer the thread with that proof. When its Done when did
not hold, start another worker for what is left, ask the asker, or drop the
thread with the reason.

## Check

A question or an answer comes to the asking session, or to a request session
of the asking Agent when the asking session has ended or is one the Operator
talks to; the thread holds what was asked and why.

A prompt "kalfa request <id>: Agent … answered …": read the answer, then check
its proof yourself (the commit is on the default branch, the live object holds
the change). Then `kalfa agents request done <id>`, or `kalfa agents request reply <id>` with
what is still missing. The done tells the session that asked, where the Operator
talks to it, and that session checks no more. A question: `kalfa agents request reply
<id>` with the answer.

## The end of a request

In a session the Operator talks to, the end of a request it sent, done or
dropped, comes as a prompt "kalfa request result <id>: Request <thread> to Agent
… is done …" once the session is free. The Operator did not start that turn and
waits while it runs, so keep it short: read the thread (`kalfa agents request show
<thread>`) and tell the Operator the outcome in a few lines, or the reason of a
drop. A done request needs no second check, since the request session of this
Agent checked its proof. Start the next step only where the Operator already
approved it; otherwise ask, and end the turn. A session that took a thread for
the Operator learns of a drop in the same way, and stops its work first.

It comes once. When the Operator writes before that prompt, or no session lived
to take it, their next prompt brings it as background: act on their prompt
first. A session that marks a thread done or drops it itself is told nothing.
