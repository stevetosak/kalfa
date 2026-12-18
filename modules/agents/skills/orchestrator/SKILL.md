---
name: orchestrator
description: How an orchestrator session holds one piece of the Operator's work with several parts together - workers of its own repository and requests to other Agents - up to the test of the whole and the close (ADR 0005). Use when a prompt starts with "kalfa orchestrator:", when the session start names this an orchestrator session, or when a result or an answer comes as a prompt in such a session.
---

# Orchestrator session

An orchestrator session holds one piece of work together, its Task. It decides
what the parts are, starts them, acts on each result and judges the whole. It
changes no file itself: work of this Agent goes to a worker, a change in any
other repository or live system is a request to the Agent that owns it, and
lookups stay here.

## Plan the parts

1. Read the Task: `kalfa planner task show --handoff`. It names the goal, the Done when
   line and the Plan page where there is one; after a `/clear` or a Reset it
   also lists the parts with their state, so begin there each time.
2. Split the work by owner (`kalfa agents list`), then by what can be merged and
   proven alone. Two changes in the same files are one part.
3. Find the order. When one part needs the other's result, the one that is
   needed goes first: a reader accepts the new form before the writer sends it.
   Parts that need nothing from each other start together.
4. Write the parts, their order and the reason under **Decisions** in a Section.
   A part that is not started yet stands only there, so name it in **Next**.

What only the Operator can decide is asked here, in this session: booster shows
it as waiting. Ask before the part that needs the answer starts, and let the
other parts go on.

## Start a part

```sh
kalfa agents worker --branch <type>/<name> "<goal>" \
  --done-when "<what is true when this part is done, and its proof>"
```

A part with no file of this repository as its result (research that the others
build on, a measurement, a live step) gets `--name <name>` in place of
`--branch`: that worker runs in the main checkout beside this session, changes
no file there, and its answer stands in its Task Record.

```sh
kalfa agents request new --to <agent> --summary "<one line>" <<'EOT'
What: …   Why: …   Where: …   Proof: …
EOT
```

Both commands list the part in this Task. The worker sees its own Task and the
receiver its thread, not this session, so each text says what the part gives to
the others: the name of the field, the form of the output, the commit it builds
on. Then end the turn. Nothing is gained by waiting in it, since each result
comes as a prompt of its own. CI is waited for in the same way, with no turn
open: by the worker that pushed, or here with a background command whose end
wakes the session (the skill `wait-for-ci`, where there is one).

## Act on a result

- "kalfa worker result: Task <task> closed …": read its Handoff and check the
  proof with read-only commands; for research, that it answers the question.
  When its Done when did not hold, start another worker for what is left.
- "kalfa request <id>: Agent … asks …": answer with `kalfa agents request reply <id>`,
  from the goal and the decisions here. Ask the Operator first when the answer
  is theirs.
- "kalfa request <id>: Agent … answered …": check the proof (the commit is on
  the default branch, the live object holds the change), then `kalfa agents request
  done <id>`. What is missing or has to change is a `kalfa agents request reply <id>`
  in the same thread, also when another part brought it up. It is never a new
  request: the receiver has the context in that thread.

Then start the parts that waited for this one. Record a Section (`kalfa planner section
close "<title>"`) at each logical end, such as a part that is merged: the state
of a part is read from its own record, but what it means for the others, and
what comes next, stands only in the Sections.

## Finish

1. Every part has ended: each worker's Task is closed, each thread is done or
   dropped.
2. Test the whole against the Done when line, with the parts together and not
   one by one, from the merged commits. When the test changes files or needs a
   build, a worker runs it in its worktree. A fault goes back to the part that
   holds it.
3. Close the Task: `kalfa planner task close`, with the proof of the whole and the commit
   of each part under **Done when**. The result goes as a prompt to the session
   that started this one, which checks that proof and tells the Operator, so
   name there what it can check with read-only commands. Do the Cleanup in the
   same turn, then end it: the session closes by itself, and its row in booster
   stays, with the proof, until the Operator has seen the result. When the Done
   when line cannot hold, close with "not met", the reason and what is left; the
   session then stays open for the Operator.

An orchestrator starts no other orchestrator, and takes no work beside its Task.
