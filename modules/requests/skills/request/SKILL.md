---
name: request
description: Asks another Agent for work it owns, and works the requests of this session's Agent, through kalfa request threads (ADR 0005). Use when a prompt starts with "kalfa request <id>", when the session start lists request threads, or when the work needs a change in a repository or live system that another Agent owns, or a decision that needs its context.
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
4. Do the work under this Agent's own rules: a step that needs the Operator's
   yes (infrastructure, payments, secrets) still waits for it.
5. Answer with the proof: `kalfa request answer <id>` with what was done and
   its proof on stdin (the merged commit, the live object, the command and its
   output).

Work that is not this Agent's: drop it with the owner's name,
`kalfa request drop <id> "<why; whose it is>"`.

## Check

A prompt "kalfa request <id>: Agent … answered …": read the answer, then check
its proof yourself (the commit is on the default branch, the live object holds
the change). Then `kalfa request done <id>`, or `kalfa request reply <id>` with
what is still missing. A question: `kalfa request reply <id>` with the answer.
