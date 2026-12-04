# Opening the screen and starting or stopping alpacawork

Part of the [alpacawork skill](../SKILL.md). Read it when a row of that file's table names its moment.

- When the user asks you to open the screen, run `alpacawork open`. It opens the screen in this PC's browser for the user, or prints the URL and what to do where no browser can be opened; tell the user the URL, and the printed instruction when there is one.
- When the user asks you to stop, start or restart alpacawork on this PC, run `alpacawork stop`, `alpacawork start` or `alpacawork restart`. Inside a Run (the screen's coordinator included) they are refused; there, tell the user to type the command in a terminal or to ask Claude Code or Codex opened outside alpacawork.
- When you open the alpacawork screen yourself to check something, add `?agent=1` to the URL. Without it, the task you open is marked as read for the person, who then misses what is new.
