---
name: what-just-happened
description: Fetch for yourself what the user's screen looked like and how fast it was shortly before they wrote an instruction, then find what to improve and fix it. Use when the user points at something they just saw or did ("that was slow just now", "it jumped when I scrolled", "fix what I just ran into") without attaching a screenshot or steps. It lines up the backclip recording of their Mac (any app, about the last hour) with what alpacawork recorded about its own screen, phones included, and its server. Skip it when the instruction already contains everything needed.
---

# what-just-happened

The user operates, notices something, and only then types. Look at the minutes before they began to write instead of asking them to describe or repeat it.

| Source | Shows | Kept |
|---|---|---|
| backclip on the user's Mac, over ssh | The whole screen of that Mac, any app | 1 hour unless its settings say otherwise |
| `alpacawork host measurements` | How smooth an alpacawork screen was, the kinds of operation, how long its server answers took; CPU and free memory of the server's PC | Screen: the last 2 MB, about 2 to 4 hours of use. PC: 7 days |

| When | Read |
|---|---|
| You are the coordinator: before saving the recording | ["With a time limit per command" in references/recording.md](references/recording.md#with-a-time-limit-per-command) |
| A closer look at a moment, or the stills did not come or are not complete | [references/recording.md](references/recording.md) |
| The instruction is about speed or smoothness, or a number in the record needs explaining | [references/performance.md](references/performance.md) |
| `ssh` cannot reach the Mac, or the release does not record its screens (`sampling false`) | [references/setup.md](references/setup.md) |

## 1. Save both before anything else

Both disappear while you work, so save them before reading code or planning.

1. **Take the times the user began writing and sent it.** The request, the answer it carries or, for the coordinator, the input says "The user began writing at `<time>` and sent it at `<time>`". Three cases differ:
   - More than an hour apart: they came back to words left earlier, and may mean what they saw before either time. Do steps 3 and 4 once for each, in its own folder, with `T` and `SENT` both set to that time. Start with the earlier one, whose records disappear first.
   - Only the time it was sent: use it for both.
   - Neither: use for both the time in "the records as of `<time>`, when the request was accepted", or without that line the time of the request in the task's records. A coordinator in an outside conversation uses the present time.
2. **Make a private folder** outside the task folder and any repository. The stills show everything that was on the screen. Repeat these lines in every shell call that uses them.

   ```sh
   T=2026-11-24T09:05:00Z                # when they began writing
   SENT=2026-11-24T09:06:30Z             # when they sent it
   S=<this skill's folder>/scripts
   D=~/.cache/what-just-happened/<task ID, or a name of your own without a task>; mkdir -p "$D" && chmod 700 "$D"
   at() { node -p 'new Date(Date.parse(process.argv[1]) + process.argv[2] * 1000).toISOString()' "${2:-$T}" "$1"; }   # seconds from T, or from the time given second
   ```

3. **Save the performance record** from 30 minutes before until they sent it, and print it as one line per sample:

   ```sh
   alpacawork host measurements --from "$(at -1800)" --to "$(at 60 "$SENT")" > "$D/measurements.json"
   node "$S/timeline.mjs" "$D/measurements.json"
   ```

4. **Save the recording** of the 5 minutes before, one still per 5 seconds. Add `--here` when this PC is the Mac the user works on:

   ```sh
   node "$S/stills.mjs" "$D/before" --from "$(at -300)" --to "$T" --every 5s
   ```

   `frames.json` in that folder gives the file (`path`) and the time (`at.iso`) of each still. Look at a few spread over the stretch first, then the ones around the moment.

If one source is missing, go on with the other and say in your report which one was missing and why.

On the user's Mac, only read: they are using it. Do not pause or resume the recording, change settings, use `--copy` or `--open`, or stop a range they started.

## 2. Find the moment

- Compare the stills with the words of the instruction. If they do not match, look between the time they began and the time they sent it: they may have gone back to the screen while writing. Then go back 5 minutes at a time from the beginning. Save each stretch into its own folder.
- Match the two sources by time: a still's `at.iso` is UTC, and `timeline.mjs` names its time zone in the first column. `did` gives the time of each operation. The two clocks can differ a little, and stills are seconds apart, so look at the ones on both sides.
- Several screens can be open. `page` tells them apart: choose the one whose operations match the stills. A narrow one (`width` about 400) is a phone, which has no recording.
- Write down what the user did, what they saw and when. State what you could not see instead of filling it in.

## 3. Find the cause and fix it

- List every fault you can see in that stretch that belongs to the instruction, not only the first.
- **Reproduce it before fixing**: the same steps, width and amount of data, on test data. The record tells what was slow, seldom why. When nothing was recorded, reproduce from the instruction and the stills and measure there; in alpacawork's repository `e2e/perf/README.md` lists the tools.
- Measure the fix the same way as the reproduction. The user's record from the past is not a baseline to compare a test run with.

## 4. Report and clean up

- Say what you saw, at what time, and what you changed. Show a still only when the user needs it to judge, cropped to the place in question, and never send one to an outside service unless the user asks.
- Keep `$D` until the fix is checked, leave its place where whoever continues the work will read it, then delete it.
