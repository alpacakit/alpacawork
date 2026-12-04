# Owner: members and children

Part of the [owner reference](../owner.md). Read it when a row of that file's table names its moment.

## Asking a member

1. Place it: `agent assign --task <your ID> --role member --expected-responsible-revision <your placement's revision> --expected-task-hash <hash>`, with the AI chosen as [the request procedure](../request.md) says (`--ai-stack`, `--placed-as`). Take the member's placement ID and revision, and the next hash, from the reply.
2. Ask it: `task request --task <your ID> --agent <placement ID> --instruction-file <file> --expected-placement-revision <revision> --expected-task-hash <hash>`. Write the request as [the request procedure](../request.md) says, and name the checklist items it reviews with `--review C5,C6` ([Checklists](../checklist.md#send-results)). Members you need at the same time can each be placed and asked before you end the turn.
3. End the turn (["Waking and waiting" in the owner reference](../owner.md#waking-and-waiting)). When the member's Run ends, you are woken; read its result with the `run get` command in the launch prompt.
4. Take the result as "Receiving a child's result" below says for `--decision`: send a fix or the next piece of work to the same member with `task request --agent`, or release it with `agent release` once you need it no more. When the next look must start without the earlier conversation, place another member or add `--new-conversation` ([the request procedure](../request.md)).

## Creating children and requesting work

- A child that has only been created is a plan (not started, with no owner). Before you request work from it, assign it an owner with `agent assign`. A task with no owner cannot be put to work, and no children can be created under it.
- When the user asks this task for an additional result, it arrives as an ordinary instruction to you. Decide whether children are needed as ["Choosing who does the work" in the owner reference](../owner.md#choosing-who-does-the-work) says. Only you (this task's owner) can create children.

## Receiving a child's result

Your done report adopts each completed direct child's latest result whose acceptance is still open. A reply of `later` or a request with `continue` leaves it open. Before reporting done, record any result you set aside with `task decide --task <child> --decision dropped --cause <reason>`.

When following up on the result of a member or a child's owner, or releasing a member after their result, give `--decision` using the meanings in `task request -h` or `agent release -h`. Choose one `--cause` for fix, redo or dropped, `--aspects` when they help, and `--note` for one line on what went wrong (required for `other`). When stopping a child and dropping its result, include `--decision dropped` and `--cause` on that stop. Taking a review's advice is adopting the review. Use `alpacawork run summary --run <ID>` when you need to verify what a Run tested or produced.

- Use `task request --decision adopted` to accept the result and give another instruction.
- Use `task request --decision continue` to ask for more work or a different task while leaving the result undecided.
- If you have decided to use the result as delivered, choose `adopted`. If you are still deciding, choose `continue`.

- You receive a child's result after its request closes, together with everything else that has arrived by then. Receipt does not wait for other requests to close. For acceptance, verify before you report the end whether the results of your children and members meet your done conditions (for how to verify, see ["Checking a result against the request" in "Saving, recording and checking results"](../records.md#checking-a-result-against-the-request)). If something is missing, have the same agent fix it with `task request`.
- A request to a child also stays open while that child has a question open ([Waking](../lifecycle.md#waking)).
- For a failed child, you decide first: have the same owner retry with `task request`, or stop the child with `task report --task <child> --state stopped`. Two cases appear in the user's turn ([Waking](../lifecycle.md#waking)) and are decided by the user: a child that stopped for one of these reasons (a limit, a delivery whose receipt is unknown, a failure to launch, a missing configuration), and a failed request that the user made directly to that child. If retrying does not fix it, ask the user.
- If a child is put on hold or taken off hold while your request to it is open, a notice wakes you. A hold means the user has set the task aside. Decide whether to wait or to go on with other work.
