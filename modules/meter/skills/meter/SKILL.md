---
name: meter
description: Sets the context meter for this session. `/meter off` stops its context notes to the agent, `/meter 300k` moves the compact point, `/meter on` puts the project's compact point back, `/meter auto` turns on Auto mode (in a session that booster or Herdr runs, from 100k a Section close that marks a work switch, a Task close or `kalfa meter reset` resets the session when its turn ends; the meter's `auto` setting turns it on in every such session), `/meter` alone shows the setting. Typed by the Operator only.
disable-model-invocation: true
argument-hint: off | on | auto | <N>k
---

The kalfa `meter` Module answers `/meter` in the prompt hook, before the
prompt reaches the model, so this text is normally never read.

If you read it, the hook did not answer and the setting did not change. Say
so to the Operator in one line, and name the likely cause: the `meter` Module
is not on in this repository's `kalfa.yaml`, the prompt hook is not wired
(`kalfa setup doctor`), or `kalfa setup build` has not run since the Module was turned on.
Do nothing else.
