# Getting stills from the recording

`user-screen` is the name of the user's Mac in this PC's `~/.ssh/config` ([setup.md](setup.md)). backclip answers only on the Mac itself, so every command goes through `ssh`. `zsh -lc` puts Homebrew's folder on `PATH`, which a plain `ssh` command does not have.

```sh
mac() { ssh -o BatchMode=yes -o ConnectTimeout=5 user-screen "zsh -lc '$1'"; }
mac 'backclip recording get'
```

`recorded` lists the stretches you can still ask for. Take one still per 5 seconds for the 5 minutes before the request, then copy them here and delete them there at once:

```sh
R=/tmp/what-just-happened-<task ID>
mac "mkdir -m 700 $R && backclip clip frames --from $(at '-5 min') --to $T --every 5s --out-dir $R" > "$D/frames.json"
scp -q -o BatchMode=yes "user-screen:$R/*" "$D/" && mac "rm -r $R"
```

- `frames[]` in `frames.json` gives the file and the time (`at`) of each still. Look at a few spread over the stretch first, then the ones around the moment.
- One call covers at most 5 minutes and 60 stills. For a movement, ask again for the few seconds around it with `--every 200ms --width full`, or fetch a video with `backclip clip export --from … --to … --out $R/clip.mp4`.
- Exit code 4 with `short: true` means part of the stretch was not recorded; `start` and `end` say which part you got. Exit code 2 did nothing; `error.hint` says what to do. `app_not_running` needs the user to start backclip.
- Only read. Do not pause or resume the recording, change settings, use `--copy` or `--open`, or stop a range the user started: they are using that Mac.
- The full list of options: `mac 'backclip clip frames -h'`.
