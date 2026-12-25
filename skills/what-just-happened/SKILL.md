---
name: what-just-happened
description: Fetch for yourself what the user's screen looked like and how fast it was shortly before they sent an instruction, then find what to improve and fix it. Use when the user points at something they just saw or did ("that was slow just now", "it jumped when I scrolled", "fix what I just ran into") without attaching a screenshot or steps. It lines up the backclip screen recording of their Mac with what alpacawork recorded about its own screen and server. Skip it when the instruction already contains everything needed.
---

# what-just-happened

The user operates, notices something, and only then types. Look at the minutes before the instruction arrived instead of asking them to describe or repeat it.

| Source | Shows | Kept |
|---|---|---|
| backclip on the user's Mac, over ssh | The whole screen of that Mac, any app | 1 hour unless its settings say otherwise |
| `alpacawork host history` | How smooth an alpacawork screen was, the kinds of operation, how long its server answers took; CPU and free memory of the server's PC | Screen: the last 2 MB, about 2 to 4 hours of use. PC: 7 days |

| When | Read |
|---|---|
| Fetching the stills, or a closer look at a moment | [references/recording.md](references/recording.md) |
| The instruction is about speed or smoothness, or a number in the record needs explaining | [references/performance.md](references/performance.md) |
| The Mac cannot be reached, or the release does not record its screens | [references/setup.md](references/setup.md) |

## 1. Save both before anything else

Both disappear while you work, so save them before reading code or planning.

1. **Take the time from the request.** It says "the records as of `<time>`, when the request was accepted". That is a little after the user pressed send, and the event is before they began to type. With no such line, use the time of the request in the task's records.
2. **Make a private folder** outside the task folder and any repository. The stills show everything that was on the screen. Repeat these lines in every shell call that uses them.

   ```sh
   T=2026-11-24T09:05:00Z                       # the time from the request
   D=~/.cache/what-just-happened/<task ID>; mkdir -p "$D" && chmod 700 "$D"
   at() { date -u -d "$T $1" +%Y-%m-%dT%H:%M:%SZ; }   # GNU date
   ```

3. **Save the performance record** of the 30 minutes before, and print it as one line per sample:

   ```sh
   alpacawork host history --from "$(at '-30 min')" --to "$(at '+1 min')" > "$D/history.json"
   node <this skill's folder>/scripts/timeline.mjs "$D/history.json"
   ```

4. **Save the recording** of the 5 minutes before, as `references/recording.md` says.

If one source is missing, go on with the other and say in your report which one was missing and why. When the Mac was never set up, or the release does not record its screens (`recording false`), `references/setup.md` says what to ask the user.

## 2. Find the moment

- Compare the stills with the words of the instruction. If they do not match, go back 5 minutes at a time: a long instruction takes minutes to type, and it can wait before it is accepted.
- Match the two sources by time. A sample's line covers the seconds before its time, and an operation is seldom exactly on a still, so expect a difference of a few seconds.
- Several screens can be open. Choose the lines by width and by the screen named in them. A narrow one (about 400) is a phone, which has no recording.
- Write down what the user did, what they saw and when. State what you could not see instead of filling it in.

## 3. Find the cause and fix it

- List every fault you can see in that stretch that belongs to the instruction, not only the first.
- **Reproduce it before fixing**: the same steps, width and amount of data, on test data. The record tells what was slow, seldom why. When nothing was recorded, reproduce from the instruction and the stills and measure there; in alpacawork's repository `e2e/perf/README.md` lists the tools.
- Measure the fix the same way as the reproduction. The user's record from the past is not a baseline to compare a test run with.

## 4. Report and clean up

- Say what you saw, at what time, and what you changed. Show a still only when the user needs it to judge, cropped to the place in question, and never send one to an outside service unless the user asks.
- Keep `$D` until the fix is checked, note its place in the task's values, then delete it.
