# Preparing the user's Mac (once)

Only the user can turn this on. Ask for it in one message with the public key and the network name filled in, and say what it allows: this PC can log in to the Mac as that user.

1. The user, on the Mac: System Settings → General → Sharing → Remote Login: on, for their own account only.
2. The user, in the Mac's Terminal, adds this PC's public key (`cat ~/.ssh/id_ed25519.pub` here; the `.pub` file, never the private one):

   ```sh
   mkdir -p -m 700 ~/.ssh && echo '<public key>' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys
   ```

3. You, on this PC, once the user has given the Mac's name on the private network and their account name (`whoami` there). Add to `~/.ssh/config`:

   ```
   Host user-screen
     HostName <name or address>
     User <account>
   ```

4. Compare the fingerprint the first `ssh user-screen` shows with the one the user reads out (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the Mac), then accept it.
5. Check it: `ssh -o BatchMode=yes user-screen "zsh -lc 'backclip recording get'"` answers with `state`. `command not found` means backclip's command is not installed there: its own skill says how.

The performance record needs a diagnostic release of alpacawork (`--kind diagnostic` on `alpacawork deploy`), given at every switch. Pages that were open during the switch record again after a reload.
