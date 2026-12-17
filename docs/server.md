# Run the AI on another PC

Set up alpacawork on a different PC from the one you usually use (such as a Linux PC without a screen) so the AI works there. On your usual PC, connect to it from the app. You can open the same alpacawork from your phone too.

## 1. Install Tailscale on both PCs

Install [Tailscale](https://tailscale.com/) (free for personal use) on both the PC that runs the AI and your usual PC, and log in with the same account. This lets you connect from anywhere using only your own devices.

## 2. Install on the PC that runs the AI

Paste the text below into Claude Code or Codex on that PC. The AI installs alpacawork, prepares it for connections from other devices, and tells you the address to connect to at the end.

```text
Read the guide below, install alpacawork on this PC, and set it up so I can connect from the alpacawork desktop app on another PC. At the end, tell me the address to connect to.
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

To install it yourself, install Node.js 24.16 or later, run `npm install -g alpacawork` and `alpacawork setup`, and then follow "Connect" in the [setup instructions](../skills/alpacawork/references/setup.md#connect) to prepare connections from other devices.

## 3. Connect in the app

Open the app on your usual PC, choose "Connect to AI running on another PC", and enter the address you were given (in the form `https://my-pc.example.ts.net`). First-time setup continues inside the app.

## When it doesn't connect

Check that the PC running the AI is awake and that both PCs are logged in to Tailscale with the same account. If it still doesn't connect, see [Troubleshooting](troubleshooting.md).
