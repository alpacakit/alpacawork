# Stills from the recording

`frames.json` in the folder gives the file (`path`) and the time (`at.iso`) of each still. Look at a few spread over the stretch first, then the ones around the moment.

## A closer look at a moment

For a movement or a short freeze, take the seconds around it close together, into a folder of their own:

```sh
node "$S/stills.mjs" "$D/close" --from <3 seconds before> --to <5 seconds after> --every 200ms --width full
```

One call covers at most 5 minutes and 60 stills.

## When it fails or is not complete

| Answer | Meaning | What to do |
|---|---|---|
| Exit code 4, `short: true` | Part of the stretch was not recorded | Use what came; `start` and `end` say which part it is |
| Exit code 2 | Nothing was taken | `error.hint` says what to do |
| `app_not_running` | backclip is not open on the Mac | Ask the user to start it |
| An error of `ssh` | The Mac was not reached | [setup.md](setup.md) |
| `Stills are left on the Mac` | The copy there could not be deleted | Delete that folder over `ssh` once the Mac answers |

`backclip recording get` lists the stretches still kept (`recorded`), and `backclip clip frames -h` every option: `ssh user-screen "zsh -lc 'backclip recording get'"`.
