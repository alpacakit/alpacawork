import { useTranslation } from "react-i18next";
import { contextPercent, type ContextUsage } from "@alpacawork/contract/agent-context";
import { HelpTip, Tip } from "@/components/ui/tip";
import { TONE_TEXT, UsageRing, percentText } from "@/components/ui/usage-ring";
import { compactionCut } from "@alpacawork/contract/run";
import { contextFigure, type TaskConversations } from "@/domain/context";
import { limitTone } from "@/domain/limits";
import { ConversationMark } from "@/components/ui/conversation-mark";
import { Icon } from "@/components/ui/icon";
import { tokenText } from "@/domain/tokens";
import { cn } from "@/lib/utils";

/** The study that found a fresh, consolidated conversation does better than one that went astray (its §7.4). */
const LOST_IN_CONVERSATION = "https://arxiv.org/abs/2505.06120";

/* Hallmark · component: context meter · genre: modern-minimal · theme: the app's own tokens (the usage ring) */

/**
 * How full a working agent's conversation is, at the end of its line: a ring and the percent (the tokens when its agent
 * names no window, "—" just after a compaction). `press`: a press opens the tokens used and the window and, with
 * `conversations`, the Task's conversation changes by time (ConversationList); on a line that is itself pressed (a
 * child's), the figures are its tooltip instead.
 */
/**
 * The words a context's figures are said in: the face's figure (the percent, else the tokens; "—" while it waits), the
 * tokens used and the window in full, and the name a reader and a pointer's tip give them.
 */
export function useContextWords(context: ContextUsage | null) {
  const { t, i18n } = useTranslation("people");
  // None yet (a conversation that has not answered): it waits, as one just compacted does.
  const figure = context ? contextFigure(context) : { percent: null, tone: "normal" as const, open: false, waiting: true };
  const count = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
  const shown = figure.waiting ? "—" : figure.percent !== null ? percentText(figure.percent) : tokenText(context!.usedTokens!);
  const used = figure.waiting ? t("context.waiting") : t("context.tokens", { count: context!.usedTokens!, tokens: count(context!.usedTokens!) });
  const window = !context || context.windowTokens === null ? t("context.noWindow") : t("context.tokens", { count: context.windowTokens, tokens: count(context.windowTokens) });
  return { figure, shown, used, window, label: t("context.label", { figure: shown, used, window }) };
}
/**
 * A context's ring and figure, as every meter of a conversation shows them. The figure is boxed to its capitals, so a row
 * that centres the two centres the digits on the ring. `figure`: the figure's own place (a column).
 */
function ContextFace({ words, figure: place }: { words: ReturnType<typeof useContextWords>; figure?: string }) {
  const { figure, shown } = words;
  return <>
    <UsageRing percent={figure.percent ?? 0} tone={figure.tone} open={figure.open} className="size-3.5" />
    <span className={cn("cap-box tabular-nums", place, figure.percent === null ? "text-muted" : TONE_TEXT[figure.tone])}>{shown}</span>
  </>;
}
/** The tokens used and the window, one row each. */
function ContextFigures({ words }: { words: ReturnType<typeof useContextWords> }) {
  const { t } = useTranslation("people");
  return <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1">
    <dt className="text-muted">{t("context.used")}</dt><dd className="m-0 text-right tabular-nums">{words.used}</dd>
    <dt className="text-muted">{t("context.window")}</dt><dd className="m-0 text-right tabular-nums">{words.window}</dd>
  </dl>;
}

/**
 * How full a working agent's conversation is, at the end of its line: a ring and the percent (the tokens when its agent
 * names no window, "—" just after a compaction). `press`: a press opens the tokens used and the window and, with
 * `conversations`, the Task's conversation changes by time (ConversationList); on a line that is itself pressed (a
 * child's), the figures are its tooltip instead.
 */
export function ContextMeter({ context, press, conversations }: { context: ContextUsage | null; press: boolean; conversations?: TaskConversations }) {
  const { t } = useTranslation("people");
  const words = useContextWords(context);
  const { figure, label } = words;
  // Keep room for three digits and the percent sign before the first reading as well.
  const face = <ContextFace words={words} figure="min-w-[calc(3ch+1em)] text-right" />;
  if (!context || !press) return <span data-context-meter={context ? true : undefined} aria-hidden={!context || undefined}
    title={context ? label : undefined} aria-label={context ? label : undefined}
    className={cn("inline-flex items-center gap-1 text-xs", !context && "invisible")}>{face}</span>;
  // The line under it opens and closes on a press: the meter's own press stops there. Its hover ground reaches past its
  // face by its own side padding, taken back as margin, so the figure stands where an unpressable meter's would; a
  // finger's room runs on past it (touch-target-y, up to the whole 44px: nothing over or under it is pressed) and takes no
  // room in the line.
  return <Tip align="end" className={cn("p-3", conversations?.changes.length ? "w-80 max-w-[calc(100vw-1rem)]" : "w-60")}
    body={<div className="flex flex-col gap-2">
      <p className="m-0 text-xs font-medium text-muted">{t("context.title")}{figure.percent !== null && ` ${percentText(figure.percent)}`}</p>
      <ContextFigures words={words} />
      {figure.waiting && <p className="m-0 text-xs text-muted">{t("context.compacted")}</p>}
      {figure.open && <p className="m-0 text-xs text-muted">{t("context.setWindow")}</p>}
      {conversations && conversations.changes.length > 0 && <ConversationList conversations={conversations} />}
    </div>}>
    <button type="button" data-context-meter aria-label={label} title={label} onClick={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()}
      className="touch-target-y z-1 -mx-1 [--touch-room-y:--spacing(4)] inline-flex cursor-pointer items-center gap-1 rounded-control px-1 text-xs pointer-fine:hover:bg-hover">
      {face}
    </button>
  </Tip>;
}

/**
 * A Task's conversations by time, newest first: each new conversation with why, each compaction with its fill before and
 * after and what it took out, and above them what the compactions took out together. A ? beside the heading opens, on a
 * press, what new conversations and compactions are.
 */
function ConversationList({ conversations }: { conversations: TaskConversations }) {
  const { t, i18n } = useTranslation("people");
  const compact = tokenText;
  // Times in one form down the list, so the rows line up: with the date once any of them is not today's.
  const today = new Date().toDateString();
  const dated = conversations.changes.some(change => new Date(change.at).toDateString() !== today);
  const clock = new Intl.DateTimeFormat(i18n.language, dated ? { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }
    : { hour: "2-digit", minute: "2-digit" });
  const when = (at: string) => clock.format(new Date(at));
  const fill = (tokens: number, window: number | null) => {
    const percent = contextPercent({ usedTokens: tokens, windowTokens: window });
    return <span className="inline-flex items-center gap-0.5">
      <UsageRing percent={percent ?? 0} tone={limitTone(percent ?? 0)} open={percent === null} className="size-3" />{percent !== null ? percentText(percent) : compact(tokens)}</span>;
  };
  const total = conversations.cutTokens, more = conversations.anew + conversations.compacted - conversations.changes.length;
  return <div data-conversation-list className="flex flex-col gap-2 border-t border-line pt-2 text-xs">
    <div className="flex items-center gap-1">
      <p className="m-0 font-medium text-muted">{t("context.conversations")}</p>
      <HelpTip label={t("context.help")} side="top">
          {/* Each term with the mark it has in the list and History, then what the list's figures are. */}
        <div className="flex flex-col gap-2">
          <dl data-conversation-help className="m-0 grid gap-2">
            <div className="flex flex-col gap-0.5"><dt className="flex items-center gap-1 font-medium"><ConversationMark kind="compacted" />{t("context.change.compacted")}</dt>
              <dd className="m-0">{t("context.helpCompacted")}</dd></div>
            <div className="flex flex-col gap-0.5"><dt className="flex items-center gap-1 font-medium"><ConversationMark kind="new" />{t("context.change.new")}</dt>
              <dd className="m-0">{t("context.helpNew")}{" "}
                <a href={LOST_IN_CONVERSATION} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">{t("context.source")}</a></dd></div>
          </dl>
          <p className="m-0 border-t border-line pt-2 text-muted">{t("context.helpFigures")}</p>
        </div>
      </HelpTip>
    </div>
    {/* What the compactions took out, the one figure that says what they were worth, read first. */}
    {total !== null && <div data-conversation-cut>
      <p className="m-0 text-muted">{t("context.cutLabel")}</p>
      <p className="m-0 text-lg font-semibold tabular-nums">{t("context.cutTokens", { tokens: compact(total) })}</p></div>}
    <div className="flex flex-col gap-1"><ol className="m-0 max-h-48 list-none overflow-y-auto p-0">
      {[...conversations.changes].reverse().map((change, index) => {
        const cut = compactionCut(change);
        return <li key={index} data-conversation-change={change.change} className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-1.5 py-1 tabular-nums">
          <span className="text-muted">{when(change.at)}</span>
          <ConversationMark kind={change.change} />
          {change.change === "new"
            ? <span className="min-w-0 truncate">{t("context.change.new")}{change.because && <span className="text-muted"> · {{ handoff: t("context.because.handoff"), asked: t("context.because.asked"),
              another_ai: t("context.because.another_ai"), directory_gone: t("context.because.directory_gone"),
              unresumable: t("context.because.unresumable") }[change.because]}</span>}</span>
            : <span className="inline-flex min-w-0 items-center gap-1">{t("context.change.compacted")}{change.beforeTokens !== null && change.afterTokens !== null &&
              <span className="inline-flex items-center gap-1 text-muted">{fill(change.beforeTokens, change.windowTokens)}<Icon name="arrowRight" className="size-3" />{fill(change.afterTokens, change.windowTokens)}</span>}</span>}
          <span className="text-right text-muted">{cut !== null ? `−${compact(cut)}` : ""}</span>
        </li>;
      })}
    </ol>
    {more > 0 && <p data-conversation-more className="m-0 text-muted">{t("context.more", { count: more })}</p>}</div>
  </div>;
}
