import { createContext, useContext, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { MenuTick, menuRow } from "@/components/ui/menu-rows";
import { Popup } from "@/components/ui/popup";
import { moveMenuFocus } from "@/features/chrome/menu-move";
import type { FeedTurn } from "@/domain/history-turns";
import { cn } from "@/lib/utils";
import { FeedTurnKey } from "../feed-chosen";
import { useFeedClock, useFeedWords } from "../feed-context";
import { summarizeTurn, type TurnSummary } from "./history-turn-summary";
import { TurnTag } from "./TurnTag";

type TurnList = { key: string; anchor: HTMLButtonElement };
const Navigation = createContext<{
  list: TurnList | null;
  setList: Dispatch<SetStateAction<TurnList | null>>;
} | null>(null);

export function HistoryTurnNavigation({ children, turns, liveTurnKey, hasOlderTurns, loadingOlder, onLoadOlder, onSelect }: {
  children: ReactNode;
  turns: readonly FeedTurn[];
  liveTurnKey?: string | null;
  hasOlderTurns: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  onSelect: (key: string) => void;
}) {
  const { reader: t } = useFeedWords();
  const [list, setList] = useState<TurnList | null>(null);
  const context = useMemo(() => ({ list, setList }), [list]);
  const anchorRef = useMemo(() => ({ current: list?.anchor ?? null }), [list?.anchor]);
  const summaries = useMemo(() => turns.map(turn => summarizeTurn(turn, liveTurnKey)).filter(turn => turn !== null)
    .sort((a, b) => b.number - a.number), [turns, liveTurnKey]);
  const current = list && summaries.find(turn => turn.key === list.key);

  const heading = t("turns.navigation.heading");
  return <Navigation.Provider value={context}>
    {children}
    <Popup open={!!current} onOpenChange={open => { if (!open) setList(null); }}
      anchorRef={anchorRef} label={heading} heading={heading} align="end" className="w-[22rem]">
      {current && <>
        <p className="mb-2 text-xs text-muted">{t("turns.navigation.description")}</p>
        <div role="menu" aria-label={heading} onKeyDown={moveMenuFocus}
          className="thread-scrollbar max-h-[min(26rem,calc(var(--radix-popover-content-available-height,80dvh)-6rem))] overflow-y-auto overscroll-contain p-0.5 pe-2 [scrollbar-gutter:stable] narrow:max-h-[52dvh]">
          {summaries.map(turn => {
            const here = turn.key === current.key;
            return <button key={turn.key} type="button" role="menuitem" aria-current={here ? "location" : undefined}
              data-popup-focus={here ? "" : undefined} data-history-turn-choice={turn.number}
              className={cn(menuRow(here), "min-h-0 items-start py-2 focus-visible:-outline-offset-2!")}
              onClick={() => { setList(null); onSelect(turn.key); }}>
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
  const { reader: t } = useFeedWords();
  const key = useContext(FeedTurnKey);
  const navigation = useContext(Navigation);
  const trigger = useRef<HTMLButtonElement>(null);
  // Pressing the opener can dismiss the non-modal popup as an outside interaction; its click must not reopen it.
  const closingOnClick = useRef(false);
  if (!key || !navigation) return null;
  const { list, setList } = navigation;
  const active = list !== null;
  const isOpener = list?.anchor === trigger.current;
  const resetClosing = () => { closingOnClick.current = false; };
  return <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={isOpener}
    title={active ? undefined : t("turns.navigation.openHint")} data-history-turn-trigger
    className="relative z-1 col-start-3 row-start-1 ml-2 inline-flex cursor-pointer justify-self-end rounded-full
      hover:[&>[data-turn-tag]]:border-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink
      narrow:before:absolute narrow:before:-inset-x-1 narrow:before:-inset-y-3.5 narrow:before:content-['']"
    onPointerLeave={resetClosing}
    onPointerCancel={resetClosing}
    onPointerDown={() => {
      closingOnClick.current = isOpener;
    }}
    onBlur={resetClosing}
    onClick={event => {
      const anchor = event.currentTarget;
      const wasClosing = closingOnClick.current;
      resetClosing();
      if (wasClosing) {
        setList(now => now?.anchor === anchor ? null : now);
        return;
      }
      anchor.focus({ preventScroll: true });
      setList(now => now?.anchor === anchor ? null : { anchor, key });
    }}>
    <TurnTag n={number} />
  </button>;
}
