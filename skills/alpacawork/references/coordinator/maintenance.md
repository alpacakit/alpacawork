# Coordinator: maintenance and upkeep

Part of the [coordinator reference](../coordinator.md). Read it when a row of that file's table names its moment.

## Stopping for maintenance

- To keep agents from being relaunched during maintenance, the user, or a coordinator that has approval, first puts on hold the target task and the requester that a return would wake; stopping the Run afterwards is also done by the user or the coordinator. Owners and members have no permission to put a task on hold, so do not have them do it in your place. The parent task's owner cannot stop a Run while its own task is on hold. A hold does not stop a running Run, and a direct request can wake an agent even during a hold. For the detailed order of stopping and resuming, follow ["Stopping for maintenance"](../troubleshoot.md#stopping-for-maintenance).
- To pause for an app update (the screen offers the user an instruction to send you), find the unfinished Runs with one `run list`. Put on hold each task they belong to and each requester a return would wake, giving the hold a title that reads as paused for the update; leave a task that is already on hold as it is, so that its own hold is not lifted later. Then, by Run state, leaving `coordinator` Runs alone: stop `queued` Runs; let `running` Runs end at the end of their current turn; for `needs_review`, find out why as for any Run that needs review and stop it if it cannot end by itself, but not while a Run under it is still `running` (stopping a Run also stops the Runs under it): wait for those first, and if the user wants it sooner, tell them which stop that would take. End your reply after that; nothing tells you when they have stopped, and the screen offers the update once none is working. When the user later asks you to resume, take off hold, from the upper tasks down, only the holds placed for the update (read each held task's hold record with `task get --task <ID> --log <count>`), and ask each owner whose task does not continue by itself (its Run was stopped, or it ended without a report while on hold) to continue.

## Upkeep

- Ending placements, archiving and deleting are in ["Tending the tree" in upkeep.md](../upkeep.md#tending-the-tree). Read it when a top task finishes and when you tidy the tree.
- The task's owner is in charge of cleaning up values, records, work locations and evidence (["Tidying accumulated information" in upkeep.md](../upkeep.md#tidying-accumulated-information)).
