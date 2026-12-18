import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { MenuTick, menuRow } from "@/components/ui/menu-rows";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Popup } from "@/components/ui/popup";
import { moveMenuFocus } from "@/features/chrome/menu-move";
import type { FeedTurn } from "@/domain/history-turns";
import { cn } from "@/lib/utils";
import { useSurfaceDocument } from "@/lib/surface";
import { FeedTurnKey } from "../feed-chosen";
import { useFeedClock, useFeedWords } from "../feed-context";
import { summarizeTurn, type TurnSummary } from "./history-turn-summary";
import { TurnTag } from "./TurnTag";

type Surface = { kind: "hover" | "tooltip" | "list"; key: string; anchor: HTMLButtonElement };
const Navigation = createContext<{
  surface: Surface | null;
  setSurface: Dispatch<SetStateAction<Surface | null>>;
  tipId: string;
} | null>(null);
const preventAutoFocus = (event: Event) => event.preventDefault();
const HOVER_DELAY = 200;

export function HistoryTurnNavigation({ children, turns, hasOlderTurns, loadingOlder, onLoadOlder, onSelect }: {
  children: ReactNode;
  turns: readonly FeedTurn[];
  hasOlderTurns: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  onSelect: (key: string) => void;
}) {
  const { reader: t } = useFeedWords();
  const page = useSurfaceDocument();
  const tipId = useId();
  const [surface, setSurface] = useState<Surface | null>(null);
  const context = useMemo(() => ({ surface, setSurface, tipId }), [surface, tipId]);
  const anchorRef = useMemo(() => ({ current: surface?.anchor ?? null }), [surface?.anchor]);
  const listOpen = surface?.kind === "list";
  const summaries = useMemo(() => turns.map(summarizeTurn).filter(turn => turn !== null)
    .sort((a, b) => b.number - a.number), [turns]);
  const current = surface && summaries.find(turn => turn.key === surface.key);
  const tooltip = surface?.kind === "tooltip" && current;

  useEffect(() => {
    if (!surface || surface.kind === "list") return;
    const dismiss = () => setSurface(now => now === surface ? null : now);
    const dismissPending = (event: KeyboardEvent) => {
      if (surface.kind === "hover" && event.key === "Escape") dismiss();
    };
    const timer = surface.kind === "hover" ? page.defaultView?.setTimeout(() =>
      setSurface(now => now === surface ? { ...surface, kind: "tooltip" } : now), HOVER_DELAY) : undefined;
    page.addEventListener("scroll", dismiss, { capture: true, passive: true });
    page.addEventListener("wheel", dismiss, { capture: true, passive: true });
    page.defaultView?.addEventListener("keydown", dismissPending, true);
    return () => {
      page.defaultView?.clearTimeout(timer);
      page.removeEventListener("scroll", dismiss, true);
      page.removeEventListener("wheel", dismiss, true);
      page.defaultView?.removeEventListener("keydown", dismissPending, true);
    };
  }, [page, surface]);

  const heading = t("turns.navigation.heading");
  return <Navigation.Provider value={context}>
    {children}
    <Popup open={listOpen && !!current} onOpenChange={open => { if (!open) setSurface(null); }}
      anchorRef={anchorRef} label={heading} heading={heading} align="end" className="w-[22rem]">
      {listOpen && current && <>
        <p className="mb-2 text-xs text-muted">{t("turns.navigation.description")}</p>
        <div role="menu" aria-label={heading} onKeyDown={moveMenuFocus}
          className="thread-scrollbar max-h-[min(26rem,calc(var(--radix-popover-content-available-height,80dvh)-6rem))] overflow-y-auto overscroll-contain p-0.5 pe-2 [scrollbar-gutter:stable] narrow:max-h-[52dvh]">
          {summaries.map(turn => {
            const here = turn.key === current.key;
            return <button key={turn.key} type="button" role="menuitem" aria-current={here ? "location" : undefined}
              data-popup-focus={here ? "" : undefined} data-history-turn-choice={turn.number}
              className={cn(menuRow(here), "min-h-0 items-start py-2 focus-visible:-outline-offset-2!")}
              onClick={() => { setSurface(null); onSelect(turn.key); }}>
              <MenuTick checked={here} className="mt-0.5" />
              <TurnWords turn={turn} />
            </button>;
          })}
          {hasOlderTurns && <Button type="button" role="menuitem" variant="ghost" disabled={loadingOlder}
            className="mt-1 h-auto w-full whitespace-normal py-2 text-sm focus-visible:-outline-offset-2!" onClick={onLoadOlder}>
            {t("turns.checklist.turnView.loadOlder")}
          </Button>}
        </div>
      </>}
    </Popup>
    {tooltip && <Popover open onOpenChange={open => { if (!open) setSurface(now => now === surface ? null : now); }}>
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent id={tipId} role="tooltip" align="end" sideOffset={6} scrim={false}
        className="pointer-events-none w-72 px-3 py-2.5"
        onOpenAutoFocus={preventAutoFocus} onCloseAutoFocus={preventAutoFocus}
        onFocusOutside={preventAutoFocus}>
        <TurnWords turn={tooltip} />
        <p className="mt-2 border-t border-rule pt-2 text-xs text-muted">{t("turns.navigation.description")}</p>
        <p className="mt-0.5 text-xs text-muted">{t("turns.navigation.openHint")}</p>
      </PopoverContent>
    </Popover>}
  </Navigation.Provider>;
}

function TurnWords({ turn }: { turn: TurnSummary }) {
  const { reader: t, ui } = useFeedWords();
  const clock = useFeedClock(true);
  const status = {
    report: t("reportFeed.row.kind.report"),
    question: t("reportFeed.row.kind.question"),
    waitingReview: ui("state.waitingReview"),
    waitingQuestion: t("turns.navigation.waitingQuestion"),
    working: ui("state.doing"),
    unreported: t("turns.navigation.unreported"),
  }[turn.status];
  return <span className="block min-w-0 grow">
    <span className="flex flex-wrap items-baseline gap-x-2 text-xs">
      <span className="font-semibold whitespace-nowrap text-ink">{t("turns.tag", { n: turn.number })}</span>
      <span className="text-muted">{status}</span>
      <time className="ms-auto whitespace-nowrap text-muted tabular-nums" dateTime={turn.at}>{clock(turn.at)}</time>
    </span>
    {turn.heading && <span dir="auto" className="mt-0.5 line-clamp-2 text-sm font-normal text-ink [overflow-wrap:anywhere]">{turn.heading}</span>}
  </span>;
}

export function HistoryTurnTrigger({ number }: { number: number }) {
  const key = useContext(FeedTurnKey);
  const navigation = useContext(Navigation);
  const trigger = useRef<HTMLButtonElement>(null);
  // Popup restores the opener from the document body. A later Tab from another element is a new focus visit.
  const wasOpener = useRef(false);
  // Clicking the trigger while its list is open closes the non-modal Popover on pointerdown; suppress the following click.
  const closingOnClick = useRef(false);
  if (!key || !navigation) return null;
  const { surface, setSurface, tipId } = navigation;
  const active = surface?.anchor === trigger.current ? surface.kind : null;
  const dismiss = () => setSurface(now => now && now.kind !== "list" && now.anchor === trigger.current ? null : now);
  return <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={active === "list"}
    aria-describedby={active === "tooltip" ? tipId : undefined} data-history-turn-trigger
    className="relative z-1 col-start-3 row-start-1 ml-2 inline-flex cursor-pointer justify-self-end rounded-full
      hover:[&>[data-turn-tag]]:border-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink
      narrow:before:absolute narrow:before:-inset-x-1 narrow:before:-inset-y-3.5 narrow:before:content-['']"
    onPointerEnter={event => {
      if (event.pointerType !== "mouse") return;
      const anchor = event.currentTarget;
      setSurface(now => now?.kind === "list" || (now?.kind === "tooltip" && now.anchor === anchor)
        ? now : { kind: "hover", anchor, key });
    }}
    onPointerLeave={dismiss}
    onPointerDown={() => {
      closingOnClick.current = active === "list";
    }}
    onFocus={event => {
      const { currentTarget: anchor, relatedTarget } = event;
      const restored = wasOpener.current && !relatedTarget;
      wasOpener.current = false;
      if (!restored && anchor.matches(":focus-visible")) {
        setSurface(now => now?.kind === "list" ? now : { kind: "tooltip", anchor, key });
      }
    }}
    onBlur={() => {
      closingOnClick.current = false;
      dismiss();
    }}
    onClick={event => {
      const anchor = event.currentTarget;
      const wasClosing = closingOnClick.current;
      closingOnClick.current = false;
      if (wasClosing) {
        setSurface(now => now?.kind === "list" && now.anchor === anchor ? null : now);
        return;
      }
      anchor.focus({ preventScroll: true });
      wasOpener.current = true;
      setSurface(now => now?.kind === "list" && now.anchor === anchor ? null : { kind: "list", anchor, key });
    }}>
    <TurnTag n={number} />
  </button>;
}
