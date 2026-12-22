## Marking screen recordings

In a recording the user's eye has nowhere to land, and Playwright's video does not even show the mouse. Mark a recording the way [screen images are marked](screen-images.md): the pointer and a ring where it pressed, a red box labelled with the area’s name on what to look at, a caption saying what happens at each step, and a zoom when the thing is small. `scripts/video-marks.mjs` notes all of these while Playwright records, without touching the recording; `scripts/annotate-video.mjs` then draws them over it in the look of `annotate.mjs`. Because the recording stays clean, a wrong label or time is fixed in the spec and drawn again, not recorded again.

1. Record with Playwright, at the viewport's size so the text stays sharp. Keep one scene per recording, a few steps long.

   Make it for a person who has never seen this screen and watches it once, shrunk into a chat window about 800 px wide. For every step that person does three things, one after another: reads the caption to learn what to watch, follows the pointer with their eye to where it goes, and looks at what changed until they understand it. A script does a whole step in a fraction of a second, so each of the three gets lost: a caption that appears as the action starts is read after the action is over; a pointer that jumps, or sweeps in from a corner, reads as a cut, and the eye loses it; a result replaced before it is read was never seen; a box shown for a moment flashes instead of pointing. So give each its own time: let the caption be read before its action, move the pointer as a hand would, slowly enough to follow, and leave each result, box, and caption up until someone new has taken it in. Do not swing the other way: a screen that stands still with nothing new to read feels stuck.

   At that size the page's own text shrinks to about half and cannot be read, so zoom in on what each step asks the viewer to read: a zoom keeps the page's text at its own size when its area, widened or heightened to the video's shape, is no wider than about 800 px of the page. Box both what the pointer acts on and what changes because of it, so the viewer connects the two; when they are far apart, show both boxed on the whole screen first, then zoom in on the change. Let a click's result settle before zooming in on it, rather than moving the view while the page moves. Put the pointer near its first target before the first caption, at least 60 px inside the frame's edges (the drawn arrow is about 30 px wide); the drawing runs from just before the first caption or box to the end of the last one, so the page's loading and that first move are cut, and it ends on the last result. A whole recording script, run with Node where Playwright is installed (replace the folder, the address, and the steps):

   ```js
   import { chromium } from "playwright"; // or "@playwright/test"
   import { openMarkedPage } from "/path/to/alpacawork-betterreport/scripts/video-marks.mjs";

   const viewport = { width: 1440, height: 900 };
   const browser = await chromium.launch();
   const context = await browser.newContext({ viewport, recordVideo: { dir: "videos", size: viewport } });
   const { page, marks } = await openMarkedPage(context); // creates the page; its video starts here
   await page.goto("http://localhost:3000/");
   await page.locator(".row").first().waitFor();             // the page has settled
   const row = await page.locator(".row").first().boundingBox();
   const [x, y] = [row.x + row.width / 2, row.y + row.height / 2];
   const inside = (v, size) => Math.min(Math.max(v, 60), size - 60);
   await page.mouse.move(inside(x + 100, viewport.width), inside(y, viewport.height)); // near the row, inside the frame

   marks.caption("① Hover a row: its card opens");
   await page.waitForTimeout(1500);
   await page.mouse.move(x, y, { steps: 40 });
   await page.waitForTimeout(500);
   const card = await page.locator(".card").boundingBox();
   marks.box(row, "Row", { seconds: 5 });     // without seconds: until marks.clear()
   marks.box(card, "Its card", { seconds: 5 });
   await page.waitForTimeout(2000);
   marks.zoom(card, { seconds: 3 });            // the card's text, readable at 800 px
   await page.waitForTimeout(3000);

   marks.caption("② Click it to open the task");
   await page.waitForTimeout(1500);
   await page.mouse.click(x, y);
   await page.waitForTimeout(800);              // the page has changed
   const task = await page.locator(".task-title").boundingBox();
   marks.box(task, "The task", { seconds: 3 });
   marks.zoom(task, { seconds: 3 });
   await page.waitForTimeout(3000);
   marks.clear();

   const video = page.video();
   await context.close();
   await video.saveAs("raw.webm");
   await marks.save("spec.json", { input: "raw.webm", output: "marked.mp4" });
   await browser.close();
   ```

   The pointer and presses are noted by themselves, so move and click with the real mouse (`page.mouse`); `locator.click()` jumps the pointer straight onto its target. Number captions when they identify ordered steps; label boxes with the area’s name, using the same words as the explanation. Keep labels as short as in screen images.
2. Run `node <this skill's folder>/scripts/annotate-video.mjs spec.json`. It needs Node 18.3 or later and a Chromium-family browser already on the computer: it looks for Chrome, Edge, Chromium, and Brave where they usually install, and `--browser <program>` names any other. Nothing to install. It plays the recording once in real time, so it takes as long as the recording, and keeps only the part from half a second before the first caption, box, or zoom to when the last one ends. `--color`, `--font-size`, and `--stroke` are those of `annotate.mjs`, sized for the video watched 800 px wide, or at its own size when narrower. The browser draws the text, so captions and labels may be in any script, right to left too.
3. To fix a mark, edit `spec.json` (a label, `from`/`to` in seconds, a box, a zoom, or `start`/`end`, the part kept) and run it again. Keep `output` apart from `input`: the clean recording is what every new drawing starts from.
4. The output's extension picks the format: `.mp4` (H.264) plays almost everywhere, chat apps and phones included; `.webm` (VP9) plays in browsers. Use the one the place showing it can play.
5. Watch the output once as that newcomer would, at normal speed and about 800 px wide: each caption is read before its action, each result stays until it is taken in, the text that matters can be read, each box sits on its thing while it is on screen, and the pointer is where the mouse was. Where a browser can open the file, play it there; otherwise look at frames every half second.

When the screen is not a page Playwright can drive, or no Chromium-family browser is installed, send the recording without these marks and let the bullets say where to look and at which second.
