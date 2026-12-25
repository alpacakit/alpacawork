# Reading the performance record

`scripts/timeline.mjs` prints one line per sample. A sample covers about 5 seconds; none is recorded while nobody touches the page, while it is hidden, or for a page opened with `?agent=1`.

| Column | Meaning | Look closer when |
|---|---|---|
| `page` `width` `screen` | Which open page, its width in CSS pixels, and what it showed | |
| `did` | Kinds of operation, in order. `scroll` is one gesture | |
| `fps` `worst` | Frames per second in the 2 seconds after each operation, and the longest gap between two frames (ms) | `worst` over 100 |
| `long` | Number of tasks over 50 ms on the page's main thread, and the longest (ms) | the longest is over 100 |
| `input` | Longest time from a press or key to the next paint (ms) | over 200 |
| `api` | Number of server reads and writes, average wait for an answer to begin, and the part of it the server's handler took (ms) | the wait is over 300 |
| `dom` | Elements on the page | far more than in other lines |
| `cpu` `free` | The server PC in that minute: average/highest CPU use and lowest free memory (percent) | `cpu` near 100, `free` under 10 |

`-` means not recorded or not supported by that browser: Safari, the iPhone included, reports no `long`, and some versions no `input`.

## Where the time went

| What you see | Look at |
|---|---|
| `long` or `worst` high, `api` low | The page: rendering, layout, a large list. `details.render` in the JSON splits long frames into work before rendering, rendering, and style and layout |
| The server's part is most of the `api` wait | The server's handler: queries and files it reads |
| `api` wait high, the server's part small | Outside the handler: the network (a phone, a VPN), or a server too busy to begin. If `cpu` is high or several pages waited at once, suspect the busy server |
| `cpu` near 100 or `free` low | The PC was loaded by other work, such as tests. Reproduce on a calm PC before blaming the code |
| `input` high, `long` low | The wait was after the handler: `details.input` splits it into delay, processing and presentation |
| Nothing stands out | What the user felt may be movement or order rather than speed: look at the recording, 200 ms apart |

Each number is a sum or a highest value over the sample, so it does not say which operation or which address caused it. Reproduce the operation to learn that.

What is not recorded: the CPU and memory of the user's Mac, other apps' performance, and requests made from the command line.
