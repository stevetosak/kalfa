---
status: accepted
date: 2026-12-18
---

# The shape of the CLI: a Module and a command, an audience for each, and one form of output

`kalfa --help` lists 31 commands in one flat list. Nothing there says that `board`
belongs to the Module `herdr`, and `kalfa board` even runs where that Module is
off. The summaries are paragraphs. The commands that only an agent or a hook runs
stand between those that a person needs. The output has no common form: on
2026-12-18 `kalfa memory list` printed 112,000 characters on the machine in use,
`kalfa task list` 13,700, and a typing error printed the whole help.

That day the Operator asked for readable output, the shape
`kalfa <module> <command>` and a clear boundary between the commands of a person
and those of an agent. This ADR says what form that takes, and the
[Plan](../plan-cli-shape.md) has the steps. The names, the boundary, the end of the
old names, the one form of output and the order of the builds are the Operator's
decisions, and the Operator accepted the details below them the same day.

## The shape

**Every command is `kalfa <module> <command>`, for a person and an agent alike.**
A Module with several things in it has the thing between the two:
`kalfa planner task list`. The first word always names the Module that has to be on.
Only `--help` and `--version` stand without a Module, and `kalfa <module>` alone
prints the help of that Module.

| Module | Kind | Holds |
|---|---|---|
| `planner` | core | Tasks, Sections, Plans, the Recap and Notes (ADR 0006) |
| `setup` | core | kalfa itself: install, build, the Modules, the check of the machine |
| `rules` | core | the Rule pack of each layer |
| `agents` | optional | the registry's list, request threads, workers, orchestrators |
| `memory`, `sync`, `herdr`, `meter`, `docs`, `guardrails` | optional | as today |

`agents` is the Module `requests` under a new name. Requests and workers make sense
only with Agents, so the list of the registry belongs there too. The reader of the
registry file stays in `src/core`, because the memory layers, the session start and
the sync ask it who owns a repository; without the file they find no Agent and go
on. A configuration that still names `requests` turns `agents` on and gives a
notice, as `plans` does for `planner`.

Three other shapes were rejected. With the nouns of the core Modules at the top
level (`kalfa task list`) the commands are shorter, but the shape has an exception.
A core Module for each noun would split the planner. Short names for agents beside
the full ones (`kalfa ps close`) were dropped because they save little: a run
returned about 1,900 characters on average in a sample of 606, and a short name
saves 10 to 17.

**A command of a Module that is off does not run.** It says so, says how to turn the
Module on, and exits 1; its `--help` still works. The dispatcher checks this for all
commands in one place, where today each command has to remember it. A command can
declare that it runs all the same: `kalfa sync init`, which turns its Module on,
and `kalfa sync machines`, which answers for a machine that does not sync.

## The boundary

**Each command has an audience: `person`, `agent` or `program`.** It stands beside
the command's name in the code. `kalfa --help` and `kalfa <module> --help` show the
commands of a person, and their last line names `--agent`, which shows the others
too. In an agent's shell, which the Adapter recognises, the help shows the agent's
commands without the flag, since the agent has to find them.

**The audience decides what is shown, not what runs.** The Operator can close a
stuck Task by hand. A refusal outside an agent's shell was rejected because it
depends on a variable that a harness may not set, and would stop the person who has
to repair something. A namespace `kalfa agent …` was rejected because it splits one
noun over two places. The guard that exists is another matter and stays: the
release of a request is the Operator's yes, so an agent's shell is refused it. ADR
0006 adds rights of the same kind for Notes. Both are about who may decide, and the
audience is not a right.

## The output

**One renderer prints lists, details, errors and help for a terminal, an agent and a
pipe.** The Operator and the agent see the same lines when they talk about them.

- A list starts with a line that says what it is and how many there are. Each item
  has one line: its state, its id, its text. One more line may follow where the item
  asks for something (`next`, `when`).
- A line is cut at the width of the terminal, and at 160 characters elsewhere. A cut
  text ends in `…`, and the id reads it whole.
- A list shows what is open or active, and at most 50 items. `--all` shows
  everything.
- A detail has its facts as `name  value` lines and then its text, whole.
- An error is one line with the cause and one with the next step. A wrong command
  names the nearest right ones and never prints the whole help.
- Colour and bold come only in a terminal, and not with `NO_COLOR`. No meaning is in
  a colour alone.
- What was left out, and every notice, goes to stderr, so a pipe into `grep` does not
  hide it.

A summary of a command has at most 60 characters and the summary of a Module at most
80; a test refuses longer ones. The long description of a Module is shown by
`kalfa setup modules <name>`.

**The code is kalfa's own**: a small renderer on `util.styleText` and
`Intl.Segmenter`, with `parseArgs` as today. commander 15.1.0 and citty 0.2.2 would
parse the arguments and print a help, but the audiences, the Modules that are off
and the old names would be own code on top of them in any case. Two outputs per
command, tables for a person and a compact text for an agent, would double what is
built and tested.

**`--json` does not change.** The documents, their number (`schema: 2`) and their
content stay as `src/cli/json.ts` has them. The limits of a list hold for text only:
`planner task list --json` goes on giving the closed Tasks too. A program reads
`--json`, because the text may change at any time.

## The old names

**An old name runs the new command, and says so once on stderr.** stdout, the exit
code and `--json` are those of the new command. The notice comes after everything
else, because booster shows the first line of stderr as the reason of a failure. It
is left out with `--json` and for the commands of a program, where nobody reads it.

Each use of an old name is counted on the machine, by name and day, without its
arguments. `kalfa setup doctor` lists the old names of the last 14 days. When that
list is empty on every machine and no file of a Module, a Rule pack or booster holds
one, a separate step removes them, and an old name is then an unknown command whose
error names the new one. Keeping them for good was rejected because agents would go
on learning two names. A cut on one day was rejected because booster, the hooks and
the rules would have to change in the same hour, and sessions that are open then
still have the old skills in their context.

The names of `memory`, `docs`, `meter`, `guardrails` and `herdr continue` are right
already, so the approvals and the rules that name them do not change.

## The order

The names come first, as a step of their own: the tree, the audiences, the old names
and the check for a Module that is off. The planner of ADR 0006 then adds
`planner note` under its final name, and booster changes its calls once, for the
names and the Note together. The new output goes Module by Module beside it, with
the planner's commands last, so that two branches do not change the same files. With
the planner first, `note` would have had an old name from its first day.

## Amendment 2026-12-22: the setup without an edited file

The Operator decided that `agents`, `memory` and `sync` are on where the machine
settings do not say otherwise, because they are the main way of work, and that the
other Modules are recommended or not, each with a reason in its `module.yaml`
(`advice`). A list that can only say "on" cannot keep a "no" to such a Module, so
the settings have a second list, `modules-off`. The settings that exist stay valid.
One case needed care: a sync that is set up is on by its name alone, since settings
with a remote and no `sync` in `modules` are those of a person who took it out, and
an update must not start to send that machine's memory again.

`kalfa setup enable` and `kalfa setup disable` change the machine settings, and
`kalfa agents add` and `kalfa agents remove` change the Agent registry. Who may call
them is a right, as for the release of a request: they are the Operator's, with
booster as the caller after their yes, and an agent's shell is refused them. The
refusal is in the Core, because the Module `agents` can be off and `setup` has no
Module folder. For the same reason `agents add` and `agents remove` run with their
Module off.

With `--json` each of the four gives one document, the same for `--dry-run` and for
the change, and a refusal is a document too, with a reason that a program can read.
