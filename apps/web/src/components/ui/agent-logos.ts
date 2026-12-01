/**
 * Each agent kind's mark, as it stands wherever a kind is shown. A maker's logo is used only where its maker's terms are
 * known to allow it, in its own shape and inks (pi, OpenCode). Every other kind wears a drawing of alpacawork's own that
 * takes nothing from its maker's logo, told apart by its shape first and its colour second, and the agent's name is said
 * beside it or as its label:
 *
 *   claude    a pen's nib          Anthropic asks for its approval before a logo is used
 *   codex     an open book         OpenAI's Blossom is the company's mark, not Codex's
 *   agy       a floating diamond   Google asks for its permission before a product icon is used
 *   grok      a hammer             no Grok Build logo is published for use
 *   copilot   an aeroplane         GitHub retired the goggled face; its current logo is GitHub's name with Copilot's
 *   opencode  a terminal's prompt  where OpenCode's logo does not fit (AGENT_LOGOS); one colour, the text's
 *
 * pi's small mark is its badge (https://pi.dev/favicon.svg, offered in https://pi.dev/press-kit for compact badges): its
 * two inks for a light and a dark ground, its 560-unit paths set into 18 of the 24 units so that its cells land on whole
 * pixels at 16px. pi's badge and logo are by Earendil Inc., whose site and repository (https://github.com/earendil-works/pi)
 * are under the MIT License:
 *
 *   Copyright (c) 2026 Earendil Inc.
 *   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 *   documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 *   rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
 *   persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice
 *   and this permission notice shall be included in all copies or substantial portions of the Software.
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 *   WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 *   COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 *   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
import type { BuiltinAdapterId } from "@alpacawork/contract/agent-adapters";

/** `fill` is a colour for each ground (light-dark); a path without one takes the text's. */
type Path = { d: string; fill?: string };
/** An own drawing's colour: one lightness on each ground, so no kind stands out over another. */
const hue = (degrees: number) => `light-dark(oklch(54% 0.14 ${degrees}), oklch(76% 0.12 ${degrees}))`;

/** In 24 × 24 units, readable from 12px up. */
export const AGENT_MARKS: Readonly<Record<BuiltinAdapterId, readonly Path[]>> = {
  claude: [{ d: "M7.5 1H16.5L20.5 11.5 12.9 23V14.2A2.5 2.5 0 1 0 11.1 14.2V23L3.5 11.5Z", fill: hue(45) }],
  codex: [{ d: "M11 5.6C8.4 3.9 5.2 3.4 1.2 3.6V19C5.2 18.8 8.4 19.3 11 21ZM13 5.6C15.6 3.9 18.8 3.4 22.8 3.6V19C18.8 18.8 15.6 19.3 13 21Z", fill: hue(275) }],
  agy: [{ d: "M12 1 20.5 9 12 17 3.5 9ZM12 19.2C15.3 19.2 17.5 19.9 17.5 21S15.3 22.8 12 22.8 6.5 22.1 6.5 21 8.7 19.2 12 19.2Z", fill: hue(180) }],
  grok: [{ d: "M13.4 0.7 21.5 8.8 20.8 15.2 17.3 13.1 15.6 11.4 5 22 2 19 12.6 8.4 9.2 4.9Z", fill: hue(95) }],
  copilot: [{ d: "M12 1.2C13.2 1.2 14 2.6 14 4.2V8.6L22.8 14.2V17L14 14.6V18.8L16.8 20.9V22.8L12 21.6 7.2 22.8V20.9L10 18.8V14.6L1.2 17V14.2L10 8.6V4.2C10 2.6 10.8 1.2 12 1.2Z", fill: hue(340) }],
  pi: [{ d: "M16.5 12H12V7.5H3V3H16.5ZM21 21H16.5V12H21ZM7.5 21H3V7.5H7.5V12H12V16.5H7.5Z", fill: "light-dark(#111111, #f6f6f6)" }],
  opencode: [{ d: "M2.7 6.4 4.6 4.5 12.1 12 4.6 19.5 2.7 17.6 8.3 12ZM12.5 17.6H21.5V20.2H12.5Z" }],
};

/**
 * The logos a place with room shows instead (AgentMark's `roomy`), as published, each at a fixed size and in its own inks.
 *
 * - pi's primary logo (https://pi.dev/logo.svg), one set of inks for either ground, without its file's empty margin.
 * - OpenCode's (https://opencode.ai/brand, the transparent variants: one ink for a light and one for a dark ground, the
 *   inner shade a part of it). Its maker asks for at least 16 × 20px with 8px clear on every side. A trademark of Anomaly.
 */
export const AGENT_LOGOS: Readonly<Partial<Record<BuiltinAdapterId, { viewBox: string; size: string; paths: readonly Path[] }>>> = {
  pi: { viewBox: "165.29 165.29 469.43 469.43", size: "size-4", paths: [
    { d: "M165.29 165.29H517.36V400H400V282.65H165.29Z", fill: "#F09082" },
    { d: "M165.29 282.65H282.65V400H400V517.36H282.65V634.72H165.29Z", fill: "#4D9ABF" },
    { d: "M517.36 400H634.72V634.72H517.36Z", fill: "#F1BE58" },
  ] },
  opencode: { viewBox: "0 0 240 300", size: "h-5 w-4", paths: [
    { d: "M180 240H60V120H180V240Z", fill: "light-dark(rgb(31 31 31 / 0.2), rgb(238 238 238 / 0.28))" },
    { d: "M180 60H60V240H180V60ZM240 300H0V0H240V300Z", fill: "light-dark(#1f1f1f, #eeeeee)" },
  ] },
};
