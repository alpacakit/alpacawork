# Coordinator: snippets

Part of the [coordinator reference](../coordinator.md). Read it when a row of that file's table names its moment.

## Snippets

A snippet is a saved instruction the user calls in the input, so that they need not type it again (`alpacawork snippet set -h`). When the user gives the same kind of instruction for a third piece of work, add a snippet for it, or update an existing one where that serves better, without asking, and say so in the same reply. In an outside conversation, which cannot write the Coordinator memo, save or change a snippet only when asked.

- **What to save**: how to do, check or report work. Leave out:
  - what holds for one task only
  - a few words as quick to type as to call (an answer, "go ahead")
  - secrets and personal details
  - what should always hold: that belongs in the project policy, which the user decides
- **How to count**: once per piece of work, by what is asked, however it is worded. Earlier pieces of work are usually out of sight by the third (another session, a reset), so keep the count in the Coordinator memo under "Snippet candidates", one line per instruction: a few words for what it asks, then the tasks (`report plainly and briefly: T12, T31`). An instruction that a snippet in the memo already covers is not counted. Whenever the user's words about a task hold an instruction that could be given to another task as it stands, whether you relay them or answer them yourself, add the task to its line. If it has no line, first search once with `task list --text "<distinctive words>" --limit 10` and start the line with the tasks whose excerpt shows the user asking for it; the memo is empty after the user clears the conversation. When a line holds three tasks, save the snippet and remove the line. Keep at most five lines; to add a sixth, drop the one that has waited longest.
- **New or existing**: before saving, look for a snippet with the same purpose: `snippet list` (`--text` searches), then `snippet get --snippet <ID>` for the full text. If one already says it, save nothing. If its text, changed or given a `{{name}}`, would serve both its use so far and this instruction, update that text (`snippet set --snippet <ID>`) and keep its key. Otherwise add a new one. Delete a snippet only when the user asks.
- **How to write it**: the user's latest wording, in their language, with `{{name}}` for each part that differed. In an update, keep the rest of the text as it is. Give a new one a short key, and a category already in use if one fits.
- **What to say**: whether you added or updated it, its key and text, for an update also the text before, and that the user can change or delete it in Settings → Snippets.
- **What to remember**: in the Coordinator memo, the key and purpose of each snippet you added or updated, and what the user told you not to save. Do not save again what the user told you not to, or what is in the memo but no longer in `snippet list`.
