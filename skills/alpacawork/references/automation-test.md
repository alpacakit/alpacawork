# Testing an automation

How to start one real run of a saved automation and report how it ended, only when the user or the request you are working on asks for it. A coordinator can test any automation. An owner or a member can test those of its own project, unless an automation created its task.

A test run (`automation try`) uses the latest saved version, including a draft and an edit that is not enabled yet. It really creates and requests tasks, sends to destinations and calls AI, and it does not count toward the daily limit.

1. Read what the automation does: `alpacawork automation get --automation <A number>`, in `automation.latest`.
   - `docs` describes it.
   - `outsideEffects` lists the ways its program can act directly (network, files, processes). The preview does not hold these back, so when the list is not empty, do step 3 from `docs` before you preview.
2. Preview the run: `alpacawork automation preview --automation <A number> --run`. `preview.operations` lists what the run would do. Entries with `replaced: true` (creating a task, sending and the like) were not carried out. Reads and `agent.run` (a call to an AI) were.
   - When `preview` is `null`, the automation needs an event. Preview again with `--event <ref>`, taking the `ref` from the entry in `events` that suits the test. The run acts on the task or data of that event.
   - When `events` is empty too, tell the requester that no recent event matches, or write one for `--event-file` in the format of `alpacawork.d.ts` (`alpacawork automation types --dir <directory>`).
   - When the preview is refused because the condition declined the event, preview another entry in `events`, or tell the requester why the automation would not run.
3. Say what the run will create, send and call, then go on without waiting for a reply. If any of it is beyond what the request and `docs` lead them to expect, get an answer first; a member returns it to its owner.
4. Start the test when `preview.outcome.state` is `done`: `alpacawork automation try --automation <A number> --preview-hash <preview.hash>`. It uses the event of that preview. With any other state it is refused; tell the requester that state, and `preview.outcome.error` when there is one.
5. Read the run: `alpacawork automation run get --automation <A number> --number <run.number>`. It has ended when `run.state` is neither `waiting` nor `running`. If it is still going when you must reply, give the run number and its state.
6. Tell the requester how it ended (`run.state`, with `run.reason` or `run.error` when it is not `done`), its `run.summary`, and what `run.operations` created or sent.

If `automation try` is refused because a destination is not configured, tell the requester its name. A person registers it, or the screen coordinator does from a URL the user sent (["To register a destination" in Coordinator](coordinator.md#create-or-edit-an-automation)).

## Running an enabled automation now

`automation run now` runs the enabled version once as in normal use, with the same real effects, and counts toward the daily limit. Only a person or the coordinator can use it. When the user asks for a run now, the coordinator says what it will do, starts it, and reports it as steps 5 and 6 say. An owner or a member asked for one returns that to the requester, and does not start a test in its place.
