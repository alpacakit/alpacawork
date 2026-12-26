# Testing an automation

How to start one real run of a saved automation and report how it ended, when the user or the request you are working on asks for it. A coordinator can test any automation; an owner or a member can test those of its own project, unless an automation created its task.

A test run (`automation try`) uses the latest saved version, including a draft and an edit that is not enabled yet. It really creates and requests tasks, sends to destinations and calls AI, and it does not count toward the daily limit.

1. Preview the run: `alpacawork automation preview --automation <A number> --run`. Task writes, sends and `coordinator.run` are only listed, in `preview.operations`; an AI called with `agent.run` really runs.
   - When `preview` comes back as `null`, the automation needs an event: pass the `ref` of one entry in `events` with `--event <ref>`, or your own event with `--event-file` ([step 3 of "Create or edit an automation" in Coordinator](coordinator.md#create-or-edit-an-automation) gives its format).
2. Compare the listed actions with what you were asked to do. If they reach further than the requester would expect, get an answer before you start the run; a member returns this to its owner.
3. Start it: `alpacawork automation try --automation <A number> --preview-hash <preview.hash>`.
4. Read it with `alpacawork automation run get --automation <A number> --number <run.number>` until it has ended, then tell the requester how it ended and what it created or sent.

When it is refused because a destination is not configured, name the destination and ask the person to register it.

`automation run now` is not a test: it runs the enabled version once and counts toward the daily limit. Only a person or the coordinator can use it, so use it only when the user asks for a run now.
