import type { TFunction } from "i18next";
import type { ChecklistSummary } from "@alpacawork/contract";
import { capCount } from "./badge-count";

type Counted = "ok" | "ng" | "failed" | "turn" | "waitsFor" | "running" | "unread" | "count";
/** One count behind a figure, for `figureWord` to say. */
export type FigureWord = { of: Counted; n: string } | { of: "children"; done: number; total: number } | { of: "unreadBefore" } | { of: "text"; text: string };
/**
 * What a card of the Overview counts, wherever it is told: on the folded strip (`value` in its colour: the count that
 * needs the reader, else how far the card is), in the names read out and on a phone (`says`, all of its counts).
 */
export type Figure = { value: string; tone?: "ng" | "turn" | "working" | "unread" | "done"; says: FigureWord[] };

export function figureWord(word: FigureWord, t: TFunction<"ui">): string {
  switch (word.of) {
    case "text": return word.text;
    case "unreadBefore": return t("inbox.strip.unreadBefore");
    case "count": return word.n;
    case "children": return t("inbox.widgets.children", { done: word.done, n: word.total });
    case "ok": return t("inbox.right.ok", { n: word.n });
    case "ng": return t("inbox.right.ng", { n: word.n });
    case "failed": return t("inbox.strip.failed", { n: word.n });
    case "turn": return t("inbox.strip.turn", { n: word.n });
    case "waitsFor": return t("inbox.strip.waitsFor", { n: word.n });
    case "running": return t("inbox.strip.running", { n: word.n });
    case "unread": return t("inbox.strip.unread", { n: word.n });
  }
}

/** One of a figure's counts in words, where a card says them apart. */
export function saidOf(figure: Figure | undefined, of: FigureWord["of"], t: TFunction<"ui">): string | undefined {
  const word = figure?.says.find((each) => each.of === of);
  return word && figureWord(word, t);
}

const counted = (of: Counted, n: number): FigureWord[] => n > 0 ? [{ of, n: capCount(n) }] : [];

/** The first count there is any of, in its colour, else how many of all are done. */
function pressing(counts: readonly [n: number, tone: NonNullable<Figure["tone"]>][], done: number, total: number): Omit<Figure, "says"> {
  const first = counts.find(([n]) => n > 0);
  if (first) return { value: capCount(first[0]), tone: first[1] };
  return { value: `${capCount(done)}/${capCount(total)}`, ...(done === total && { tone: "done" as const }) };
}

/** Failed checks, else how many of all have passed; nothing where there is none, as the card says so itself. */
export function checkFigure({ ok, ng, unchecked }: Pick<ChecklistSummary, "ok" | "ng" | "unchecked">): Figure | undefined {
  const total = ok + ng + unchecked;
  if (total === 0) return undefined;
  return { ...pressing([[ng, "ng"]], ok, total), says: [{ of: "ok", n: `${capCount(ok)}/${capCount(total)}` }, ...counted("ng", ng)] };
}

/** Child tasks that failed, else those waiting on the reader, else how many of all are finished. */
export const childFigure = ({ done, total }: { done: number; total: number }, failed: number, turn: number): Figure => ({
  ...pressing([[failed, "ng"], [turn, "turn"]], done, total),
  says: [{ of: "children", done, total }, ...counted("failed", failed), ...counted("turn", turn)],
});

/** How many records a card holds. */
export const countFigure = (n: number): Figure => ({ value: capCount(n), says: counted("count", n) });

/** The tasks this one waits for. */
export const waitFigure = (waitsFor: number): Figure | undefined =>
  waitsFor > 0 ? { value: capCount(waitsFor), says: counted("waitsFor", waitsFor) } : undefined;

/** The automations that failed, else the runs going on now. */
export function runFigure(runs: readonly { state: string }[], failed: number): Figure | undefined {
  const running = runs.filter((run) => run.state === "running").length;
  if (failed > 0) return { value: capCount(failed), tone: "ng", says: counted("failed", failed) };
  return running > 0 ? { value: capCount(running), tone: "working", says: counted("running", running) } : undefined;
}

/** Changes not read yet; `more` when there may be others beyond those counted, `before` when earlier days have some. */
export function unreadFigure(unread: number, more = false, before = false): Figure | undefined {
  if (unread === 0) return before ? { value: "•", tone: "unread", says: [{ of: "unreadBefore" }] } : undefined;
  const n = more && unread <= 99 ? `${unread}+` : capCount(unread);
  return { value: n, tone: "unread", says: [{ of: "unread", n }, ...before ? [{ of: "unreadBefore" as const }] : []] };
}

/** A work time in one unit, short enough for the strip in every language: minutes up to an hour, then hours. Its button's name says it in words. */
export function shortWorkTime(ms: number, locale: string, t: TFunction<"tree">): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000)), hours = minutes / 60;
  const format = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: hours < 10 ? 1 : 0, roundingMode: "floor" } as Intl.NumberFormatOptions);
  const [unit, count] = minutes < 60 ? ["minutes", minutes] as const : ["hours", hours] as const;
  // The plural goes by the number itself; what is shown is how the language writes it.
  return t(`status.length.${unit}`, { count, replace: { count: format.format(count) } });
}
