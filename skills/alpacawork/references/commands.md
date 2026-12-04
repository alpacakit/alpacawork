# Commands by purpose

Part of the [alpacawork skill](../SKILL.md). Read it when you look for the command for what you want to do; each command's `-h` has the description and Access.

| What you do | Command |
|---|---|
| Create a task | `task new` |
| Read a task | `task get` |
| Change a title or field values | `task update` |
| See the tree or search for tasks | `task list` |
| Set or clear dependencies (tasks that must finish first) | `dependency set --task X --after Y,Z`, `dependency clear --task X` |
| Move a task | `task move` |
| Request work | `task request` |
| Answer a question | `task answer` |
| Judge a result or accept a review | `task decide` |
| Report a state, ask a question, stop a task, or put a task on hold | `task report` |
| Record (including urgent notes) | `task comment` |
| Read the returns and notices that arrived | `task returns` |
| Assign, hand over or release an agent | `agent assign`, `agent handover`, `agent release` |
| List unfinished Runs | `run list` |
| Read a Run's result or stop a Run | `run get`, `run stop` |
| Set or correct the tasks an exchange on the screen is shown under (coordinator) | `coordinator message set` |
| Read or change personal settings (such as the language for the user) | `settings get`, `settings set` |
| Read, add, change or delete the snippets the user calls in the input | `snippet list`, `snippet get`, `snippet set`, `snippet delete` |
| Read the fields a task writes (ID, maximum length, how to write) before writing values | `field get` |
| Read, create, change or delete field definitions; choose the fields a project uses | `field list`, `field set`, `field delete`, `field use` |
