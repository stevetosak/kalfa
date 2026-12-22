---
name: defer
description: Records work for later, without starting it - as a deferred item (a Note in the state deferred, private, kalfa planner note) or as a proposed Plan (a Plan page with status proposed, steps and a Done when line per part). Use when the Operator says "add this as a deferred item", "defer this", "park this", "add a plan for this", "make this a deferred plan", or types /defer.
argument-hint: item | plan  <what to defer>
---

# Defer work

Deferred work is recorded, never started. Do not start a Task, change code
or make a step of it now.

## 1. Item or Plan

Take the kind from the Operator's word:

| The Operator says | Kind |
|---|---|
| "deferred item", "defer this", "park this", "note it for later" | **Item** |
| "plan", "deferred plan", "proposed plan", "make a plan for this" | **Plan** |

If the word does not say which, ask one question: item (one line in memory)
or Plan (a page with steps)? Do not choose for the Operator.

## 2a. Item: a Note in the state deferred

```
kalfa planner note add --state deferred --layer project --title "<what>" [--when "<what brings it back>"]
```

- Body on stdin: why it is deferred and the source (PR, issue, Plan,
  session).
- `--when` only if the Operator gave a condition. A condition is only
  something to report. When it holds, tell the Operator; it never starts
  the work.
- Use `--layer personal` only when the item is about no one repository and
  true everywhere, and `--layer machine` when it must stay on this machine.
- A Note is private (the Memory home) and is work, not memory: it is not a
  Memory record, and it does not load as one.
- Give the Operator the id that the command prints.

**When kalfa answers "takes no Notes yet"**, the home is from before the Notes.
Nothing was written. Run the same with the older command, which takes
`--summary` for the title:

```
kalfa defer add --layer project --summary "<what>" [--when "<what brings it back>"]
```

### What you may do alone with a Note

| You | Command |
|---|---|
| add one, in the inbox | `kalfa planner note add --title "<what>"` |
| shape one: title, goal, Done when, kind of work, topic | `kalfa planner note change <id> --title … --goal … --done-when … --kind … --topic …` |
| tie one to its Task | `kalfa planner note change <id> --task <task id>` |

Only on the Operator's word:

- defer one: `--state deferred [--when …]`;
- close one that a Plan or a Task took over: `--state done --result "<the Plan
  or Task it became>"`;
- close one that will not be done: `--state dropped --result "<why>"`.

In a home from before the Notes the two closes are `kalfa defer take <id> "<the
Plan or Task it became>"` and `kalfa defer drop <id> "<why>"`.

Never: `--state ready`, `--operator`, and `kalfa planner note apply`. Ready is the
Operator's yes to start the work, and they give it themselves. When kalfa says
that a change is the Operator's alone, tell them and leave the Note as it is.

## 2b. Plan: a page with status proposed

A session that gives its repository changes to workers (the worker skill)
settles the text with the Operator here, writes it to a file outside the
repository and gives the steps below to a worker, whose goal names that file.

1. Find where Plans live: the `plans:` globs in `kalfa.yaml`, and the paths
   that `kalfa planner plan list --all` shows. Put the new page next to the others.
2. If the repository publishes its docs through a docs-writing skill (its
   rules or an enabled Module name one), load it first: its rules decide the
   front matter and the style.
3. Write the page:

   ```markdown
   ---
   title: "<Subject>: <the result in a few words>"
   type: plan
   status: proposed
   ---

   <Why the work is needed, why it waits, and what brings it back.>

   ## <Part name>

   **Done when:** <a check that can be true or false>

   - [ ] <step>
   - [ ] <step>
   ```

   - Every part has a **Done when:** line above its steps. A proposed Plan
     is open, so `kalfa planner plan check` requires it.
   - Steps are what is known now. Do not invent detail: a step can be
     "Decide X in a grill" when the design is still open.
4. Run `kalfa planner plan check`. It must report no fault for the new page. A
   line that starts with `note:` is no fault: it says that the page is too long
   to read. Shorten the page, or make two Plans of it.
5. Commit on a branch. Pushing and the PR follow the repository's rules.

## 3. Report

One or two lines: the kind, the id or the page path, and the
condition that brings it back. `/kalfa-status` shows both kinds.
