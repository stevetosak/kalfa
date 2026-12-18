---
title: "The shape of the CLI: kalfa <module> <command>, an audience per command, and one form of output"
description: "The steps of ADR 0007: the command tree with its old names, the new output Module by Module, the callers, and the end of the old names; with the map of every command and samples of the output."
type: plan
status: active
topics: [tooling, agents]
---

[ADR 0007](adr/0007-cli-shape.md) has the design and its reasons. This Plan has the
map of every command, samples of the output and the steps.

**Done when:** every command runs as `kalfa <module> <command>` with one form of
output, the help shows a person only their commands, no caller uses an old name and
the old names are gone. Work found on the way that this line does not need becomes a
Note or a new Plan, not a new step.

## What I Understood

**The problem.** The Operator opens `kalfa --help` or a list and cannot read it: long
lines, no form, commands of agents between their own, and no sign of which Module a
command needs. `kalfa board` is the example: it belongs to `herdr`, and nothing says
so.

**Why this way.** A name that starts with the Module answers the question before the
command runs. The boundary is in what the help shows, because the Operator sometimes
has to run an agent's command. One renderer makes every list look alike and costs an
agent fewer tokens, which is where the saving is: the output is far larger than the
names. The old names go on for a while because booster, the hooks and open sessions
call them.

## The map

Audience: **P** a person, **A** an agent, **X** a program (a hook, booster, Herdr).
The help shows P; everything runs for everyone, but for the release of a request,
which an agent's shell is refused as today.

| Today | New | For |
|---|---|---|
| `init` | `setup init` | P |
| `build` | `setup build` | P |
| `module list` | `setup modules [<name>]` | P |
| `doctor` | `setup doctor` | P |
| `install`, `uninstall` | `setup install`, `setup uninstall` | P |
| `link`, `unlink` | `setup link`, `setup unlink` | P |
| `hook` | `setup hook` | X |
| `task list`, `show` | `planner task list`, `show` | P |
| `task start`, `close`, `reconciled`, `migrate` | `planner task …` | A |
| `section close` | `planner section close` | A |
| `plan list`, `show` | `planner plan list`, `show` | P |
| `plan check` | `planner plan check` | A |
| `recap` | `planner recap` | P |
| `defer …`, `notes` | not touched here: ADR 0006 replaces them with `planner note` | |
| `rule list` | `rules list` | P |
| `rule add`, `change`, `remove`, `migrate` | `rules …` | A |
| `agent list` | `agents list` | P |
| `request list`, `show`, `release` | `agents request …` | P |
| `request new`, `take`, `ask`, `note`, `answer`, `reply`, `done`, `drop` | `agents request …` | A |
| `request nudge` | `agents request nudge` | X |
| `worker` | `agents worker` | A |
| `request worker <id>` | `agents worker --for <id>` | A |
| `orchestrator` | `agents orchestrator` | A |
| `memory search`, `list`, `show` | the same | P |
| `memory add`, `supersede`, `confirm`, `label`, `close`, `activate`, `promote`, `lint`, `migrate` | the same | A |
| `sync` | `sync now` | P |
| `sync init`, `add`, `machines`, `forget`, `drop`, `export`, `import` | the same | P |
| `away`, `pickup` | `sync away`, `sync pickup` | P |
| `board` | `herdr board` | P |
| `space new`, `open` | `herdr space new`, `open` | P |
| `space popup` | `herdr space popup` | X |
| `herdr continue` | the same | A |
| `meter usage` | the same | P |
| `meter auto`, `reset` | the same | A |
| `docs draft`, `check` | the same | A |
| `guardrails pre-push` | the same | X |

`kalfa sync` alone is today's sync. It goes on as an old name, and prints the help of
the Module once the old names end.

## Samples

The data is made up. "Before" has the form of today's output.

### `kalfa --help`

Before, two of 37 lines, the longest of 340 characters:

```text
  install       Write kalfa's hooks, the status-line tap, the machine Modules' approvals and the Personal layer's rules into the harnesses' user settings, set the settings kalfa owns (their own memory off, idle compaction), and run the machine Modules' own steps (the herdr Module links its Herdr plugin and binds its action to a Herdr key)
  board         herdr Module: every agent session across the Herdr workspaces, with its Task, state, context, idle time, cache and Next; --clean closes finished workspaces
```

After:

```text
kalfa 0.2.0 · workflow and tools for coding agents

Usage: kalfa <module> <command> [options]

Always on
  planner   Tasks, Plans, Notes, and where the work stands
  setup     Install kalfa, turn Modules on, check this machine
  rules     The rules that agents follow, per layer

On here
  agents    Who owns which repository, and the requests between them
  memory    What was learned and decided: search, list, show
  sync      Share the memory with your other machines

Off here
  herdr     Agent sessions and workspaces in Herdr
  docs      The Log of a change, checked before a pull request

kalfa <module> --help     the commands of a Module
kalfa --help --agent      also what agents and programs run
```

### `kalfa setup modules`

Before:

```text
/home/me/kalfa/modules (the package)
  herdr: off
    Starts the next session on an open Task, in a new Herdr tab or in the background; shows every agent session with its Task on a board (kalfa board), labels the panes with their Task and Next, and closes workspaces whose Tasks are all closed after the Operator's yes; opens a repository's Workspace from a Preset …
```

After:

```text
Modules · 6 on, 2 off

on    planner   core               Tasks, Plans, Notes, and where the work stands
on    setup     core               Install kalfa, turn Modules on, check this machine
on    rules     core               The rules that agents follow, per layer
on    agents    machine settings   Who owns which repository, and the requests between them
on    memory    kalfa.yaml         What was learned and decided: search, list, show
on    sync      machine settings   Share the memory with your other machines
off   herdr                        Agent sessions and workspaces in Herdr
off   docs                         The Log of a change, checked before a pull request

Turn one on here: add it to modules: in kalfa.yaml, then kalfa setup build
```

### `kalfa planner task list`

Before, with every closed Task too:

```text
feat-dark-mode  open  2 Section(s)  Dark mode for the settings pages. The Operator's words, 2026-01-05: "the settings pages are too bright at night, and I want them to follow the system". Decided: follow the system, with a switch. To cover: the colours of the charts, the prin…
fix-cart-total  closed  1 Section(s)  The total of the cart is wrong when a discount and a gift card are used together, because the discount is taken off twice: once in the …
```

After:

```text
Tasks · example/shop · 2 open, 14 closed

open   feat-dark-mode     Dark mode for the settings pages. The Operator's words, 20…
       next               Ask which pages get the switch first.
open   docs-api-errors    One page for the error codes of the API
```

On stderr: `14 closed Tasks left out: --all`.

### `kalfa memory search`

Before:

```text
[memory] decision: Prices are kept in cents as whole numbers in every table and every API answer, since a float gave wrong totals in the cart twice; the form shows them with two decimals, and only the form rounds (Operator, 2026-01-05)
    kalfa memory show prices-in-cents (github.com/example/shop)
    The first fault was seen in the cart, where a discount of a third gave a total that was one cent too low. The second one was in the export …
```

After:

```text
Found 2 for "prices cents"

decision   prices-in-cents     Prices are kept in cents as whole numbers in every table…
fact       export-rounds-up    The export of the old shop rounds each line up

Read one: kalfa memory show <id>
```

### Errors

Before, `kalfa tsk list` printed `unknown command 'tsk'` and the 37 lines of the help.
After:

```text
kalfa: there is no Module 'tsk'
Did you mean: kalfa planner task list
```

A Module that is off:

```text
kalfa herdr board: the Module herdr is off here
Turn it on: add herdr to modules: in kalfa.yaml, or in the machine settings
```

An old name, as the last line on stderr:

```text
kalfa board is now kalfa herdr board
```

## 1. The Operator's yes

**Done when:** the Operator said yes to the ADR and this page; the ADR is `accepted`, this Plan `active`, and both are merged.

- [x] The map, the samples and the order (2026-12-18).

## 2. The names

No output changes here but the help, the errors and the notice.

**Done when:** each row of the map runs under its new name, and under its old one with equal stdout, exit code and JSON, proved by a test that reads the map from the code; a command of a Module that is off is refused, but for those that say otherwise; the installed booster, the hooks and the Herdr plugin work unchanged; local checks and the sync tests pass.

- [x] **One tree of commands** in `src/cli/`: path, audience, summary, usage, old names, and whether it runs with its Module off. The Modules give their branches; `src/cli/main.ts` finds the command, checks the Module and prints the help and the errors.
- [x] **The core Modules in the tree**: `planner`, `setup` and `rules` are marked as core in the tree itself, so they are always on for the dispatcher of commands. `kind: core` in `module.yaml` is not built here: part 2 of the Plan of ADR 0006 brings it, and its branch merges after this part and then replaces the mark. Done there for `planner`: the tree takes the kind of its Module. `setup` and `rules` have no Module folder, so the tree marks them, and `kalfa setup` runs with any Module folder.
- [x] **The old names**: the notice after everything else, none with `--json` or for a program, and the count for `kalfa setup doctor`. `request worker <id>` becomes `agents worker --for <id>`.
- [x] **`requests` becomes `agents`**: the folder, the `module.yaml`, the list of the registry, and the map of Module names that are gone, which ADR 0006 uses for `plans` too.
- [x] **Approvals**: each Module allows its new names beside the old ones. The refusal of a release in an agent's shell is tested with both names.
- [x] **What kalfa writes itself** has the new names: hooks, the Herdr plugin, the texts of sessions and errors, and the skills.
- [x] **The glossary** gets Audience, and ADR 0005 a pointer for the Module's name.

## 3. The output

One pull request per Module. The planner's commands come last, after part 3 of the
Plan of ADR 0006, which changes the same files.

**Done when:** every command of a person prints through the renderer; a test refuses a line over the limit in a pipe, colour outside a terminal, and a summary over its length; `--json` is equal before and after on a copy of real data; the output of the lists named in the ADR is measured again and stands here.

- [x] **The renderer**: lists, details, errors, help, the width and the limits. It is `src/cli/output.ts`. Only an item of a list is cut. Details, messages and help are wrapped, a text a person wrote stays as it was written, and stderr is neither cut nor wrapped, since booster takes its first line as the reason of a failure. An id or a path is never cut, so a line of one word can be longer than the limit.
- [x] **A short summary** for every command and every Module; the long description goes to `kalfa setup modules <name>`. A Module without `summary:` in its `module.yaml` shows the first sentence of its description.
- [x] `setup` and `rules`.
- [x] `memory`, with `--all` for `list`.
- [x] `agents` and `sync`.
- [x] `herdr`, `meter` and `docs`.
- [ ] `planner`.

The output of the lists in characters, with the longest line in brackets, on a copy
of real data in a pipe (2026-12-18):

| Command | Before | After |
|---|---|---|
| `memory list` | 116,323 (1,097) | 8,160 (160) |
| `memory search`, 10 hits | 6,057 (382) | 1,678 (160) |
| `rules list` | 12,795 (596) | 7,808 (160) |
| `setup modules` | 8,629 (2,721) | 1,422 (160) |
| `agents request list` | 1,024 (248) | 834 (160) |
| `agents request list --all` | 3,531 (287) | 2,899 (160) |
| `sync machines` | 1,324 (1,199) | 1,360 (130) |
| `agents list` | 612 (102) | 604 (102) |
| `meter usage --days 1` | 4,067 (206) | 4,090 (160) |

`memory list` shows the 50 of 368 active records that were confirmed last.

## 4. The callers

**Done when:** `kalfa setup doctor` names no old name of the last 14 days on either machine, and a search of booster, the Rule packs, the active Memory records and the instruction files of the Agents' repositories finds none.

- [ ] **booster**, by a request to its Agent, together with part 5 of the Plan of ADR 0006: the calls in `internal/kalfa`, and the commands it shows or writes into a prompt.
- [ ] **The Rule packs and the Memory records** of each layer, by `kalfa rules change` and `kalfa memory supersede`; the instruction files in other repositories by a request to their Agents.
- [ ] **Operator: `kalfa setup install`** on both machines, and `agents` in place of `requests` in their settings.

## 5. The end of the old names

Only with the Operator's yes, when the line of part 4 holds.

**Done when:** no old name runs, each gives an error that names the new one, the old approvals are gone from the user settings of both machines, and booster, the hooks and a new session work there.

- [ ] The old names, their notice, their count and their approvals go.

## Order

Part 2 comes before every build of ADR 0006. After it, that Plan and part 3 go side
by side. Part 4 ends with booster's change there, and part 5 is the last step of both.
