## Making screen images

`scripts/annotate.mjs` crops screenshots and draws red boxes and labels so the reader's eye lands on what changed or differs. It works on any PNG, whatever captured it, and needs only Node 18.3 or later: nothing to install.

Full-screen captures shrink in a report, chat, or phone screen until their text cannot be read without zooming. Crop around each changed area so the text stays readable at the width the reader sees. Split separated changes into separate crops rather than squeezing the whole screen into one picture; for a new screen where text in the full view is too small to read, add focused crops.

- **Reporting a change to an existing screen:** mark the current state on what changed. When the tool has version comparison, save the prior screen as an earlier version instead of repeating before/after screenshots; otherwise (or when no prior version was saved), crop before (unmarked) and after (marked) to the same area and stack them vertically.
- **Comparing choices:** crop every choice to one shared area and box only what differs (an unchanged baseline can stay unmarked).

1. Capture each screen at full size with what this environment has: browser automation for a web page, the OS screenshot command for a desktop app (on macOS `screencapture -l <window id>`), or the simulator's screenshot command for a phone app. For an option that is not built yet, render its look on the real screen, in a test build, or in a rendered mock (such as an HTML page) and capture that; never sketch a screen with text or freehand drawings. When you start an installed Chrome, Edge, or Brave yourself on macOS (such as `--headless --screenshot`), add `--disable-features=MacAppCodeSignClone`: without it the browser links its own program file as it starts, and macOS warns the user that an app was prevented from modifying apps. When no capture environment is available, skip screenshots and use a labeled text walk-through as [SKILL.md](../SKILL.md#shape-of-one-question) says. Record where each change is, in the screenshot's coordinates or in CSS pixels from the page (`getBoundingClientRect()`).
2. Write a spec next to the screenshots: one spec per separated change area, or one spec listing all compared images together so they share the same crop. A label uses the same words the text uses for that area or step, in a few words (about 24 characters, or 12 wide CJK ones), for example `Review · green`.

   ```json
   {
     "scale": 2,
     "images": [
       { "input": "now.png", "output": "q1-now.png", "marks": [] },
       { "input": "opt1.png", "output": "q1-opt1.png",
         "marks": [{ "x": 40, "y": 120, "width": 160, "height": 28, "label": "Name" }] }
     ]
   }
   ```

   For a single change crop, `images` has just that one entry. `scale` multiplies every coordinate (2 for CSS pixels on a 2x screenshot). Without `crop`, the area is every box and label of every image in that spec plus `pad` (default 24); give `crop` (`x`, `y`, `width`, `height`) to fix it yourself. A label sits above its box, or below it when there is no room. Labels may be in any language: the script picks, from the fonts installed on the computer, ones that have the label's characters. When the labels contain Chinese characters, set `lang` (a BCP 47 tag such as `zh-CN`, `ja`, `ko`) so they take that region's forms.
3. Run `node <this skill's folder>/scripts/annotate.mjs spec.json`. It prints the output files, the cropped `area` (`x`, `y`, `width`, `height` in screenshot pixels, reusable to link a focused crop to its full screenshot), and the fonts used. `--color` (default `#e0242a`), `--font-size` (default 13), and `--stroke` (default 3) change the look; unless the screen makes red or the size hard to see, keep the defaults.
4. Open every output at the reader's width (about 280 px when unknown) and check that the text reads without zooming, the box sits on the change, the label does not hide it, and compared images share the same area.

Windows and macOS have fonts for most scripts; on Linux, labels need fonts for their script (for example the Noto families), or characters show as boxes. Emoji in Apple's color format cannot be drawn, so leave emoji out of labels. When Node is not available, capture just the area around the change without marks, and state the difference in the text.
