import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TurnJob } from "@alpacawork/contract";
import { tokenText } from "@/domain/tokens";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import type { PlacedMark } from "@/domain/turn-flow-layout";
import { useTurnWords } from "./turn-words";

type Event = TurnJob["conversation"][number];
type Words = ReturnType<typeof useTurnWords>;
export type ConversationGroup = { label: string; model: string; events: Event[] };

function eventWords({ at, change }: Event, { clock, t }: Words) {
  if (change.change === "new") return {
    title: `${clock(at)} ${t("turns.anew")}${change.because ? t(`turns.because.${change.because}`) : ""}`,
    detail: change.report ? t("turns.flow.handoff", { title: change.report }) : "",
  };
  const { beforeTokens, afterTokens, windowTokens, trigger } = change;
  const percentages = beforeTokens !== null && afterTokens !== null && windowTokens ? t("turns.flow.contextShare", {
    before: Math.round(100 * beforeTokens / windowTokens), after: Math.round(100 * afterTokens / windowTokens),
  }) : "";
  return { title: `${clock(at)} ${t("turns.compacted")}${trigger ? t(`turns.compactedBy.${trigger}`) : ""}`,
    detail: beforeTokens !== null && afterTokens !== null
      ? t("turns.fill", { fill: `${tokenText(beforeTokens)} → ${tokenText(afterTokens)}` }) + percentages : "" };
}

function ConversationGlyph({ kind }: { kind: Event["change"]["change"] }) {
  return <svg aria-hidden viewBox="0 0 12 12" className="size-3 flex-none text-(--flow-working)" fill="none" stroke="currentColor">
    {kind === "new" ? <><path d="M2.5 2.5h7" strokeWidth="2" strokeLinecap="round" /><path d="M6 2.5V12" strokeWidth="3" /></>
      : <><path d="M6 0v2.5m0 7V12" strokeWidth="3" /><path d="M6 2.5v7M1.5 3.5 4 6l-2.5 2.5m9 0L8 6l2.5-2.5" strokeWidth="1.25" /></>}
  </svg>;
}

export function ConversationEvents({ events }: { events: readonly Event[] }) {
  const words = useTurnWords();
  return <ul className="m-0 list-none space-y-1 p-0">{events.map((event, index) => {
    const { title, detail } = eventWords(event, words);
    return <li key={`${event.at}:${index}`} className="flex min-w-0 items-start gap-1.5">
      <span className="mt-0.5"><ConversationGlyph kind={event.change.change} /></span>
      <span className="min-w-0 wrap-anywhere tabular-nums">{title}{detail && <span className="block text-soft">{detail}</span>}</span>
    </li>;
  })}</ul>;
}

export function useConversationSummary(events: readonly Event[]) {
  const { t } = useTurnWords();
  const compacted = events.filter(event => event.change.change === "compacted").length;
  return [events.some(event => event.change.change === "new") && t("turns.anew"),
    compacted > 0 && t("turns.flow.compactionCount", { count: compacted })].filter(Boolean).join(" · ");
}

export function ConversationSummary({ events = [] }: { events?: readonly Event[] }) {
  const summary = useConversationSummary(events);
  return summary && <span className="block text-soft">{summary}</span>;
}

export function ConversationHit({ mark, x, narrow, label, model, hitHeight, nearby }: {
  mark: PlacedMark; x: number; narrow: boolean; label: string; model: string; hitHeight: number;
  nearby: readonly ConversationGroup[];
}) {
  const id = useId(), target = useRef<HTMLButtonElement>(null), tip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [mode, setMode] = useState<"closed" | "preview" | "pressed">("closed");
  const shown = mode !== "closed";
  const words = useTurnWords();
  const close = () => { clearTimeout(timer.current); setMode("closed"); };
  useEscapeLayer(shown, ESCAPE_LAYER.popup, close);
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    const button = target.current, tooltip = tip.current;
    if (!shown || !button || !tooltip) return;
    const page = button.ownerDocument, view = page.defaultView!;
    const place = () => {
      const bounds = button.getBoundingClientRect();
      const left = narrow ? 8 : Math.max(8, Math.min(bounds.left + bounds.width / 2 - tooltip.offsetWidth / 2, view.innerWidth - tooltip.offsetWidth - 8));
      const below = bounds.bottom + 4;
      const top = below + tooltip.offsetHeight <= view.innerHeight - 8 ? below : Math.max(8, bounds.top - tooltip.offsetHeight - 4);
      Object.assign(tooltip.style, { left: `${left}px`, top: `${top}px` });
    };
    place();
    const outside = (event: PointerEvent) => { if (!button.contains(event.target as Node) && !tooltip.contains(event.target as Node)) close(); };
    const scroll = (event: globalThis.Event) => { if (!tooltip.contains(event.target as Node)) close(); };
    if (!narrow) page.addEventListener("pointerdown", outside);
    view.addEventListener("scroll", scroll, true);
    view.addEventListener("resize", close);
    return () => {
      page.removeEventListener("pointerdown", outside);
      view.removeEventListener("scroll", scroll, true);
      view.removeEventListener("resize", close);
    };
  }, [shown, narrow, x, mark.y, hitHeight]);
  const described = mark.events.map(event => { const { title, detail } = eventWords(event, words); return [title, detail].filter(Boolean).join(" · "); });
  return <>
    <button ref={target} type="button" data-flow-conversation={mark.events[0]?.change.change} aria-label={[label, ...described].join(" · ")}
      aria-describedby={shown ? id : undefined} aria-expanded={shown} data-pressed={mode === "pressed" || undefined}
      className="flow-conversation-hit" style={{ left: x, top: mark.y, height: hitHeight }}
      onPointerEnter={event => {
        if (event.pointerType !== "mouse" || mode !== "closed") return;
        const neighboringMark = event.relatedTarget instanceof Element && event.relatedTarget.hasAttribute("data-flow-conversation");
        if (neighboringMark) setMode("preview");
        else timer.current = setTimeout(() => setMode("preview"), 800);
      }}
      onPointerLeave={event => {
        clearTimeout(timer.current);
        if (event.pointerType === "mouse" && !target.current?.matches(":focus-visible")) close();
      }}
      onFocus={() => { if (target.current?.matches(":focus-visible")) setMode("preview"); }}
      onBlur={close} onClick={() => { clearTimeout(timer.current); setMode(mode === "pressed" ? "closed" : "pressed"); }}
    />
    {shown && target.current && createPortal(<>
      {narrow && <div aria-hidden className="fixed inset-0 z-(--layer-popover)" onPointerDown={event => event.preventDefault()} onClick={close} />}
      <div ref={tip} id={id} role="tooltip" className="flow-conversation-tip text-xs shadow-float" data-narrow={narrow || undefined}>
        {[{ label, model, events: mark.events }, ...nearby].map(({ label, model, events }, index) =>
          <div key={index} className="not-first:mt-1.5 not-first:border-t not-first:border-line not-first:pt-1.5">
            <div className="mb-1 font-semibold">{label}{model && <span className="font-normal text-soft"> · {model}</span>}</div>
            <ConversationEvents events={events} />
          </div>)}
      </div>
    </>, target.current.ownerDocument.body)}
  </>;
}
