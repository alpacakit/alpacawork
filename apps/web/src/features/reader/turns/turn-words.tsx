import type { ReactNode } from "react";
import { Trans } from "react-i18next";
import type { TurnJob, TurnSeat, TurnVerdict } from "@alpacawork/contract";
import { settlesResult } from "@alpacawork/raw/reasons";
import { Icon, type IconName } from "@/components/ui/icon";
import { Tag } from "@/components/ui/tag";
import { UseMark } from "@/components/ui/use-mark";
import { agentModelName, modelLabel } from "@/domain/agent-label";
import { causeReason } from "@/domain/run-labels";
import { sentBack, setAside } from "@/domain/history-turns";
import { useFeedClock, useFeedWords } from "../feed-context";
import type { ResultKind } from "@/domain/work-rows";
import { useClockValue } from "@/state/clock";

const SEAT_MARK: Record<TurnSeat["role"], IconName> = { user: "human", coordinator: "chat", parent: "parentTask", owner: "thisTask", member: "member", child: "childTask" };
const SEAT_TINT: Record<TurnSeat["role"], string> = { user: "var(--party-you)", coordinator: "var(--party-coordinator)", parent: "var(--muted)", owner: "var(--muted)", member: "var(--muted)", child: "var(--muted)" };
/** The same marks History's tags use for who is who. */
export const SeatMark = ({ role }: { role: TurnSeat["role"] }) => <span className="inline-flex flex-none" style={{ color: SEAT_TINT[role] }}><Icon name={SEAT_MARK[role]} className="size-3.5" /></span>;
/** A participant's mark, or the lane's running number when several members share a turn. */
export const SeatGlyph = ({ role, number }: { role: TurnSeat["role"]; number?: number }) =>
  number === undefined ? <SeatMark role={role} />
    : <span className="inline-flex w-3.5 items-center justify-center text-micro font-semibold tabular-nums">{number}</span>;
export type Ends = { side: "out" | "in" | "between"; who: string; from: string };
/** A row's words by its way: `fallback` where it has nobody at its other end. */
export function useRowWords() {
  const { t, spaced } = useTurnWords();
  return (kind: "request" | "again" | "report" | "verdict" | "onward" | "answer" | "record", ends: Ends | null, values: Record<string, string> = {}, fallback = "") => {
    if (!ends?.who) return { k: fallback, values };
    const k = `turns.row.${kind}.${ends.side}`;
    // Japanese and Chinese set a space beside Latin letters: before a name too, where the sentence runs into it.
    const form = t(k as "turns.work", { who: "\u0001", from: "\u0002", took: "", what: "" }), spacing = spaced("A") !== "A";
    const set = (name: string, slot: string) => spacing && form.indexOf(slot) > 0 && /^[\x21-\x7e]/.test(name) ? ` ${spaced(name)}` : spaced(name);
    return { k, values: { ...values, who: set(ends.who, "\u0001"), from: set(ends.from, "\u0002") } };
  };
}
/** A model's one word for a narrow place: its family, without its maker and version. */
export function shortModel(model: string): string {
  const name = model.slice(model.lastIndexOf("/") + 1);
  return name.split("-").filter(part => /^[a-z]{2,}$/i.test(part)).at(-1) ?? name;
}
const seatModelName = (seat: TurnSeat) => seat.modelId ? agentModelName(seat.modelId, seat.effort, seat.agent ?? "") : undefined;
export const seatModel = (seat: TurnSeat) => seatModelName(seat)?.full ?? "";
export function seatModelLabel(seat: TurnSeat, family?: string) {
  const name = seatModelName(seat);
  if (!name) return undefined;
  const label = modelLabel(name.full, [name]);
  return family ? { ...label, name: family, short: family + label.suffix } : label;
}

/** What a verdict is to the eye: sent back, set aside, used, or neither (asked to go on, held). */
export const verdictTone = (verdict: Pick<TurnVerdict, "code">) => !settlesResult(verdict.code) ? "var(--ink)"
  : sentBack(verdict) ? "var(--sent-back)" : setAside(verdict) ? "var(--stopped)" : "var(--done)";
export const verdictIcon = (verdict: Pick<TurnVerdict, "code">): IconName => verdict.code === "later" ? "dot" : !settlesResult(verdict.code) ? "arrowRight"
  : sentBack(verdict) ? "reply" : setAside(verdict) ? "close" : "check";
/** The word itself stands on a tint and in small print: its colour goes halfway to the ink to be read. */
export const SENT_BACK_INK = "color-mix(in oklab, var(--sent-back) 76%, var(--ink))";

// `back`: a result sent back and not put right since; `sentBack`: its fix sent back again.
const END_TONE = { adopted: "var(--done)", back: "var(--sent-back)", sentBack: "var(--sent-back)", dropped: "var(--stopped)", failed: "var(--error)" } as const;
const END_ICON = { adopted: "check", back: "reply", sentBack: "reply", dropped: "close", failed: "error" } as const satisfies Record<string, IconName>;
const END_WORD = {
  adopted: "turns.end.adopted",
  back: "turns.took.fix",
  dropped: "turns.end.dropped",
  failed: "turns.end.failed",
  sentBack: "turns.end.sentBack",
  working: "turns.end.working",
} as const;
type End = "working" | "reported" | "interrupted" | keyof typeof END_TONE;

export function useTurnWords() {
  const { reader: t, ui, people, locale } = useFeedWords();
  const clock = useFeedClock(true);
  /** Japanese and Chinese set a space between Latin letters and their own particles. */
  const spaced = (word: string) => (locale.startsWith("ja") || locale.startsWith("zh")) && /[\x21-\x7e]$/.test(word) ? `${word} ` : word;
  const role = (seat: TurnSeat) => seat.role === "child" ? `${t("reportFeed.row.party.child")} ${seat.task ?? ""}`
    : t(`reportFeed.row.party.${seat.role === "user" ? "you" : seat.role === "owner" ? "self" : seat.role}`);
  const length = (ms: number) => {
    const minutes = Math.round(ms / 60_000);
    return minutes < 1 ? people("duration.underMinute") : minutes < 60 ? people("duration.minutes", { count: minutes })
      : people("duration.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  };
  /** Why a result was not used, in the words it was recorded with. */
  const reason = (causes: readonly (readonly [NonNullable<TurnVerdict["cause"]>, number])[], aspects: readonly (readonly [TurnVerdict["aspects"][number], number])[], notes: readonly string[]) => {
    const list = (parts: readonly (readonly [string, number])[], of: "cause" | "aspect") => parts.map(([code, n]) => { const word = t(`analysis:${of}.${code as "other"}`); return n > 1 ? `${word} ×${n}` : word; }).join(t("turns.and"));
    const why = list(causes, "cause"), where = list(aspects, "aspect");
    return `${why}${where ? t("turns.within", { what: where }) : ""}${notes.length ? t("turns.noted", { note: notes.join(t("turns.and")) }) : ""}`;
  };
  return { t, ui, clock, role, length, reason, spaced };
}

/** Bold where the sentence says what was decided. */
export function Said({ k, values, tone, children }: { k: string; values: Record<string, unknown>; tone?: string; children?: ReactNode }) {
  const { reader: t } = useFeedWords();
  return <>{children}<Trans t={t} i18nKey={k as "turns.work"} values={values} components={{ b: <span className="font-semibold" style={{ color: tone }} /> }} /></>;
}

/** How a result sent back ended: in its mark and its word, so never by colour alone. Nothing recorded, nothing said. */
export function EndWord({ end, chained, quiet }: { end: End; chained?: boolean; quiet?: boolean }) {
  const { reader: t } = useFeedWords();
  if (end === "reported") return null;
  // A fix that stopped or went wrong before its result: said calmly where only its kind of end is known.
  if (end === "interrupted") return <span className="text-soft">{t("turns.end.interrupted")}</span>;
  const word = t(end === "sentBack" && chained ? "turns.end.leftSentBack" : END_WORD[end]);
  if (end === "working") return <span className="text-soft">{word}</span>;
  // Quiet: a later turn's end beside this turn's own verdict, which it must not outweigh; its mark keeps the colour.
  const tone = end === "sentBack" || end === "back" ? SENT_BACK_INK : END_TONE[end];
  return <span className={`inline-flex items-center gap-0.5 whitespace-nowrap ${quiet ? "text-row-words" : "font-semibold"}`} style={quiet ? undefined : { color: tone }}>
    <span className="inline-flex" style={{ color: tone }}><Icon name={END_ICON[end]} className="size-3.5" /></span>{word}</span>;
}

/** Skills and MCP, named: the mark, what they are, and their names. */
export function Uses({ skills, mcp }: { skills: readonly string[]; mcp: readonly { name: string; calls: number }[] }) {
  const { reader: t } = useFeedWords();
  return <>{skills.length > 0 && <Use kind="skill" flow="hang" names={skills.join(t("turns.and"))} />}
    {mcp.length > 0 && <Use kind="mcp" flow="hang" names={mcp.map(each => each.calls > 1 ? `${each.name} ×${each.calls}` : each.name).join(t("turns.and"))} />}</>;
}
/**
 * A skill or MCP where a record names it: its mark, what it is, then its names, or what is known in their place (`said`,
 * quieter than names), and `then` after a dot. Every record draws it so, by its room: `line` runs on in a line of words,
 * `hang` wraps its words beside the mark, `one` keeps one line and cuts it.
 */
export function Use({ kind, names, said, then, flow, className = "" }: {
  kind: "skill" | "mcp"; names?: string; said?: string; then?: string; flow: "line" | "hang" | "one"; className?: string;
}) {
  const { reader: t } = useFeedWords();
  const words = <>{kind === "skill" ? t("turns.skills") : "MCP"} {names ? <span className="text-row-words">{names}</span> : said}{then && ` · ${then}`}</>;
  if (flow === "line") return <span className={`text-soft ${className}`}><UseMark kind={kind} /> {words}</span>;
  return <span className={`inline-flex min-w-0 gap-1 text-soft ${flow === "hang" ? "items-start" : "items-center"} ${className}`}>
    <UseMark kind={kind} /><span className={`min-w-0 ${flow === "one" ? "cap-truncate" : ""}`}>{words}</span></span>;
}
/** How a Run ended without a result, as its record says: who stopped it, or what went wrong. */
export type Ending = NonNullable<TurnJob["ending"]>["outcome"];
/** Stopped on purpose or cancelled before it began: said calmly. Anything else went wrong, and is said as an error is. */
export const meantEnding = (ending: Ending) => ending.kind === "stopped" || ending.kind === "cancelled";
export function useEndingWords() {
  const { t, ui } = useTurnWords();
  return (ending: Ending) => ending.kind === "stopped" ? (ending.started ? t(`turns.runEnding.stopped.${ending.by ?? "unknown"}`) : t("turns.runEnding.stoppedBeforeStart"))
    + (ending.replaced ? ` · ${t("turns.runEnding.replaced")}` : "")
    : ending.kind === "needs_review" ? t(`history.reasons.${ending.reason ?? "unknown"}`, { defaultValue: t("history.reasons.unknown") })
    : "cause" in ending ? causeReason(ending.cause, ui) : t(`turns.runEnding.${ending.kind}`);
}

const RESULT_ICONS = { adopted: "check", sentBack: "reply", dropped: "close" } as const;
export const resultIcon = (kind: Exclude<ResultKind, "held">) => RESULT_ICONS[kind];
const RESULT_TONES = { adopted: "ok-tint", sentBack: "ng-tint", dropped: "neutral-tint" } as const;

export function ResultTag({ kind, judge }: { kind: ResultKind; judge?: string }) {
  const { t } = useTurnWords();
  const word = kind === "sentBack" ? t("turns.took.fix") : kind === "held" ? t("turns.flow.held")
    : kind === "adopted" ? t("turns.took.adopted") : t("turns.took.dropped");
  const label = judge ? t("turns.flow.judgedBy", { judge, result: word }) : undefined;
  // Held is no judgement yet: plain words.
  if (kind === "held") return <span data-flow-result={kind} aria-label={label} className="inline-flex min-h-5 flex-none items-center text-xs whitespace-nowrap text-soft">{word}</span>;
  return <Tag data-flow-result={kind} aria-label={label} tone={RESULT_TONES[kind]}>
    <Icon name={resultIcon(kind)} className="size-3" />{word}
  </Tag>;
}

export function WorkingTag({ since }: { since: string }) {
  const { t, length } = useTurnWords();
  const minutes = useClockValue(now => Math.max(0, Math.floor((now - Date.parse(since)) / 60000)));
  return <span className="flow-working-label text-xs"><span className="flow-working-bar" aria-hidden />
    {t("turns.head.working")} <span>{length(minutes * 60000)}</span></span>;
}
