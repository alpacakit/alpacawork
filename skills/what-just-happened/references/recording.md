# Stills from the recording

## A closer look at a moment

For a movement or a short freeze, take the seconds around it close together, into a folder of their own:

```sh
node "$S/stills.mjs" "$D/close" --from <3 seconds before> --to <5 seconds after> --every 200ms --width full
```

One call covers at most 5 minutes and 60 stills.

## With a time limit per command

A coordinator's command is stopped after `coordinator_command_seconds`, and nothing is saved here when that happens. More stills take longer, so begin with four, the minute before they began to write:

```sh
node "$S/stills.mjs" "$D/before" --from "$(at -60)" --to "$T" --count 4
```

Keep to about four stills in every call, also where this skill shows longer or closer ones: go back a minute at a time instead of five, and take a closer look at two seconds instead of eight.

## When it fails or is not complete

| Answer | Meaning | What to do |
|---|---|---|
| Exit code 4, `short: true` | Part of the stretch was not recorded | Use what came; `start` and `end` say which part it is |
| Exit code 2 | Nothing was taken | `error.hint` says what to do |
| `app_not_running` | backclip is not open on the Mac | Ask the user to start it |
| An error of `ssh` | The Mac was not reached | [setup.md](setup.md) |
| `The stills could not be copied here` | The connection broke after they were taken | Take them again |
| Stopped midway, with no answer | Nothing was saved here. The Mac finishes and deletes its own copy | Take fewer stills at a time |

`backclip recording get` lists the stretches still kept (`recorded`), and `backclip clip frames -h` every option: `ssh user-screen "zsh -lc 'backclip recording get'"`.
