import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useHistoryReach } from "@/lib/history";
import { reducedMotion } from "@/lib/motion";
import { stepBack, stepForward } from "@/state/reader-position";
import { useViewStore } from "@/state/view-store";

function deskPanes() {
  const task = useViewStore.getState().selected;
  return new Map([...document.querySelectorAll<HTMLElement>("[data-desk-slot]")].filter(pane =>
    pane.getClientRects().length && !pane.closest("[inert]"),
  ).map(pane => [
    pane.dataset.deskSlot, { pane, task, tab: pane.querySelector<HTMLElement>("[data-desk-tab][data-active]")?.dataset.deskTab },
  ]));
}

function showPaneChange(move: () => void) {
  if (reducedMotion()) { move(); return; }
  const before = deskPanes();
  const pending = new AbortController();
  const timeout = window.setTimeout(() => pending.abort(), 1000);
  window.addEventListener("popstate", () => {
    window.clearTimeout(timeout);
    requestAnimationFrame(() => {
      const after = deskPanes();
      for (const [slot, { pane, task, tab }] of after) {
        const previous = before.get(slot);
        if (previous?.task === task && previous.tab === tab) continue;
        pane.animate([
          { outline: "2px solid var(--working)", outlineOffset: "-2px" },
          { outlineColor: "transparent", outlineOffset: "-2px" },
        ], { duration: 550, easing: "ease-out" });
      }
    });
  }, { once: true, signal: pending.signal });
  move();
}

export function HistoryButtons({ phone }: { phone: boolean }) {
  const { t } = useTranslation("reader");
  const { back, forward } = useHistoryReach();
  const label = t("readerHeader.back");
  const next = t("readerHeader.forward");
  const press = (move: () => void) => phone ? move() : showPaneChange(move);

  return <div data-history-buttons className="isolate flex flex-none items-center rounded-md border border-line text-muted"
    role="group" aria-label={t("readerHeader.navigation")}>
    <button type="button" data-history-back aria-label={label} title={label} disabled={!back} onClick={() => press(stepBack)}>
      <Icon name="left" className="size-4" />
    </button>
    <button type="button" data-history-forward aria-label={next} title={next} disabled={!forward} onClick={() => press(stepForward)}>
      <Icon name="right" className="size-4" />
    </button>
  </div>;
}
