---
status: accepted
date: 2026-12-18
---

# The planner: the work data in one core Module, and the Note for work that has no Task yet

Work that nobody has begun is kept in two places. booster writes the Operator's
ideas as cards, one JSON file each, in a folder of the Memory home that kalfa
names and does not read ([ADR 0004](0004-memory-on-more-than-one-machine.md)).
kalfa keeps deferred items, one Markdown file each, in a folder beside it
([ADR 0002](0002-memory.md)). A card can be put off ("Later"), a deferred item
can be taken on, and neither program sees that both mean the same. The rest of the
work data is spread as well: Tasks, Sections, Plans and the Recap are code of the
Core, while the deferred list and the skills that show all of it belong to the
optional Module `plans`.

On 2026-12-18 the Operator decided that kalfa is the one independent source of the
work data and booster a consumer of it. This ADR says what form that takes.
The Operator said yes to it on the same day, and what is marked as decided is
theirs; the [Plan](../plan-planner-module.md) has the steps and the answers.

On that day there were 55 cards (33 in the inbox, 2 ready, 20 done; 7 of those in
the inbox had the mark Later), 5 topics and 30 deferred items (26 open, 15 with a
condition, and 4 taken) on the machine in use, all of them in its Shared home.

## The Module

**Everything in kalfa is a Module, of two kinds** (decided). A core Module is
always on, in every repository. An optional Module runs where the machine settings
or `kalfa.yaml` name it. `module.yaml` says `kind: core`; without the line a Module
is optional, so no existing file changes. Only the Module folder of the kalfa
package can hold a core Module: one from `module-dirs` that says so is refused,
since nobody could turn it off. `kalfa module list` shows the kind.

**The core Module `planner` holds the work data** (decided): Tasks, Sections,
Plans, the Recap and Notes; the skills `/defer`, `/kalfa-status` and
`/where-was-i`; the line at session start; and the permission list. Its commands
are `kalfa planner task`, `section`, `plan`, `recap` and the new `note`. The
optional Module `plans` goes away. Settings that still name it get one notice,
which says that `planner` is always on and that the name can go. The same holds
for a list that names `planner`. Neither is an error, because settings are edited
by hand on each machine and a hook must not break on an old one.

**Its code goes to two places** (decided). `modules/planner/` gets what the Module
does: `module.yaml`, the skills, the handlers and the commands. The handlers
are today's count of deferred items and the parts of `src/modules/core.ts` that
report Plans, Tasks and the Recap, load a Handoff for a continue word, and write
Checkpoints. `src/core/planner/` gets the file forms and their stores: Task
Records, Plans, the Recap, Checkpoints and Notes. 26 files of the optional
Modules read Task Records, and the sync and the memory search have to read Notes.
A Module builds on `src/core` and nothing in `src/core` imports a Module; with the
forms in the Module's folder that rule would turn around. What stays in the Module
`core` is the report of the Agent, the homes, the sync, the rules and the memory.

## The Note

**A Note is one piece of work that the Operator or an agent wrote down and that is
no Task yet** (decided). It replaces the card and the deferred item as things. A
card is how booster draws a Note, and the Operator's own text in it is its words.

**It has one of five states** (decided):

| State | Meaning | Who sets it |
|---|---|---|
| `inbox` | written down, nothing decided | whoever adds it |
| `deferred` | not for now, with an optional condition that brings it back | the Operator, or an agent on their word |
| `ready` | agents may start it | the Operator alone |
| `done` | finished, or taken over by a Plan or a Task that its result names | the Operator, or an agent on their word |
| `dropped` | will not be done, with the reason | the Operator, or an agent on their word |

booster's columns In work and For you are no states. They follow from the Task
that the Note is tied to, as today. A condition is only reported and starts
nothing. `dropped` is kept apart from `done` because the two answer different
questions later: whether something exists, and why it does not. booster can draw
both in its column Done. A card closed as a duplicate becomes `dropped`, since its
work is in another Note; one closed in any other way becomes `done`.

**An agent alone may add a Note, shape it and tie it to a Task** (decided). To
shape is to set the title, the goal, the Done when and the topic. What the
Operator gave a Note themselves is listed in its `yours`, and an agent's change of
that is refused, as booster does today. An agent never writes `words`: its own text
goes into `body`, so that words are always the Operator's.

**`ready` is refused to an agent in two places** (decided). kalfa takes the rights
of the Operator only with the flag `--operator`: for `ready`, for a change of
`words` or of what is in `yours`, for a removal, and for a move into the Shared
home. Without it the command refuses, on every harness. The Module then refuses
`--operator` and `kalfa planner note apply` in an agent's shell, as the Module `requests`
refuses `kalfa request release`. An environment variable of the harness was
rejected as the test, because booster can have been started from an agent's shell
and would inherit it. This is a guard against a mistake and no wall: an agent that
hides the command from the hook gets through. It is about rights and not about
audience: the design of the CLI (ADR 0007) refuses no command because of who it is
meant for, and neither does this.

### The file

**A Note stays one JSON file, `notes/<id>.json` in its layer, and a topic is
`notes/topic-<id>.json`** (decided). The names are those of the card files, so the
history of a card goes on, and the sync of ADR 0004 carries them as before.
Markdown with a header, the form of every other record, was weighed: a Note has
several texts of equal weight, each of the words has its own time, and booster's
block is nested data, all of which would have to go into the header. JSON also
cannot hold a line that looks like a conflict of git.

A new Note gets a random id of eight hexadecimal digits, as a card does. Two
offline machines then do not make one id twice, and an id can stand in a public
commit without giving the title away. The moved deferred items keep the ids they
have, since Memory records and Task Records name them. An id that starts with
`topic-` is refused.

Fields for the board alone stay in the same file under the key `booster`
(decided). kalfa keeps that block as it is and never reads it. It has a schema
number of its own, so booster changes its form without a release of kalfa. The
other fields are kalfa's, and a field that kalfa does not know is a fault, as in
every file of the home.

| Today | In the Note | Whose |
|---|---|---|
| **Card:** `schema`, `id` | the same; `schema` becomes 2 | kalfa |
| `column`, `later` | `state` | kalfa |
| `notes[].text`, `.written` | `words[].text`, `.written` | kalfa |
| `title`, `goal`, `doneWhen`, `topic` | the same | kalfa |
| `yours` | the same, without `mark` | kalfa |
| `approved`, `readyOn` | `ready.at`, `ready.machine` | kalfa |
| `machine` | `made.machine` | kalfa |
| `task.id`, `task.key` | the same | kalfa |
| `closed.at`, `closed.result` | the same | kalfa |
| `key` | the folder says it; in the file only where the folder has no project | kalfa |
| `project`, `task.project` (names on one machine) | `project`, `taskProject` | `booster` |
| `notes[].context` | `contexts`, by the time of the words | `booster` |
| `rank`, `local`, `pullRequest` | the same | `booster` |
| `mark`, and `mark` in `yours` | `mark`, `markRefused` | `booster` |
| `sentBack` | the same | `booster` |
| `closed.how`, `.session`, `.verdict`, `.done` | `closed` | `booster` |
| `joined`, with the cards as they were | the same | `booster` |
| `fresh`, `shared`, `archived` | follow from other things; in no file | none |
| a field that kalfa does not know | `unknown`, by its name | `booster` |
| **Topic:** `id`, `made`, `name`, `about`, `yours`, `schema` | the same; `schema` becomes 2 | kalfa |
| topic's `key`, `project`, `local` | as on a card | kalfa, `booster`, `booster` |
| **Deferred item:** `summary`, body, `condition` | `title`, `body`, `condition` | kalfa |
| `created`, `closed` | `made.at`, `closed.at`; a day stays a day | kalfa |

`ready` is kalfa's because it is the proof of the Operator's yes, and the machine
is part of it, since only that one starts the work. `rank` is not, because the
order of the column is the board's. The mark is an agent's remark that a card is a
duplicate or built already. It waits for a click on the board, and no command of
kalfa acts on it.

Times are text to kalfa and go through unchanged. 50 of the 55 cards have times
with nine digits behind the second, which a JavaScript date would cut to three.
booster finds what it keeps for a card by exactly that text, and knows by
`ready.at` whether a card was given to an agent before. A cut time would start work
a second time.

**booster's state folder keeps what may not leave the machine or concerns only its
running.** `cards-here.json` had no card in it on 2026-12-18. It holds the name of
the machine, the time of the last sort, the ids of 43 cards that came from an older
file, the last answer to where the cards lie (10 Projects), and 46 asides, each of
a card that is there. An aside is what a card has of another Project than its own:
46 have what the window showed, 2 have session titles. `cards-starts.json` says
which cards an agent got (2) and which wait (0). Both files stay where they are and
in their form. They are keyed by ids and times that the move does not change.

**No word of a Local project stands in a Shared file.** booster keeps this rule
with its asides and goes on doing so, because it alone knows which Project the
window showed. kalfa adds what it can check: a key in a Shared Note that is not a
Shared project's is refused, and a session in a Shared project neither reads nor
names a Note of the Local home. kalfa cannot judge the words themselves. So a Note
goes from the Local home to the Shared one only with `--operator`, after booster or
the command has shown its whole text, and only while its version is the one shown.
booster's sort keeps its separate runs for Shared and Local Notes.

### The kind of work

Since 2026-12-22 a Note and a Task can name their kind of work in the field
`kind`: `small`, `screen`, `structure`, `direction` or `research`. The form of the
design before the build follows from it, so it goes from the Note to the Task and
into the first prompt of the worker (`--kind`). It is optional, and nothing is
derived for work without it. A kind that the Operator gave a Note is in its
`yours`, as the title is.

An older kalfa refuses a file with this field, so it needs a number of the home of
its own, 8. That number does not say that a home has moved to Notes: from 7 on a
home has. A home goes to 8 only with the first file that names a kind. Until then
a machine with an older kalfa takes in everything, and from then on it keeps its
last state until its upgrade. A home that its cards still hold at 6 refuses a
kind.

### Where a Note lies

| Of | Folder | Travels |
|---|---|---|
| a project | `notes/` in its layer | as the project does |
| no one repository, and true everywhere | `notes/` in the Personal layer | in the Shared home, yes |
| a folder in no repository, or nothing | `notes/` at the root of the Local home | never |

The first and the last exist today; the second is new and takes the deferred items
of the Personal layer (2 on 2026-12-18). The command calls them `--layer project`,
`personal` and `machine`. In a Local project `--layer personal` names the local
Personal layer, as for every record. A Note with no project is not put into the
Personal layer by itself (decided): its words come from a folder of which nobody
said that it may be shared, and one that stayed by mistake is moved with one step,
while one that was sent cannot be called back.

## The commands

| Command | What it does |
|---|---|
| `kalfa planner note add` | adds a Note in `inbox`, or with `--state deferred [--when …]`; the body on stdin |
| `kalfa planner note change <id>` | sets the fields it names; `--state done` and `dropped` need `--result` |
| `kalfa planner note list` | the open Notes that the session sees; `--state`, `--all`, `--layer`, `--everywhere`, `--folder` |
| `kalfa planner note show <id>` | one Note whole |
| `kalfa planner note apply` | several changes from a JSON document on stdin, for booster |
| `kalfa planner note migrate` | the move of the old files |

The names follow the Operator's decision for the whole CLI (decided, ADR 0007): a
command is `kalfa <module> <command>` for people and agents alike, with no short
form, and an old name is an alias for a while. The step that gives the older
commands their names is built before this design, so `note` has its lasting name
from its first release and booster never changes the call.

**`kalfa defer` ends** (decided). It would be a second name for Notes in one
state, and the Operator decided against short names. `kalfa planner note add --state
deferred` takes the place of its `add`, and a change to `done` or `dropped` that of
`take` and `drop`; the skill `/defer` stays and runs these. Until the last step the
old command works on Notes, and its JSON keeps its shape, since booster reads it.
**`kalfa notes` ends** as well, once no booster writes files itself (decided). It
only names folders, which the list of Notes then does.

The session start has one line in place of the count of deferred items: how many
Notes are in the inbox, deferred and ready, per layer, and how many have a
condition. The permission list gets `note list`, `note show` and `note add`.
`note change` is not on it, because the same command closes a Note. The memory
search finds Notes where it found deferred items: open ones rank as Long-term
memory, closed ones as the archive.

### The JSON contract

These documents have the number that all of kalfa's have, `schema: 2`. New
documents do not raise it, and a booster that reads 2 today goes on reading the
others. An absent value has no key.

`kalfa planner note list --json` prints one document with everything the board needs, so
that one run fills it. booster runs it outside every repository with `--everywhere
--all`, where it sees both homes:

```json
{
  "schema": 2,
  "machine": "laptop",
  "notes": [
    {
      "id": "3f9a01bc",
      "version": "b1946ac92492d234",
      "layer": "project", "key": "github.com/example/shop", "shared": true,
      "state": "deferred",
      "words": [{ "text": "Dark mode?", "written": "2026-01-05T09:12:44.123456789Z" }],
      "title": "Dark mode for the settings pages",
      "body": "Waits for the redesign.",
      "goal": "…", "doneWhen": "…", "kind": "screen", "topic": "77aa00ff",
      "condition": "the redesign is live",
      "yours": ["title"],
      "task": { "id": "feat-dark-mode" },
      "ready": { "at": "…", "machine": "laptop" },
      "closed": { "at": "…", "result": "…" },
      "made": { "at": "…", "machine": "laptop" },
      "booster": { "schema": 1, "rank": 1.5 }
    }
  ],
  "topics": [{ "id": "77aa00ff", "version": "…", "layer": "project", "key": "github.com/example/shop", "shared": true, "name": "Looks", "yours": [], "made": "…" }],
  "places": [{ "layer": "project", "key": "github.com/example/shop", "shared": true, "dir": "/…/notes", "form": 2 }],
  "problems": []
}
```

Of these, `id`, `version`, `layer`, `shared`, `state`, `words`, `yours` and `made`
are always there; `words` and `yours` can be empty. The example shows every field
at once, which no real Note has. A topic has the same without `state` and `words`,
and an `about`. `machine` is the name that kalfa gives this machine in `ready` and
`made`; booster takes the one of the host, which can be another, and compares
`ready.machine` with this one. `places` names the folder of every Agent's
repository and of every project with Notes, the Personal layers and the place of
what is of no project. booster watches them for a sign that
something changed and then asks again; it reads no file in them. `form` is the form
that is written there: 1 before the move, 2 after it.

`kalfa planner note list --folder <path>`, which can be given several times, adds
the place of the project in each folder, also of one with no Note and no Agent. A
place then has `folders`, the absolute paths of those that belong to it. A folder
in no repository, or one that is gone, belongs to the place of this machine. With
this booster learns where the Notes of each of its Projects lie, which
`kalfa notes` tells until it ends.

`kalfa planner note show <id> --json` prints `{ schema, note }`. `kalfa planner note add --json`
and `change --json` print the same with the Note as it is now, its new version
included.

`kalfa planner note apply --operator --json` reads

```json
{
  "schema": 2,
  "changes": [
    { "add": { "id": "5c00d1e2", "key": "github.com/example/shop", "words": [{ "text": "…" }] } },
    { "change": "3f9a01bc", "base": "b1946ac92492d234", "set": { "state": "ready", "condition": null, "booster": { "schema": 1, "rank": 2 } } },
    { "remove": "90ab12cd", "base": "…" },
    { "topic": "77aa00ff", "base": "…", "set": { "name": "Appearance" } },
    { "topic": "88bb11cc", "set": { "key": "github.com/example/shop", "name": "Payments" } }
  ]
}
```

and prints `{ schema, notes, topics }` with what it changed. `set` names only what
changes, `null` takes a field away, and `booster` is replaced whole. The document
is one change: all of it is written in one commit, or nothing. A merge of cards, a
topic that goes to Ready and a new order of Ready each touch several files, and
half of one would show a card twice or not at all. kalfa sets the time of `ready`,
of `closed` and of new words, so booster takes them from the answer. A `key` in
`set` moves the Note to that project. A move between the two homes has to be the
only change of its document, since no commit spans both.

- **What can be set.** An `add` takes the fields that a `set` takes: `state`,
  `title`, `words`, `body`, `goal`, `doneWhen`, `kind`, `topic`, `condition`,
  `yours`, `task`, `booster`, `key`, `layer`, and `result`, which becomes
  `closed.result`.
  `ready`, `closed` and `made` are kalfa's. A topic takes `name`, `about`, `yours`,
  `booster`, `key` and `layer`.
- **A base.** `change` and `remove` need one. A `topic` without a base makes the
  topic, and repeats as an `add` does. A topic is removed as
  `{ "remove": "topic-<id>", "base": "…" }`, and has that name in a conflict too,
  with `topic` in place of `note`. An `add` whose id another Note has is refused
  with the exit code 1, and so is a change of a file that cannot be read, which is
  never reported as `gone`.
- **The expected home.** An `add`, a `change` and a `topic` can say beside the
  `base` in which home the caller expects the text to land, `shared` or `local`:

  ```json
  { "change": "3f9a01bc", "base": "b1946ac92492d234", "expectedHome": "local", "set": { "goal": "…" } }
  ```

  Between the list and the `apply` a `kalfa sync add` can make the project Shared,
  and the text would then go to the other machines without the question to the
  Operator. The `base` does not show it, since the file moves with the same text.
  So kalfa compares the home under the same lock, for the place where it would
  write the file, also when the change names none. Without the field nothing is
  compared, and neither is a change that writes nothing, such as a repeated `add`.
  The field names what the Operator was shown: after a conflict it becomes another
  one only with their yes, never from the Note in the answer.
- **Words.** An entry of `words` can bring its `written`, which then stays as it is:
  words that are merged, or were written while kalfa did not answer, keep their
  time. Two new entries of one Note never get the same time.
- **The place.** Without a `key` a new Note is this machine's. `layer` is for
  `personal` and `machine`; a `key` beside it goes into the file, since the folder
  does not say it. A Personal layer named from outside every repository is the one
  of the Local home.
- **A yes from another machine.** A `set` of `ready` on a Note that is ready
  already changes nothing on the machine that `ready.machine` names. On another
  one it needs `--operator` too, and gives `ready` anew with this machine and the
  time of now, since only the machine named there starts the work. A yes that names
  no machine stays as it is: it can be of this one, and a new time would start the
  work twice.
- **What follows from the state.** The condition goes when a Note goes to the inbox
  or to ready, and the yes when it leaves ready for the inbox or is deferred. A
  closed Note keeps both.
- **`yours`.** With `--operator` kalfa lists there what the change gives, and takes
  off what it empties; a `yours` in the `set` replaces the list instead. `place`
  covers the topic, the state `deferred` and its condition.
- **The homes.** `apply` writes to both homes only when it runs outside every
  repository, as booster does. A move from the Shared home to this machine needs
  `--operator` as well, since it takes the Note from the other machines. A topic is
  in the same home as each Note that names it.

booster's core gives `--operator` only for what the Operator did in its window. For
its sort, and for an agent that runs `booster card`, it leaves the flag out, and
kalfa then refuses what an agent may not change.

A stale `base` gives the exit code 3 and `{ schema, conflicts: [{ id, why, note }] }`
on stdout, where `why` is `changed` or `gone` and `note` is the Note as it is now.
A home other than the expected one gives the same with the `why` `home`, without a
`note` for what is new. It is looked at once no `base` of the document is stale.
Any other refusal has the exit code 1 and one line on stderr, as every command
does. The commit messages and the error lines name ids and fields, never a text.

## Two writes at once

Every write goes through kalfa, under the lock of the home that it holds for every
record. So one write never sees half of another. What is left is a writer that
decided on an old state. Each Note has a `version`, the start of the SHA-256 of its
file. booster names the version it has read as `base`, and kalfa compares it under
the lock. When it differs nothing is written, and booster gets the current Note and
makes the Operator's change on it, or shows both texts where the same one changed
on both sides. booster does this today with the times of the files and up to five
tries. `kalfa planner note change` without `--base` sets its fields on the Note as it is at
that moment, so an agent that sets a title and an Operator who changes the goal
both keep what they wrote.

The sync moves the live files under the same lock. A change that booster sends
after a sync therefore meets the new version and not the old file, and the watch of
the folders tells booster of the rest. A Note changed on two machines is merged by
git as before. The file has one field per line, so changes of fields that do not
touch each other join; anything else stops the sync, and a person joins the two
texts. The sync now also parses each Note of a merge, so one that nobody could read
stops it as well.

**A text is never lost between the two programs** (decided). booster shows a new
Note at once and keeps its text in the state folder until kalfa has answered. It
chooses the id, so a repeat after a timeout finds the Note there and adds no second
one: an `add` with an id that exists and the same words succeeds and changes
nothing. Without kalfa, or while a conflict blocks the home, the board shows what
it read last, takes new notes into that folder, says so, and sends them later.

## Why a command per write now

ADR 0004 rejected a command of kalfa for each write of a note for two reasons:
every change would start a process, and kalfa would own a form that only booster
uses. The second no longer holds, since kalfa reads the form, shows it and writes
it itself. For the first, ADR 0004 gives no measurement. On 2026-12-18 a command
that reads took 0.14 to 0.15 s on the machine in use, and one that adds an item with its commit
0.15 to 0.20 s in a fresh home. The Operator does not wait for it, because the
board draws the change first. Behind other writes it can take up to the lock's
limit of 5 s.

The four rules of ADR 0004 for files that another program writes beside kalfa are
then needed only for an older booster: the unfinished names, the second look at a
changing note, the notes that wait for the next commit, and the check before a
moved file is removed. They go away with the last step. Two other ways were
rejected. With both programs writing the files, the rules on who may change what,
on Local words and on the form would be built and tested twice, in two languages.
With a service of kalfa that stays running there would be no start of a process,
but a thing to start, watch and upgrade for a gain of a tenth of a second.

## The move of what is there

**One release of kalfa reads both forms, and the number of the home says which one
is written.** Today the first write of a newer kalfa raises the number of its home
(6 now). That would lock out the other machine on the day of the upgrade, before
anybody moved anything. So kalfa tells two numbers apart: the one it knows (7) and
the one the home has. In a home with 6 everything goes on as before: booster writes
cards, `kalfa defer` writes its items, and `kalfa planner note` reads both as Notes but
refuses to write, with the reason. Only the move raises the number to 7, and from
then on every write is a Note. A home with no card, topic or deferred item in it is
raised by its first write, since nothing there can be lost. Another change of a
file form that is due in that time waits for the move.

`kalfa planner note migrate` shows what would move and changes nothing. With `--yes` it
does this for each home, under its lock:

1. It stops when a file cannot be read, an id would be there twice or a merge is
   unfinished, which `kalfa sync drop` puts off. A machine whose kalfa does not
   know the number 7 is only named. Each machine
   says in its ref which number it knows, in a new key (`knows`) of the format file that an
   older kalfa passes over. The number of the ref's own files stays 6, since an
   older kalfa reads no ref with a newer one. A machine without the key counts as too old.
2. It copies the old files, `cards-here.json` and `cards-starts.json` to a backup
   outside the home. The backup stays on the machine, and nothing deletes it.
3. It converts each file in memory, converts the result back, and compares that
   with the original, field by field. One difference stops the whole move.
4. It writes all Notes, removes the old deferred files and raises the number, in
   one commit.
5. It reads the home again and compares with the state before: the ids, the number
   in each state, a hash over all words with their times, the topics with their
   Notes, and the asides and starts that name a Note that is there.

It runs from outside every repository where there are two homes, since it writes
both, and looks at both before it changes either. It prints counts and ids;
`--titles` adds the titles, for the Operator's own screen. The backup is in
`note-backups/` of kalfa's data folder, and `move.json` in it is written before the
home is touched. So the next run knows one that was killed, and finishes it or,
with the other way, takes it back.

**A machine has two names, and the move turns the one into the other.** booster
takes the name of the host, once, and keeps it in `cards-here.json`; kalfa's name
is a machine setting, or the host's without one. Each starts a ready card only
where the card has its own name for the machine, so a name that is not translated
is work that never starts. The move knows both names of the machine it runs on. A
card of another machine counts as translated when its name is the kalfa name of a
machine with a ref in the Shared home, but for the name of this one: a host that is
called as kalfa calls this machine is another host. Any other name is told in the
dry run. A ready card with such a name stops the move until the Operator names the
machine with `--machine <name on the card>=<kalfa's name>`; in `made`, and in the
yes of a card that is not ready any more, the old name stays as it is. The backup
keeps the pairs, so `--back` gives each card the name it had, and a Note that is
new since gets booster's name of its machine. Cards inside `joined` are booster's
and keep the name of the host.

Later becomes `deferred` without a condition. An open deferred item becomes
`deferred`, a dropped one `dropped`, and a taken one `done`. What a taken item
became stands only in the message of the commit that took it, and for all four that
commit is in the history of the Local home, from before their projects were shared.
So the move reads the histories of both homes and puts it into `closed.result`.
With the counts of 2026-12-18, 55 cards and 30 items become 85 Notes: 26 in the
inbox, 33 deferred, 2 ready, 24 done and none dropped, with 5 topics.

**The way back** is `kalfa planner note migrate --back`, until the last step of the Plan.
A Note that nobody changed since returns from the backup byte for byte. A changed
or a new one is written in the old form: with words it becomes a card, without
words a deferred item. What the old form has no field for goes into the card under
the key `kalfa`, which booster keeps without knowing it, or into a comment at the
end of a deferred item, and the next move reads it from there. Each such field
stands beside what the old form alone says of it, and counts only while the file
still says that: what booster or `kalfa defer` wrote since is never undone. A Note
of no project is a card in any case, since no deferred item lies there, and one
with words whose id has a dash is a deferred item, since booster reads no such card.
The number returns to 6, the one exception to the rule of ADR 0004 that it is never
lowered; it is safe because each kalfa that read the home with 7 reads one with 6 too.

**The second machine holds nothing up** (decided by the Operator on 2026-12-18,
when the move was first built to wait for it): it syncs when it needs to, and what
it lacks is a notice and no condition, neither of the move nor of the first Note in
a Shared home. It is upgraded when it is next used. Until then:

- *An older kalfa* does not take in a home with a newer number. It keeps its last
  state, goes on writing there, and says that it must be upgraded. After the
  upgrade the two histories are joined. A card or item that only one side touched
  since joins by itself. One changed there in the old form and moved here is a
  conflict that a person ends on the second machine, and until then only its sync
  waits. That is the price of not waiting; cards that nobody changed there cost
  nothing.
- *An older booster* on a moved home shows each Note as a card that a newer booster
  wrote and changes none of them. A card that it adds is a file in the old form.
  kalfa reads it as a Note, `kalfa doctor` names it, and its first change or the
  next `migrate` converts it.

**The order of the releases.** Each step leaves a state that works, with all
versions before it:

1. kalfa reads both forms and knows 7. It is installed on the machine in use, and
   nothing looks different.
2. booster works by the `form` of a place: with 1 it reads and writes files as
   today, with 2 it uses `kalfa planner note`. It is installed there too.
3. The move runs on the machine in use. The other one gets both programs when it is
   next used, and its sync brings the Notes.
4. kalfa and booster drop the old forms, `kalfa notes`, `kalfa defer`,
   the rules for a second writer, and `--back`.

Moving on the first start of a new version was rejected, as it was for the Task
Records in ADR 0004: it touches what is in use, so a person reads the dry run
first. Writing both forms for a while was rejected because two copies that can both
change need a rule for which one is right.

## What this changes in the other ADRs

In ADR 0002 the deferred list of the Module `plans` becomes the state `deferred` of
a Note. It stays work and no memory, private, and only reported. In ADR 0004
booster's notes are no longer files that kalfa carries without reading, the
command per write that it rejected is the only way to write, and the format number
of a home covers Notes. Which home a Note is in, the boundary between the two and
the one remote stay as they are. In ADR 0001 a Module is no longer opt-in by
definition. `CONTEXT.md` gets the terms Core Module, Optional Module, Planner,
Note, Words and Topic, and loses Deferred item.
