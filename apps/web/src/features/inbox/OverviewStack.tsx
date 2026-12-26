import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { menuRow, MenuTick } from "@/components/ui/menu-rows";
import { Popup } from "@/components/ui/popup";
import { useRowDrag } from "@/lib/row-drag";
import { moveCard, overviewLayout, type InboxSectionKey } from "./overview-layout";

export type StackedCard = { key: InboxSectionKey; label: string; node: ReactNode };

const onHeading = (target: EventTarget) => target instanceof Element && !!target.closest("[data-widget-caption]");

/**
 * The Overview's cards one over another, each moved by its heading: dragged, or with Alt and an arrow key while the
 * focus is on it. What a card shows is not drawn again while one is dragged.
 */
export function OverviewStack({ list, cards }: { list: RefObject<HTMLUListElement | null>; cards: readonly StackedCard[] }) {
  const { t } = useTranslation("ui");
  const [moved, setMoved] = useState("");
  const move = (id: string, to: number) => {
    const card = cards.find(({ key }) => key === id);
    if (!card || to < 0 || to >= cards.length) return;
    overviewLayout.set(moveCard(overviewLayout.get(), cards.map(({ key }) => key), card.key, to));
    setMoved(t("inbox.widgets.moved", { name: card.label, place: to + 1 }));
  };
  const drag = useRowDrag(list, move);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>, card: StackedCard, index: number) => {
    const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!by || !event.altKey || !onHeading(event.target)) return;
    event.preventDefault();
    const held = event.target as HTMLElement;
    flushSync(() => drag.move(card.key, index + by));
    // Its element changed places in the document, which takes the focus off it.
    held.focus({ preventScroll: true });
    held.closest("[data-overview-card]")!.scrollIntoView?.({ block: "nearest" });
  };
  return <>
    <ul ref={list} data-overview-stack data-dragging={drag.active || undefined} className="m-0 flex list-none flex-col p-0">
      {cards.map((card, index) => {
        const { onPointerDown } = drag.handle(card.key, index);
        return <li key={card.key} data-overview-card data-motion-key={card.key} data-motion-holder {...drag.row(card.key, index)}
          // A finger on a heading scrolls the column.
          onPointerDown={(event) => { if (event.pointerType !== "touch" && onHeading(event.target)) onPointerDown(event); }}
          onKeyDown={(event) => onKeyDown(event, card, index)}>
          {card.node}
        </li>;
      })}
    </ul>
    <span role="status" className="sr-only">{moved}</span>
  </>;
}

/** The end of the stack: which of the cards stand in the Overview. */
export function CardChooser({ cards, shown, onShow }: {
  cards: readonly { key: InboxSectionKey; label: string }[]; shown: ReadonlySet<InboxSectionKey>; onShow: (key: InboxSectionKey, on: boolean) => void;
}) {
  const { t } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const label = t("inbox.widgets.choose");
  return <>
    <button ref={button} type="button" data-overview-choose data-motion-key="choose" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
      className="flex cursor-pointer items-center justify-center gap-2 text-sm text-muted">
      <Icon name="plus" className="size-4" />{label}
    </button>
    {open && <Popup open onOpenChange={setOpen} label={label} anchorRef={button} className="w-60">
      {cards.map((card) => {
        const on = shown.has(card.key);
        return <button key={card.key} type="button" role="checkbox" aria-checked={on} data-overview-choice={card.key} className={menuRow(false)}
          onClick={() => onShow(card.key, !on)}>
          <MenuTick checked={on} />{card.label}
        </button>;
      })}
      <p data-overview-order-hint className="mx-0 mt-1 mb-0 border-t border-line px-2 pt-2 pb-1 text-xs text-muted narrow:hidden">{t("inbox.widgets.orderHint")}</p>
    </Popup>}
  </>;
}
