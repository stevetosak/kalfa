---
name: kalfa-status
description: Shows a summary of the open work of the current kalfa repository - active and proposed Plans with their next step, open Tasks, Notes (work that is no Task yet) by state with the deferred ones, and the Plan faults that `kalfa planner plan check` finds. Use when the Operator types /kalfa-status, or asks what is open, what is deferred, what Plans or Tasks are active, or where the work stands.
---

# kalfa status

A read-only summary. It changes nothing: no `task start`, `task close`,
`section close`, `note add`, `note change` or `memory` write.

## Steps

1. If the repository has no `kalfa.yaml`, say that it is not a kalfa project
   and stop.
2. Run these together:
   - `kalfa planner plan list` — the open Plans: status (`active` or `proposed`),
     steps done and the next step.
   - `kalfa planner task list` — every Task Record. Keep only the rows with `open`.
   - `kalfa planner note list` — the open Notes that this session sees, each
     with its state (`inbox`, `deferred`, `ready`), its day and the condition
     that brings a deferred one back. In a home from before the Notes it shows
     booster's cards and the deferred items in the same form.
   - `kalfa planner plan check` — Plan parts without a **Done when:** line, and other faults.
     A line that starts with `note:` is no fault: it names a Plan that is too long to read.
3. For each open Task, run `kalfa planner task show --task <id>`. Take:
   - `done-when` and `plan` from the front matter,
   - the **Next:** of the LAST Section only. If there is no Section, say
     "no Section yet".
4. Write the summary in the format below. Shorten a long step to its first
   item; keep paths, ids and commands exact.

## Output format

```
**Active Plans** (N)
| Plan | Steps done | Next step |
|---|---|---|
| Search: results in under a second | 3 of 12 | Add the index on the title column … |

**Proposed Plans** (N)
| Plan | Steps | Path |
|---|---|---|
| Exports: CSV for every report | 0 of 5 | docs/plans/exports-csv-for-every-report.md |

**Tasks** (N open)
- `search-index` — Search Plan Phase 1: the title index
  - **Waits for you:** approve the migration on the staging database …
  - Plan: Search: results in under a second
  - Done when: a title search returns in under a second on staging …

**Notes** (N open)
- **Ready** (N)
  - `5c00d1e2` (2026-10-25): a shorter sign-up form.
- **Deferred** (N)
  - `3f9a01bc` (2026-10-22): dark mode for the settings pages.
    When: the settings pages get their redesign.
- **Inbox** (N)
  - `90ab12cd` (2026-10-26): export the invoices.

**Plan check**
- docs/plans/billing-move-to-a-new-provider.md: Phase 2 has no **Done when:** line.
```

- A section with nothing in it is one line: "Proposed Plans: none."
- If `kalfa planner plan check` finds no fault, write "Plan check: no faults."
  Its notes go into one more line with the paths, such as "Too long to read:
  docs/plans/billing-move-to-a-new-provider.md."
- A Task whose Next step waits for the Operator comes first, and its first
  line starts with **Waits for you:**. Other Tasks show "Next:" in that place.
- A Task's Next step can be out of date (for example, a PR it waits for is
  already merged). Show what the Task Record says; do not check it.
- A state with no Note is left out. With more than ten Notes in the inbox,
  show the ten newest and the number of the others.
- Change no Note here. An agent alone may add one, shape it and tie it to a
  Task; it is closed (`done`, `dropped`) or deferred only on the Operator's word,
  and `ready` is the Operator's alone, also for a Note whose condition holds.
- Do not add advice or start work. End after the summary.
