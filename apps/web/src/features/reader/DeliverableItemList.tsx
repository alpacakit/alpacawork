import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { deliverableItemChanges } from "@alpacawork/contract";
import type { z } from "zod";
import { useTranslation } from "react-i18next";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Popup } from "@/components/ui/popup";
import { cn } from "@/lib/utils";
import { PartMark } from "./DeliverablePartView";
import type { PairMark, PartStripOption } from "./deliverable-view";

export type DeliverableItemListProps = {
  options: readonly PartStripOption[];
  unchangedOptions: readonly PartStripOption[];
  itemChanges?: z.infer<typeof deliverableItemChanges>;
  selected?: string;
  onPick: (label: string) => void;
  /** Sidebar for wide panes with room for both the list and the body; compact opens the list from the current item. */
  layout: "sidebar" | "compact";
};

type ItemMark = Exclude<PairMark, "same">;
const MARK_WORD = {
  changed: "deliverable.itemChanged",
  added: "deliverable.itemAdded",
  removed: "deliverable.itemRemoved",
} as const satisfies Record<ItemMark, string>;

const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase();

/** Brings a chosen row into the list's own scrollport without moving the page around it. */
function revealRow(scroll: HTMLElement | null, row: HTMLElement | null) {
  if (!scroll || !row) return;
  const box = scroll.getBoundingClientRect(), item = row.getBoundingClientRect();
  if (box.top === box.bottom) return;
  if (item.top < box.top) scroll.scrollTop += item.top - box.top - 4;
  else if (item.bottom > box.bottom) scroll.scrollTop += item.bottom - box.bottom + 4;
}

/**
 * One searchable selection control for a deliverable's items, shared by the wide sidebar and the compact popup.
 * Presents the stage view's ordering and marks, with arrow-key stepping.
 */
export function DeliverableItemList({ options, unchangedOptions, itemChanges, selected, onPick, layout }: DeliverableItemListProps) {
  const { t } = useTranslation("reader");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeRowRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const all = useMemo(() => [...options, ...unchangedOptions], [options, unchangedOptions]);
  const selectedIndex = all.findIndex(option => option.label === selected);
  const selectedOption = selectedIndex >= 0 ? all[selectedIndex] : undefined;

  const marks = useMemo(() => {
    const byLabel = new Map<string, ItemMark>();
    for (const label of itemChanges?.changed ?? []) byLabel.set(label, "changed");
    for (const label of itemChanges?.added ?? []) byLabel.set(label, "added");
    // In a comparison each item brings its own; an item that is the same stands under the unchanged heading instead.
    for (const { label, mark } of all) if (mark && mark !== "same") byLabel.set(label, mark);
    return byLabel;
  }, [all, itemChanges]);
  const filter = normalize(query.trim());
  const matches = (option: PartStripOption) => !filter || normalize(option.label).includes(filter);
  const shownOptions = options.filter(matches);
  const shownUnchanged = unchangedOptions.filter(matches);
  const changed = all.filter(option => marks.get(option.label) === "changed").length;
  const added = all.filter(option => marks.get(option.label) === "added").length;
  const summary = itemChanges && (
    <p data-deliverable-turn-diff="" className="m-0 flex flex-none flex-wrap items-baseline justify-between gap-x-2 px-2 text-xs text-muted">
      <span className="font-medium text-ink">{t("deliverable.itemTurnBase", { turn: itemChanges.turn, version: itemChanges.base })}</span>
      <span className="tabular-nums">{t("deliverable.itemTurnCounts", { changed, added })}</span>
    </p>
  );
  const noMatch = !!filter && shownOptions.length === 0 && shownUnchanged.length === 0;

  useEffect(() => {
    if (layout === "compact" && !open) return;
    revealRow(scrollRef.current, activeRowRef.current);
  }, [layout, open, selected]);

  const pick = (label: string) => {
    onPick(label);
    if (layout === "compact") {
      setOpen(false);
      setQuery("");
    }
  };

  const step = (delta: -1 | 1) => {
    const next = all[selectedIndex + delta];
    if (next) onPick(next.label);
  };

  const moveByArrow = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1
      : event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : 0;
    if (!direction || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target instanceof HTMLElement ? event.target.closest<HTMLButtonElement>("[data-deliverable-item]") : null;
    if (!target || !event.currentTarget.contains(target)) return;
    event.preventDefault();
    const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-deliverable-item]")];
    const next = choices[choices.indexOf(target) + direction];
    if (!next) return;
    next.focus({ preventScroll: true });
    revealRow(scrollRef.current, next);
    next.click();
  };

  const renderRow = (option: PartStripOption) => {
    const mark = marks.get(option.label);
    return (
      <li key={option.label}>
        <Button
          ref={option.label === selected ? activeRowRef : undefined}
          type="button"
          variant="quiet"
          data-deliverable-item={option.label}
          aria-pressed={option.label === selected}
          onClick={() => pick(option.label)}
          className="focus-inset w-full justify-start px-2 text-left whitespace-normal narrow:min-h-11"
        >
          <span className="min-w-0 flex-1 break-words">{option.label}</span>
          {mark && (
            <span data-deliverable-item-mark={mark} className="inline-flex flex-none items-center gap-1 whitespace-nowrap text-micro text-muted">
              <PartMark mark={mark} />
              {t(MARK_WORD[mark])}
            </span>
          )}
        </Button>
      </li>
    );
  };

  const search = (
    <div className="relative flex items-center">
      <Icon name="search" aria-hidden="true" className="pointer-events-none absolute start-2.5 size-4 text-soft" />
      <Input
        ref={inputRef}
        type="search"
        data-deliverable-item-search=""
        data-popup-focus={layout === "compact" ? "" : undefined}
        value={query}
        placeholder={t("deliverable.itemSearch")}
        aria-label={t("deliverable.itemSearch")}
        onChange={event => setQuery(event.target.value)}
        className="pe-8 ps-8 [&::-webkit-search-cancel-button]:appearance-none"
      />
      {query && (
        <Button
          size="small"
          type="button"
          variant="quiet"
          data-deliverable-item-search-clear=""
          aria-label={t("deliverable.itemSearchClear")}
          onClick={() => {
            setQuery("");
            inputRef.current?.focus();
          }}
          className="absolute end-0.5 w-7 px-0"
        >
          <Icon name="close" className="size-3.5" />
        </Button>
      )}
    </div>
  );

  const list = (
    <div
      ref={scrollRef}
      data-deliverable-item-scroll=""
      onKeyDown={moveByArrow}
      // The sidebar's frame has no padding of its own; the popup's surface already insets its content, so the rows keep
      // only the room their focus ring needs inside the scrollport.
      className={cn("max-h-[min(60vh,24rem)] min-h-0 flex-1 overflow-y-auto", layout === "sidebar" ? "p-2" : "p-1")}
    >
      {noMatch ? (
        <p data-deliverable-item-empty="" className="m-0 px-1.5 py-4 text-center text-xs text-muted">{t("deliverable.itemNoMatch")}</p>
      ) : (
        <>
          {shownOptions.length > 0 && (
            <ul data-deliverable-item-list="" className="m-0 flex list-none flex-col gap-0.5 p-0">
              {shownOptions.map(renderRow)}
            </ul>
          )}
          {shownUnchanged.length > 0 && (
            <section
              data-deliverable-item-group="unchanged"
              aria-label={t("deliverable.countUnchanged", { count: shownUnchanged.length })}
              className={cn("min-w-0", shownOptions.length > 0 && "mt-2 border-t border-line pt-2")}
            >
              <p className="m-0 px-1.5 pb-1 text-micro font-medium text-muted">
                {t("deliverable.countUnchanged", { count: shownUnchanged.length })}
              </p>
              <ul data-deliverable-item-list="" className="m-0 flex list-none flex-col gap-0.5 p-0">
                {shownUnchanged.map(renderRow)}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );

  if (layout === "sidebar") {
    return (
      <aside
        data-deliverable-items="sidebar"
        aria-label={t("deliverable.itemList")}
        className="sticky top-4 flex max-h-[min(70vh,32rem)] min-w-0 flex-col overflow-hidden rounded-box border border-line bg-surface"
      >
        <div className="flex flex-none items-baseline justify-between gap-2 border-b border-line px-3 py-2">
          <h2 className="m-0 text-xs font-semibold text-ink">{t("deliverable.itemList")}</h2>
          <span data-deliverable-item-total="" className="flex-none text-xs tabular-nums text-muted">
            {t("deliverable.itemTotal", { count: all.length })}
          </span>
        </div>
        <div className="flex-none border-b border-line px-2 py-2">{search}</div>
        {summary && <div className="flex-none px-2 pt-2">{summary}</div>}
        {list}
      </aside>
    );
  }

  const total = all.length;
  const position = selectedIndex >= 0 ? selectedIndex + 1 : 0;
  const bar = (
    <div data-deliverable-items="compact" className="mb-3 flex min-w-0 items-center gap-2">
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        data-open-item-sheet=""
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(previous => !previous)}
        className="focus-inset touch-target-y min-w-0 flex-1 justify-start px-2 text-left"
      >
        <span className="min-w-0 flex-1 truncate font-medium">{selectedOption?.label ?? ""}</span>
        <span className="flex-none rounded-full bg-well px-1.5 py-0.5 text-xs tabular-nums text-muted">
          {t("imageSlider.position", { current: position, total })}
        </span>
        <Icon name="down" aria-hidden="true" className="size-4 flex-none text-muted" />
      </Button>
      <div role="group" aria-label={t("deliverable.itemList")} className={cn("flex flex-none items-center [--touch-room-x:--spacing(1)]", HEAD_MARK_GAP)}>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="focus-inset"
          data-deliverable-item-prev=""
          aria-label={t("deliverable.previousItem")}
          disabled={selectedIndex <= 0}
          onClick={() => step(-1)}
        >
          <Icon name="left" className="size-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="focus-inset"
          data-deliverable-item-next=""
          aria-label={t("deliverable.nextItem")}
          disabled={selectedIndex < 0 || selectedIndex >= total - 1}
          onClick={() => step(1)}
        >
          <Icon name="right" className="size-4" />
        </Button>
      </div>
    </div>
  );

  return (
    <Popup
      open={open}
      onOpenChange={next => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      anchor={bar}
      anchorRef={triggerRef}
      label={t("deliverable.itemList")}
      heading={(
        <span className="flex min-w-0 items-baseline justify-between gap-2">
          <span>{t("deliverable.itemList")}</span>
          <span className="flex-none text-xs font-normal tabular-nums text-muted">
            {t("deliverable.itemTotal", { count: all.length })}
          </span>
        </span>
      )}
      align="start"
      className="w-96"
    >
      {/* The surface (popover or sheet) owns the inset shared by the heading and this content; the top room keeps the
          search field's focus ring inside the sheet's scrollport, which starts right under the heading. */}
      <div data-deliverable-item-picker="" className="flex min-h-0 flex-col gap-2 pt-1">
        {search}
        {summary && <div className="flex-none px-1">{summary}</div>}
        {list}
      </div>
    </Popup>
  );
}
