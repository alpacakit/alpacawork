import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { menuRow, MenuTick } from "@/components/ui/menu-rows";
import { Popup } from "@/components/ui/popup";
import { useDeviceValue } from "@/lib/device-storage";
import { useListMotion } from "@/lib/motion";
import { useRowDrag } from "@/lib/row-drag";
import { cn } from "@/lib/utils";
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

/** The end of the stack: which of the cards stand in the Overview, and in which order. */
export function CardChooser(props: ChoiceProps) {
  const { t } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const label = t("inbox.widgets.choose");
  return <>
    <button ref={button} type="button" data-overview-choose data-motion-key="choose" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
      className="flex cursor-pointer items-center justify-center text-sm text-muted">{label}</button>
    {open && <Popup open onOpenChange={setOpen} label={label} heading={label} anchorRef={button} pad="menu" className="w-72"><CardChoices {...props} /></Popup>}
  </>;
}

type ChoiceProps = {
  cards: readonly { key: InboxSectionKey; label: string }[]; shown: ReadonlySet<InboxSectionKey>; onShow: (key: InboxSectionKey, on: boolean) => void;
};

/** Each card with its tick and the place it is moved by: dragged, or with the arrow keys. */
function CardChoices({ cards, shown, onShow }: ChoiceProps) {
  const { t } = useTranslation("ui");
  const list = useRef<HTMLUListElement>(null);
  const [moved, setMoved] = useState("");
  const placed = useDeviceValue(overviewLayout).placed.length > 0;
  const keys = cards.map(({ key }) => key);
  const drag = useRowDrag(list, (id, to) => {
    const card = cards.find(({ key }) => key === id);
    if (!card || to < 0 || to >= cards.length) return;
    overviewLayout.set(moveCard(overviewLayout.get(), keys, card.key, to));
    setMoved(t("inbox.widgets.moved", { name: card.label, place: to + 1 }));
  });
  useListMotion(list, [keys.join()], undefined, undefined, { keepsReading: true });
  return <>
    <ul ref={list} className={cn("relative m-0 list-none p-0", drag.active && "select-none")}>
      {cards.map((card, index) => {
        const on = shown.has(card.key), move = t("inbox.widgets.move", { name: card.label });
        return <li key={card.key} data-motion-key={card.key} {...drag.row(card.key, index)}
          className="menu-hang relative flex items-center rounded-inner data-dragged:z-10 data-dragged:bg-surface data-dragged:shadow-float data-dragged:outline data-dragged:outline-lit-line">
          <button type="button" role="checkbox" aria-checked={on} data-overview-choice={card.key} className={cn(menuRow(false), "min-w-0 flex-1")}
            onClick={() => onShow(card.key, !on)}>
            <MenuTick checked={on} /><span className="min-w-0 truncate">{card.label}</span>
          </button>
          <button type="button" data-overview-move={card.key} aria-label={move} title={move} {...drag.handle(card.key, index)}
            className="focus-inset flex size-(--control) flex-none touch-none cursor-grab items-center justify-center rounded-inner text-soft hover:bg-hover active:cursor-grabbing narrow:size-11 pointer-coarse:size-11"
            onKeyDown={(event) => {
              const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
              if (!by) return;
              event.preventDefault();
              const held = event.currentTarget;
              flushSync(() => drag.move(card.key, index + by));
              // Its element changed places in the document, which takes the focus off it.
              held.focus({ preventScroll: true });
              held.scrollIntoView?.({ block: "nearest" });
            }}>
            <Icon name="dragHandle" className="size-4" />
          </button>
        </li>;
      })}
    </ul>
    {/* Always there, so that no row moves as the first one is placed; `aria-disabled` leaves it the focus once pressed. */}
    <div className="mt-1 border-t border-line pt-1">
      <button type="button" data-overview-order-reset aria-disabled={!placed} className={cn(menuRow(false), "aria-disabled:cursor-default aria-disabled:opacity-60 aria-disabled:hover:bg-transparent")}
        onClick={() => { if (placed) overviewLayout.set({ ...overviewLayout.get(), placed: [] }); }}>
        <span className="size-3.5 flex-none" />{t("inbox.widgets.resetOrder")}
      </button>
    </div>
    <span role="status" className="sr-only">{moved}</span>
  </>;
}
