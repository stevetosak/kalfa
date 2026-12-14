---
title: "Introspection: kalfa finds repeated patterns in the session transcripts and proposes fixes"
description: "A proposed Module that measures how the agents work from all session transcripts, lets a model test the top findings on their evidence, and proposes changes of rules, skills and Modules that the Operator accepts or refuses."
type: plan
status: proposed
topics: [agents, tooling]
---

kalfa holds the rules, skills and Modules that the agents work with, but nothing
in it looks at how that work goes: where the time goes, which steps repeat, what
fails again and again. The transcripts have that. A measurement by hand on
2026-12-14 over one week of sessions found that more than half of the work time
was verification, and that the slowest CI job had become almost three times as
long in one day. A Module would find such a pattern by itself and propose a fix.

The tools that exist were compared on 2026-12-14. Claude Code's `/insights`
reads up to 200 sessions a run and has no measure of time. agentsview (MIT,
local) finds failures, retries and edit churn without a model, but it counts all
shell commands as one category, so it cannot tell tests from other work, and its
advice knows no kalfa rule. The others see only corrections or tokens, need a
paid API or have a licence that does not fit. The recommended way is a Module of
kalfa's own on the transcript reader and the price table that it has; the
detection rules of agentsview can be taken over where they fit.

The Plan was deferred by the Operator on 2026-12-14. The Operator brings it
back; no date or condition starts it.

Three limits hold for every part. kalfa only proposes, and the Operator says yes
to each change. No transcript text goes to a service other than the one that the
sessions use already, or into a repository. Nothing is paid for without the
Operator's yes.

## 1. The open decisions

**Done when:** the three decisions are in an ADR, each with its reason.

- [ ] Decide the way in a grill: a Module of kalfa's own (recommended), agentsview as the base, or `/insights` by hand.
- [ ] Decide whether a model may read excerpts of transcripts through Claude Code, on the plan that the sessions use.
- [ ] Decide when it runs: by hand until the first result was seen and weekly after that (recommended), or only by hand.

## 2. Measure, without a model

**Done when:** one command prints the findings over all projects from the real transcripts, and they show the share of verification and the slow CI job that the measurement of 2026-12-14 found by hand.

- [ ] The transcript reader gives each tool call its time, a class of command (test, CI wait, build, proof by hand, kalfa), its failure and its repeats.
- [ ] A command prints the findings per project and per week, with the change against the weeks before.

## 3. Propose

**Done when:** a run on the real transcripts gives proposals that name their evidence and the rule, skill or Module they change, and the Operator has seen them.

- [ ] A model reads the top findings with their evidence and compares them with the rules, skills and Modules that exist.
- [ ] Each proposal has its place in the Memory home, with the Operator's yes or no; a refused one does not come back.

## 4. Follow

**Done when:** for one accepted fix, the same number was measured before and after it, and the result stands beside the proposal.

- [ ] After a fix, the number that led to it is measured again and reported.
- [ ] The weekly run, when the Operator chose it in part 1.
