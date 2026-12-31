import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The screen's values and part looks have one home each (styles/tokens.css, styles/motion.css, components/ui). This
// reads every source file and counts, per rule and file, what is written outside that home. design-steps.ceilings.json
// lists what stays and why; a file it does not list may have none. To rebuild it after counts change (reasons are kept),
// run in apps/web: `DESIGN_STEPS_UPDATE=1 pnpm exec vitest run tests/design-steps`, then give each new file its `why`.

const src = fileURLToPath(new URL("../src/", `file://${__filename}`));
type Source = { file: string; text: string };
const sources: Source[] = readdirSync(src, { recursive: true, encoding: "utf8" })
  .map(name => name.replaceAll("\\", "/")).filter(name => /\.(tsx?|css)$/.test(name)).sort()
  .map(file => ({ file, text: readFileSync(src + file, "utf8") }));

const VALUE_HOMES = ["styles/tokens.css", "styles/motion.css"];
/** The screen's measures (rows, columns, headers) are declared here; a rule elsewhere must not set them again. */
const MEASURE_HOME = "styles/layout.css";
const MEASURE = /^--(layout|header)-/;
/** Names a surface or a frame declares where it stands, for what is inside it. */
const LOCAL_NAMES = /^--(surface|corner|pane-inset$|hang$)/;
/** Spacing steps in Tailwind's 4px units (2 4 6 8 12 16 20 24 32px), with none and the 1px line. */
const SPACING_STEPS = new Set(["0", "0.5", "1", "1.5", "2", "3", "4", "5", "6", "8", "px"]);
const SPACING_PX = new Set(["0", "1", "2", "4", "6", "8", "12", "16", "20", "24", "32"]);
/** The utilities that take a colour. */
const COLOUR_UTILITY = "(?:text|bg|fill|stroke|border(?:-[trblxyse])?|ring(?:-offset)?|outline|decoration|divide|caret|placeholder|from|via|to)";
/** Tailwind's own colours, which no theme of the screen changes. */
const OWN_PALETTE = new RegExp(`(?<![\\w-])${COLOUR_UTILITY}-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\\d+)(?![\\w-])`, "g");
/** The colours that say a state, a change or what can be pressed (components/ui/tone.ts). */
const MEANING = "(?:accent|turn|working|done|stopped|error|warn|todo|new|sent-back)";
/** One of them let through: `bg-error/15`, `text-(--sent-back)/60`, or mixed with `transparent`. */
const SEE_THROUGH = [
  new RegExp(`(?<![\\w-])${COLOUR_UTILITY}-(?:${MEANING}(?:-[a-z]+)*|\\((?:--)?(?:color-)?${MEANING}[\\w-]*\\))/(?:\\d+|\\[[^\\]]*\\])`, "g"),
  new RegExp(`color-mix\\((?:[^()]|\\([^()]*\\))*?var\\(--(?:color-)?${MEANING}(?:-[a-z]+)*\\)(?:[^()]|\\([^()]*\\))*?transparent(?:[^()]|\\([^()]*\\))*?\\)`, "g"),
];
const TYPE_STEPS = ["micro", "xs", "sm", "base", "read", "md", "lg", "xl", "seal", "display", "display-compact", "heading", "figure", "figure-compact"];

type Declaration = { property: string; value: string; selectors: string[] };
type Stylesheet = { declarations: Declaration[]; preludes: string[] };

const stripCss = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "");
const stripScript = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
const strings = (text: string) => stripScript(text).match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? [];

/** Every block's prelude and every declaration with the preludes around it. Brackets and strings are kept whole. */
function parse(css: string): Stylesheet {
  const text = stripCss(css), declarations: Declaration[] = [], preludes: string[] = [], stack: string[] = [];
  let buffer = "", depth = 0, quote = "";
  const flush = () => {
    const statement = buffer.trim();
    buffer = "";
    if (!statement) return;
    if (statement.startsWith("@apply")) declarations.push({ property: "@apply", value: statement.slice(6).trim(), selectors: [...stack] });
    else if (!statement.startsWith("@")) {
      const at = statement.indexOf(":");
      if (at > 0) declarations.push({ property: statement.slice(0, at).trim(), value: statement.slice(at + 1).trim(), selectors: [...stack] });
    }
  };
  for (const char of text) {
    if (quote) { buffer += char; if (char === quote) quote = ""; continue; }
    if (char === '"' || char === "'") { quote = char; buffer += char; continue; }
    if (char === "(" || char === "[") depth++;
    if (char === ")" || char === "]") depth--;
    if (depth > 0) { buffer += char; continue; }
    if (char === "{") { const prelude = buffer.trim().replace(/\s+/g, " "); preludes.push(prelude); stack.push(prelude); buffer = ""; }
    else if (char === "}") { flush(); stack.pop(); }
    else if (char === ";") flush();
    else buffer += char;
  }
  return { declarations, preludes };
}

/** The custom properties the two value files name, and the screen's measures. */
const SHARED = new Set(sources.filter(({ file }) => VALUE_HOMES.includes(file) || file === MEASURE_HOME)
  .flatMap(({ file, text }) => parse(text).declarations.map(({ property }) => property)
    .filter(property => file !== MEASURE_HOME || MEASURE.test(property)))
  .filter(property => property.startsWith("--") && !property.includes("*") && !LOCAL_NAMES.test(property)));

const isCss = (file: string) => file.endsWith(".css");
const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(match => match[0]);
const inStrings = (text: string, pattern: RegExp) => strings(text).flatMap(part => all(part, pattern));
const plain = ({ file, text }: Source) => isCss(file) ? stripCss(text) : stripScript(text);
const declared = ({ file, text }: Source) => isCss(file) ? parse(text).declarations : [];
const written = ({ property, value }: Declaration) => `${property}: ${value}`;

/**
 * What in a part's source sets a size, a line height or a letter spacing other than by choosing a step: a named or
 * numbered `leading-*`/`tracking-*`, a step with a line height after a slash (`text-base/7`), a size in brackets
 * (`text-[15px]`, `text-[length:…]`), a bracketed property (`[line-height:1.7]`), or a value written into a style. A
 * style that copies another element's measured value (`lineHeight: style.lineHeight`) is a copy, not a value.
 */
function ownType(text: string): string[] {
  const stepped = new RegExp(`(?<![\\w-])(?:[\\w-]+:)*(text-(?:${TYPE_STEPS.join("|")})/[^\\s"'\\x60]+)`, "g");
  return [
    ...text.matchAll(/(?<![\w-])(?:[\w-]+:)*((?:leading|tracking)-[^\s"'`]+)/g),
    ...text.matchAll(stepped),
    ...text.matchAll(/(?<![\w-])(?:[\w-]+:)*(text-\[[^\]]*\])/g),
    ...text.matchAll(/(\[(?:font-size|line-height|letter-spacing|font):[^\]]*\])/g),
    ...text.matchAll(/\b((?:fontSize|lineHeight|letterSpacing|font)\s*:\s*(?:["'`]|\d))/g),
    ...text.matchAll(/(\.style\.(?:fontSize|lineHeight|letterSpacing|font)\s*=\s*(?:["'`]|\d))/g),
    ...text.matchAll(/(@apply[^;]*\b(?:leading|tracking)-[^\s;]+)/g),
    ...text.matchAll(/(setProperty\(\s*["'](?:font-size|line-height|letter-spacing)["'])/g),
  ].map(match => match[1]!).filter(name => !/^text-\[(?:var\(--|#|color:)/.test(name));
}

/** A label's box and the marks laid over a picture or a corner: one line, as tall as their letters. */
const OWN_TYPE: Record<string, string[]> = {
  "features/coordinator/label-style.ts": ["leading-none"],
  "features/reader/TaskMedia.tsx": ["leading-none"],
  "features/reader/turns/TurnFlow.tsx": ["leading-none"],
  // The external link's mark is sized by the letter it follows; a label's strut takes the text's own size.
  "styles/base.css": ["font-size: 0.85em"],
  "styles/parts.css": ["line-height: normal"],
};
/** A script sets a box-shadow only to take one off a still copy, to copy a surface's own, or for the flash's ring. */
const SHADOW_SCRIPTS = ["features/reader/departure.ts", "lib/motion.ts"];

const RULES: Record<string, (source: Source) => string[]> = {
  /** A second system of names beside the shared one. */
  "legacy-names": ({ text }) => all(text, /--(?:inbox|app)-[\w-]*/g),
  "raw-color": source => VALUE_HOMES.includes(source.file) ? [] : [
    ...all(plain(source), /(?<![\w&-])#(?:[\da-fA-F]{8}|[\da-fA-F]{6}|[\da-fA-F]{3,4})(?![\w-])|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[\d.]/g),
    ...isCss(source.file) ? all(stripCss(source.text), /@apply[^;]*/g).flatMap(rule => all(rule, OWN_PALETTE)) : inStrings(source.text, OWN_PALETTE),
  ],
  /** A colour that means something, made faint on a screen: the wash or line is named in tokens.css. */
  "see-through-meaning": source => VALUE_HOMES.includes(source.file) ? [] : SEE_THROUGH.flatMap(pattern => all(plain(source), pattern)),
  "raw-curve": source => VALUE_HOMES.includes(source.file) ? [] : all(plain(source), /cubic-bezier\(|\blinear\(\s*[\d.]/g),
  "raw-duration": source => {
    if (VALUE_HOMES.includes(source.file)) return [];
    if (isCss(source.file)) return declared(source).filter(({ property }) => /^(transition|animation)/.test(property))
      .flatMap(({ value }) => all(value, /(?<![\w.-])(?:\d*\.)?\d+m?s(?![\w-])/g));
    return [
      ...inStrings(source.text, /(?<![\w-])(?:duration|delay)-(?:\d+|\[[\d.]+m?s\])(?![\w-])|(?<![\w.-])(?:\d*\.)?\d+ms(?![\w-])/g),
      ...all(stripScript(source.text), /\b(?:duration|delay)\s*:\s*[1-9]\d*/g),
    ];
  },
  /** A size, line height or letter spacing that is not a type step. */
  "own-type": source => {
    const found = isCss(source.file)
      ? (VALUE_HOMES.includes(source.file) ? [] : [
        ...declared(source).filter(({ property, value }) => /^(font-size|line-height|letter-spacing|font)$/.test(property)
          && !/^(inherit|initial|unset|0)$|var\(/.test(value)).map(written),
        ...all(stripCss(source.text), /@apply[^;]*\b(?:leading|tracking)-[^\s;]+/g),
      ])
      : ownType(source.text);
    return found.filter(name => !OWN_TYPE[source.file]?.includes(name));
  },
  "own-shadow": source => {
    if (source.file === "styles.css" || source.file.startsWith("styles/")) return [];
    return [
      ...all(source.text, /\b(?:inset-|drop-)?shadow-(?:2xs|xs|sm|md|lg|xl|2xl|inner|\[)|--tw-shadow|box-shadow\s*:/g),
      ...(!SHADOW_SCRIPTS.includes(source.file) && source.text.includes("boxShadow") ? ["boxShadow"] : []),
    ];
  },
  /** A radius, type size or spacing in brackets. */
  "bracket-size": source => isCss(source.file) ? [] : inStrings(source.text,
    /(?<![\w-])(?:rounded(?:-[a-z]{1,2})?-\[[^\]]*\]|text-\[(?!var\(--|#|color:)[^\]]*\]|(?:[pm][xytrblse]?|gap(?:-[xy])?|space-[xy])-\[-?[\d.]+(?:px|rem|em)\])/g),
  "off-scale-spacing": source => {
    const offStep = (text: string) => [...text.matchAll(/--spacing\(\s*([\d.]+)\s*\)/g)].filter(match => !SPACING_STEPS.has(match[1]!)).map(match => match[0]);
    const offLength = (text: string) => [...text.matchAll(/(?<![\w.-])-?(\d*\.?\d+)(px|rem)(?![\w-])/g)]
      .filter(([, size, unit]) => !SPACING_PX.has(String(Number(size) * (unit === "rem" ? 16 : 1)))).map(match => match[0]);
    if (isCss(source.file)) return declared(source).filter(({ property }) => /^(padding|margin|gap|row-gap|column-gap)/.test(property))
      .flatMap(({ value }) => [...offStep(value), ...offLength(value)]);
    return strings(source.text).flatMap(part => [...part.matchAll(/(?<![\w-])-?(?:[pm][xytrblse]?|gap(?:-[xy])?|space-[xy])-(\d+(?:\.\d+)?)(?![\w./%-])/g)]
      .filter(match => !SPACING_STEPS.has(match[1]!)).map(match => match[0]));
  },
  /** A corner that is not one of mark, control, box, surface, full or inner. */
  "old-radius": source => {
    const name = /(?<![\w.-])rounded(?:-(?:t|r|b|l|s|e|tl|tr|br|bl|ss|se|ee|es))?(?:-(?:xs|sm|md|lg|xl|2xl|3xl|pane))?(?![\w-])/g;
    // `cn` names tailwind-merge's groups of classes there, `rounded` among them: not a class on an element.
    if (source.file === "lib/utils.ts") return [];
    if (!isCss(source.file)) return [...inStrings(source.text, name), ...all(stripScript(source.text), /--radius-(?:xs|sm|md|lg|pane)(?![\w-])/g)];
    return declared(source).flatMap(declaration => declaration.property === "@apply" ? all(declaration.value, name)
      : /^border(-[a-z]+)*-radius$/.test(declaration.property) && !VALUE_HOMES.includes(source.file)
        // A width taken off or added to a named corner is that corner's inner or outer edge, not a corner of its own.
        ? all(declaration.value.replace(/(var\([^)]*\)) [-+] [\d.]+px/g, "$1"), /(?<![\w.-])[1-9][\d.]*px|var\(--radius-(?:xs|sm|md|lg|pane)\)/g) : []);
  },
  /** A shared part's look changed from outside it. */
  "part-override": source => {
    if (source.file.startsWith("components/ui/")) return [];
    if (isCss(source.file)) return parse(source.text).preludes.flatMap(prelude => all(prelude, /\[data-slot[^\]]*\]/g));
    return inStrings(source.text, /\[[^\s"'\]]*\[data-slot|data-\[slot=/g);
  },
  /** In a stylesheet `var(--color-*)` is what the root resolved; the surface an element stands on changes the value
   * under it, so a rule reads that one. */
  "css-color-var": source => isCss(source.file) ? all(stripCss(source.text), /var\(--color-[\w-]+/g) : [],
  "redeclared-value": source => {
    if (VALUE_HOMES.includes(source.file)) return [];
    const names = isCss(source.file) ? declared(source).map(({ property }) => property)
      : [...stripScript(source.text).matchAll(/\[(--[\w-]+):|["'](--[\w-]+)["']\s*(?:as [\w.]+\s*)?\]?\s*:/g)].map(match => match[1] ?? match[2]!);
    return names.filter(name => SHARED.has(name) && !(source.file === MEASURE_HOME && MEASURE.test(name)));
  },
  /** A rule outside every layer beats any utility on the element. */
  "unlayered-rule": source => {
    if (!isCss(source.file)) return [];
    const rules = new Set(declared(source).filter(({ property, selectors }) => !property.startsWith("--") && selectors.length
      && !selectors.some(selector => /^@(layer|utility|theme|keyframes|font-face|property|custom-variant)\b/.test(selector)))
      .map(({ selectors }) => selectors.join(" | ")));
    return [...rules];
  },
  /** A fold the browser opens at once, under its own triangle; folds are `Disclosure` (components/ui). */
  "native-disclosure": source => isCss(source.file) ? [] : all(stripScript(source.text), /<(?:details|summary)(?![\w-])/g),
  /** A column's place written by hand: only `ColumnSlot` (features/inbox/column.tsx) is sure to paint its ground. */
  "bare-column-place": source => isCss(source.file) || source.file === "features/inbox/column.tsx" ? []
    : all(stripScript(source.text), /(?<![\[\w-])data-inbox-col(?![\w\]=-])/g),
  /** A rule the browser cannot skip for elements it is not about, so that adding one near the top of the page restyles
   * the whole page: a sibling rule whose subject names nothing (`* + *`), or `:first-child` inside a `:where()` that
   * also holds the ancestor. */
  "page-restyle": source => isCss(source.file)
    ? parse(source.text).preludes.flatMap(prelude => all(prelude, /[+~]\s*\*(?=\s*(?:$|[,):]))|:(?:where|is)\((?=[^()]*>)(?:[^()]|\([^()]*)*?:first-child/g))
    : inStrings(source.text, /\[[^\s"'`]*[+~]_?\*(?=[\]:])/g),
  "keyframes-outside-motion": source => source.file === "styles/motion.css" || !isCss(source.file) ? []
    : parse(source.text).preludes.filter(prelude => prelude.startsWith("@keyframes")),
};

const hitsUnder = (rule: string) => new Map(sources.map(source => [source.file, RULES[rule]!(source)] as const)
  .filter(([, hits]) => hits.length));
const HITS = new Map(Object.keys(RULES).map(rule => [rule, hitsUnder(rule)]));

/** Per file: why what it still writes stays, and how many each rule may count there. */
type Kept = Record<string, { why: string; counts: Record<string, number> }>;
const LIST = new URL("./design-steps.ceilings.json", `file://${__filename}`);
const readList = (): Kept => JSON.parse(readFileSync(LIST, "utf8")) as Kept;

/** Printed past the reporter: an agent's run of Vitest drops the console of tests that pass. */
const tell = (text: string) => process.stderr.write(`${text}\n`);

/** The list as today's sources count, with the reasons it had. What went up is printed, to be seen before it is kept. */
function rebuild(before: Kept): Kept {
  return Object.fromEntries(sources.flatMap(({ file }) => {
    const counts = Object.fromEntries([...HITS].flatMap(([rule, found]) => found.has(file) ? [[rule, found.get(file)!.length]] : []));
    for (const [rule, count] of Object.entries(counts))
      if (count > (before[file]?.counts[rule] ?? 0)) tell(`raised: ${file} ${rule} ${before[file]?.counts[rule] ?? 0} -> ${count}`);
    return Object.keys(counts).length ? [[file, { why: before[file]?.why ?? "", counts }]] : [];
  }));
}

if (process.env.DESIGN_STEPS_UPDATE) writeFileSync(LIST, `${JSON.stringify(rebuild(readList()), null, 2)}\n`);
const kept = readList();

/** One violation of each rule, as a part would write it. */
const VIOLATIONS: Record<string, [string, string][]> = {
  "legacy-names": [["features/a.tsx", `const a = "p-(--inbox-pad)";`], ["features/a.css", `.a { color: var(--app-ink); }`]],
  "raw-color": [["features/a.tsx", `const a = "text-[#123456]";`], ["features/a.css", `.a { color: oklch(50% 0.1 260); }`],
    ["features/a.tsx", `const a = "bg-white";`], ["features/a.tsx", `const a = "dark:text-red-500";`], ["features/a.css", `.a { @apply border-t-black/20; }`]],
  "see-through-meaning": [
    ...["bg-error/15", "hover:bg-error/[0.07]", "border-t-working/25", "ring-accent/30", "fill-turn/15", "bg-accent-wash/50", "text-(--sent-back)/60",
      "bg-[color-mix(in_oklab,var(--done)_14%,transparent)]"].map((name): [string, string] => ["features/a.tsx", `const a = "${name}";`]),
    ["features/a.css", `.a { background: color-mix(in oklch, var(--accent) 26%, transparent); }`],
  ],
  "raw-curve": [["features/a.css", `.a { transition: color 1s cubic-bezier(0, 0, 1, 1); }`]],
  "raw-duration": [["features/a.css", `.a { transition: color 120ms; }`], ["features/a.tsx", `const a = "duration-150";`], ["features/a.ts", `el.animate(k, { duration: 300 });`]],
  "own-type": [
    ...["leading-tight", "narrow:leading-[1.7]", "tracking-wide", "text-base/7", "text-read/7", "text-display-compact/7", "text-[15px]", "text-[length:15px]",
      "[line-height:1.7]", "[letter-spacing:0.02em]"].map((name): [string, string] => ["features/a.tsx", `<p className="m-0 ${name}" />`]),
    ...["{ fontSize: 13 }", `{ lineHeight: "20px" }`, `{ font: "15px/2 sans-serif" }`, `el.style.letterSpacing = "1px"`, `el.style.setProperty("line-height", "2")`]
      .map((code): [string, string] => ["features/a.ts", code]),
    ["features/a.css", `.a { font-size: 12px; }`], ["features/a.css", `.a { @apply leading-none; }`], ["styles/parts.css", `.a { line-height: 1.7; }`],
  ],
  "own-shadow": [["features/a.tsx", `const a = "shadow-md";`], ["features/a.css", `.a { box-shadow: none; }`], ["features/a.ts", `el.style.boxShadow = "";`]],
  "bracket-size": [["features/a.tsx", `const a = "rounded-[7px]";`], ["features/a.tsx", `const a = "px-[13px]";`], ["features/a.tsx", `const a = "px-[0.8rem]";`]],
  "off-scale-spacing": [["features/a.tsx", `const a = "py-2.5";`], ["features/a.css", `.a { padding: 10px 8px; }`], ["features/a.css", `.a { gap: --spacing(3.5); }`],
    ["features/a.css", `.a { padding: 0.625rem; }`], ["features/a.css", `.a { margin-inline: -.875rem; }`], ["features/a.css", `.a { margin: -10px; }`]],
  "old-radius": [["features/a.tsx", `const a = "rounded-md";`], ["features/a.tsx", `const a = "rounded";`], ["features/a.css", `.a { border-radius: 10px; }`]],
  "part-override": [["features/a.css", `.a [data-slot="button"] { color: red; }`], ["features/a.tsx", `const a = "[&_[data-slot=button]]:h-8";`]],
  "css-color-var": [["features/a.css", `.a { color: var(--color-ink); }`]],
  "redeclared-value": [["features/a.css", `.a { --ink: var(--muted); }`], ["features/a.tsx", `const a = "[--muted:red]";`], ["features/a.tsx", `const a = { "--ink": "red" };`], ["features/a.css", `.a { --header-h: 40px; }`]],
  "unlayered-rule": [["features/a.css", `.a { color: inherit; }`], ["features/a.css", `@media (hover: hover) { .a { @apply underline; } }`]],
  "native-disclosure": [["features/a.tsx", "<details><summary>more</summary></details>"]],
  "bare-column-place": [["features/a.tsx", `const a = <div data-inbox-col />;`]],
  "page-restyle": [["features/a.css", `.a { :where(& > * + *)::before { content: ""; } }`], ["features/a.css", `.a ~ *:hover { color: inherit; }`],
    ["features/a.css", `.a { :where(& > :not(:first-child)) { position: relative; } }`], // No utility after the variant: the build reads this file for class names, and would write the rule.
    ["features/a.tsx", `const a = "[&>*+*]";`]],
  "keyframes-outside-motion": [["features/a.css", `@keyframes a { to { opacity: 0; } }`]],
};

describe("design steps", () => {
  it("counts one violation of each rule, and nothing for what a rule allows", () => {
    expect(Object.keys(VIOLATIONS).sort()).toEqual(Object.keys(RULES).sort());
    for (const [rule, samples] of Object.entries(VIOLATIONS))
      for (const [file, text] of samples) expect(RULES[rule]!({ file, text }), `${rule}: ${text}`).not.toEqual([]);
    const fine: Source = { file: "features/a.css", text: `@layer components { .a { --surface: var(--lit); padding: 8px --spacing(3); margin: -0.375rem 1.5rem; color: var(--ink); line-height: var(--leading); } }` };
    const part: Source = { file: "features/a.tsx", text: `const a = "rounded-control rounded-t-box px-3 text-base text-[var(--ink)] lineHeight: style.lineHeight [--hang:8px]";` };
    const colours: Source = { file: "features/a.tsx", text: `const a = "text-new bg-error-wash border-line/75 text-raised/60 bg-[color-mix(in_oklab,var(--ink)_6%,transparent)] to-transparent", b = "color-mix(in oklab, var(--sent-back) 76%, var(--ink))";` };
    for (const [rule, find] of Object.entries(RULES)) for (const source of [fine, part, colours]) expect(find(source), rule).toEqual([]);
  });

  it.each(Object.keys(RULES))("adds nothing under %s", rule => {
    const found = HITS.get(rule)!, over: string[] = [], under: string[] = [];
    for (const file of new Set([...found.keys(), ...Object.keys(kept)])) {
      const hits = found.get(file) ?? [], listed = kept[file]?.counts[rule] ?? 0;
      if (hits.length > listed) over.push(`${file} (${hits.length}, listed ${listed}): ${[...new Set(hits)].slice(0, 8).join(" · ")}`);
      else if (hits.length < listed) under.push(`${file} (${hits.length}, listed ${listed})`);
    }
    if (under.length) tell(`${rule} went down. Rebuild design-steps.ceilings.json (see the top of this test):\n${under.join("\n")}`);
    expect(over, "write these the shared way; if they must stay, or only moved, rebuild the list and say why").toEqual([]);
  });

  it("says why each listed file keeps what it does", () => {
    expect(Object.keys(kept).filter(file => !kept[file]!.why.trim())).toEqual([]);
  });
});
