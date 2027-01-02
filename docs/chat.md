# Use it from Claude Code or Codex

You can also operate alpacawork from a Claude Code or Codex conversation.

## Getting started

Put `/alpacawork` in front of only the first request in the conversation (`$alpacawork` in Codex).

```text
/alpacawork tell me about each task awaiting review, briefly, one at a time
```

From then on, the AI in that conversation acts as the point of contact (the coordinator). In the input box on the alpacawork screen, you don't need `/alpacawork`.

The work you request is carried out by the AI that owns each task, so closing the conversation does not stop it. Questions and reports arrive under "Awaiting review" on the screen.

## Examples of task requests

| To | Example of what to ask |
| --- | --- |
| Request a task | `make a task to fix the login screen bug and start it` |
| See tasks awaiting review | `tell me about each task awaiting review, briefly, one at a time` |
| Ask how tasks are going | `tell me how the tasks are going` |
| Find a task | `find the task that fixed the README` |
| Answer a question | `for T12's question, go with option 2` |
| Ask for a fix | `make the button text in T12 shorter` |
| Mark as done | `I checked T12. Mark it done` |
| Put on hold or stop | `put T12 on hold`, `stop T12` |
| Create a project | `make ~/code/shop a project` |

You can point to a task by its number (such as T12) or by words from its title. The same requests work in the input box on the screen.

## Operating alpacawork itself

| To | Example of what to ask | Command |
| --- | --- | --- |
| Open the screen | `open the screen` | `alpacawork open` |
| Check whether it is running | `check whether it is running` | `alpacawork status` |
| Change a setting | `run at most 4 AIs at once` | — |
| Change the primary model | `use opus for tasks normally` | — |
| Refresh the model list | `refresh the Codex model list` | — |
| Change the project policy | `add "use opus for design work" to the project policy` | — |
| Change the policy for every project | `add "reply briefly" to the global policy` | — |
| Save a snippet (text called in the input box with `;` and its key or first words) | `save "Have another agent review it" as the snippet review` | — |
| Update to the latest version | `update to the latest version` | `alpacawork deploy npm:alpacawork` |
| Stop, start or restart | `restart alpacawork` | `alpacawork stop`, `start`, `restart` |
| Uninstall | `uninstall alpacawork` | `alpacawork uninstall`, then `npm uninstall -g alpacawork` |

Changes to settings, models and the policies can also be requested in the input box on the screen. Stopping, restarting and uninstalling cannot be done from the input box on the screen. For the other commands, run `alpacawork -h` ([Reopen, stop, update and uninstall](manage.md)).
