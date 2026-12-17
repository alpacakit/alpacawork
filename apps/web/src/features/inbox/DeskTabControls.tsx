import { useMemo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { canSplit, columnOf, MIN_SLOT_HEIGHT, opposite, tabsAt, topOf, type DeskLayout, type Entry, type MoveTarget, type TaskTabs } from "./desk-layout";
import { closeDeskTab, focusDeskTab, moveDeskTab, resetDeskLayout } from "./desk-tabs";
import { kinds, type Column, type Slot } from "./tab-kinds";

type Drag = {
  id: string; pointer: number; label: string; source: HTMLButtonElement; x: number; y: number; active: boolean; abort: AbortController;
};
type Drop = { target: MoveTarget; box: DOMRect; label?: "splitUp" | "splitDown" | "joinSlot" };
const dragThreshold = 6;

function hit(x: number, y: number, id: string, layout: DeskLayout, tabs: TaskTabs): Drop | undefined {
  const element = document.elementFromPoint(x, y);
  const edge = element?.closest<HTMLElement>("[data-desk-drop-edge]");
  if (edge) return { target: { at: topOf(edge.dataset.deskDropEdge as Column) }, box: edge.getBoundingClientRect() };
  const strip = element?.closest("[data-inbox-right-strip]");
  if (strip) return { target: { at: "right.top" }, box: strip.getBoundingClientRect() };

  const slot = element?.closest<HTMLElement>("[data-desk-slot]");
  if (!slot) return undefined;
  const at = slot.dataset.deskSlot as Slot;
  const bar = element?.closest<HTMLElement>("[data-inbox-tabbar]");
  if (bar) {
    const rtl = getComputedStyle(bar).direction === "rtl";
    const tabs = [...bar.querySelectorAll<HTMLElement>("[data-desk-tab]")];
    const next = tabs.find((tab) => {
      const box = tab.getBoundingClientRect();
      const middle = box.left + box.width / 2;
      return rtl ? x > middle : x < middle;
    });
    const last = (next ?? tabs.at(-1) ?? bar).getBoundingClientRect();
    const leading = rtl ? last.right : last.left;
    const trailing = rtl ? last.left : last.right;
    return { target: { at, before: next?.dataset.deskTab }, box: new DOMRect(next ? leading : trailing, last.top, 2, last.height) };
  }
  const box = slot.getBoundingClientRect();
  const body = slot.querySelector("[data-desk-body]")?.getBoundingClientRect();
  const column = columnOf(at);
  if (body && box.height >= MIN_SLOT_HEIGHT * 2 && canSplit(layout, tabs, id, column)) {
    const height = box.height / 2;
    const ratio = (y - body.top) / body.height;
    const barBottom = slot.querySelector("[data-inbox-tabbar]")?.getBoundingClientRect().bottom ?? body.top;
    if (y >= barBottom + 24 && ratio >= 0 && ratio < 0.15) return {
      target: { column, split: "top" }, box: new DOMRect(box.left + 6, box.top + 6, box.width - 12, height - 6), label: "splitUp",
    };
    if (ratio > 0.5) return {
      target: { column, split: "bottom" }, box: new DOMRect(box.left + 6, box.top + height, box.width - 12, height - 6), label: "splitDown",
    };
  }
  if (tabsAt(layout, tabs, at).some((tab) => tab.id === id)) return undefined;
  return { target: { at }, box: new DOMRect(box.left + 6, box.top + 6, box.width - 12, box.height - 12), label: "joinSlot" };
}

type Menu = { entry: Entry; x: number; y: number };
type MenuAction = { label: string; run: () => void; disabled?: boolean };
const tabButton = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLButtonElement>('[data-desk-tab] [role="tab"]') : null;

export function useDeskTabControls(task: string | null, entries: Entry[], center: boolean, right: boolean, layout: DeskLayout, tabs: TaskTabs) {
  const { t } = useTranslation("ui");
  const [menu, setMenu] = useState<Menu | null>(null);
  const [active, setActive] = useState(false);
  const drag = useRef<Drag | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const zone = useRef<HTMLDivElement>(null);
  const menuNode = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const markLabel = useRef<HTMLSpanElement>(null);
  const [centerEdge, setCenterEdge] = useState<CSSProperties>();
  const live = useRef<{ start: (event: PointerEvent) => void; showMenu: (event: MouseEvent | KeyboardEvent) => void }>(null);
  live.current = { start, showMenu };
  const cleanup = () => {
    drag.current?.abort.abort();
    drag.current?.source.removeAttribute("data-desk-dragging");
    drag.current = null;
    setActive(false);
  };
  useEffect(() => () => {
    drag.current?.abort.abort();
    drag.current?.source.removeAttribute("data-desk-dragging");
    drag.current = null;
  }, []);
  useEffect(() => {
    cleanup();
    setMenu(null);
  }, [task]);

  function start(event: PointerEvent) {
    const button = tabButton(event.target);
    const id = button?.closest<HTMLElement>("[data-desk-tab]")?.dataset.deskTab;
    if (!task || !button || !id || event.button !== 0 || !event.isPrimary || drag.current) return;
    const operation: Drag = {
      id, pointer: event.pointerId, label: button.querySelector("[data-inbox-tab-name]")?.textContent ?? "", source: button,
      x: event.clientX, y: event.clientY, active: false, abort: new AbortController(),
    };
    drag.current = operation;
    const options = { signal: operation.abort.signal };
    let ghostWidth = 0;
    let ghostHeight = 0;
    document.addEventListener("pointermove", (move) => {
      if (move.pointerId !== operation.pointer) return;
      const { clientX: x, clientY: y } = move;
      if (!operation.active) {
        if (Math.hypot(x - operation.x, y - operation.y) < dragThreshold) return;
        operation.active = true;
        button.setAttribute("data-desk-dragging", "");
        if (!center) {
          const main = button.closest("main");
          const list = main?.querySelector("[data-inbox-left]");
          if (main && list) {
            const box = list.getBoundingClientRect();
            const rtl = getComputedStyle(list).direction === "rtl";
            const headingBottoms = [...main.querySelectorAll("[data-inbox-left-head], [data-desk-slot] [data-head-title]")]
              .map((heading) => heading.getBoundingClientRect().bottom);
            setCenterEdge({
              ...(rtl ? { right: innerWidth - box.left + 12 } : { left: box.right + 12 }),
              top: Math.max(innerHeight * 0.12, ...headingBottoms.map((bottom) => bottom + 8)),
            });
          }
        }
        setActive(true);
      }
      const drop = hit(x, y, operation.id, layout, tabs);
      if (ghost.current) {
        ghostWidth ||= ghost.current.offsetWidth;
        ghostHeight ||= ghost.current.offsetHeight;
        const left = Math.max(4, Math.min(x + 12, innerWidth - ghostWidth - 4));
        let top = y + 12;
        if (drop?.label) {
          const middle = drop.box.top + drop.box.height / 2;
          top = y < middle ? Math.min(top, middle - ghostHeight - 24) : Math.max(top, middle + 24);
        }
        top = Math.max(4, Math.min(top, innerHeight - ghostHeight - 4));
        ghost.current.style.transform = `translate(${left}px, ${top}px)`;
      }
      const mark = zone.current;
      if (mark) {
        mark.hidden = !drop;
        if (drop) {
          const { left, top, width, height } = drop.box;
          Object.assign(mark.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
          mark.dataset.caret = width === 2 ? "" : "false";
          if (markLabel.current) markLabel.current.textContent = drop.label ? t(`inbox.tabs.${drop.label}`) : "";
        }
      }
    }, options);
    document.addEventListener("pointerup", (up) => {
      if (up.pointerId !== operation.pointer) return;
      if (operation.active) {
        suppressClick.current = true;
        const target = hit(up.clientX, up.clientY, operation.id, layout, tabs)?.target;
        if (target) moveDeskTab(task, operation.id, target);
      }
      cleanup();
    }, options);
    document.addEventListener("pointercancel", (cancel) => { if (cancel.pointerId === operation.pointer) cleanup(); }, options);
    window.addEventListener("blur", cleanup, options);
  }

  function showMenu(event: MouseEvent | KeyboardEvent) {
    const button = tabButton(event.target);
    const id = button?.closest<HTMLElement>("[data-desk-tab]")?.dataset.deskTab;
    const entry = entries.find((tab) => tab.id === id);
    if (!button || !entry || !task) return;
    event.preventDefault();
    const rect = button.getBoundingClientRect();
    const x = "clientX" in event && event.clientX ? event.clientX : rect.left;
    const y = "clientY" in event && event.clientY ? event.clientY : rect.bottom;
    setMenu({ entry, x, y });
  }

  function dismiss(restore: boolean) {
    if (menu && restore) focusDeskTab(menu.entry.id);
    setMenu(null);
  }

  useLayoutEffect(() => {
    if (!menu) return;
    const node = menuNode.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    node.style.left = `${Math.max(4, Math.min(menu.x, innerWidth - rect.width - 4))}px`;
    node.style.top = `${Math.max(4, Math.min(menu.y, innerHeight - rect.height - 4))}px`;
    node.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    const outside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !node.contains(event.target)) setMenu(null);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [menu]);

  useEscapeLayer(active || !!menu, ESCAPE_LAYER.popup, () => {
    if (active) cleanup();
    if (menu) dismiss(true);
  });

  const tabBar = useMemo(() => ({
    onPointerDown: (event: PointerEvent) => {
      suppressClick.current = false;
      live.current?.start(event);
    },
    onClickCapture: (event: MouseEvent) => {
      if (suppressClick.current && event.detail) {
        event.preventDefault();
        event.stopPropagation();
        suppressClick.current = false;
      }
    },
    onContextMenu: (event: MouseEvent) => live.current?.showMenu(event),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) live.current?.showMenu(event);
    },
  }), []);

  const menuItems: MenuAction[] = [];
  if (task && menu) {
    const { entry } = menu;
    const column = columnOf(entry.at);
    const other = opposite(column);
    const target = entries.find((tab) => columnOf(tab.at) === other)?.at ?? topOf(other);
    menuItems.push(
      { label: t(other === "right" ? "inbox.tabs.moveRight" : "inbox.tabs.moveCenter"), run: () => moveDeskTab(task, entry.id, { at: target }) },
      { label: t("inbox.tabs.splitDown"), disabled: !canSplit(layout, tabs, entry.id, column),
        run: () => moveDeskTab(task, entry.id, { column, split: "bottom" }) },
    );
    if (layout.split[column] !== null) menuItems.push({
      label: t("inbox.tabs.mergeSplit"), run: () => moveDeskTab(task, entry.id, { column, merge: true }),
    });
    menuItems.push({ label: t("inbox.tabs.resetLayout"), run: () => resetDeskLayout(entry.id) });
    if (!kinds[entry.ref.kind].fixed) menuItems.push({ label: t("inbox.tabs.closeTab"), run: () => closeDeskTab(task, entry) });
  }

  let feedback: ReactNode;
  if (active) feedback = createPortal(<>
    {!center && <div data-desk-drop-edge="center" style={centerEdge}>{t("inbox.tabs.moveCenter")}</div>}
    {!right && <div data-desk-drop-edge="right">{t("inbox.tabs.moveRight")}</div>}
    <div ref={zone} data-desk-drop-zone hidden><span ref={markLabel} /></div>
    <div ref={ghost} data-desk-drag-ghost className="shadow-float">{drag.current?.label}</div>
  </>, document.body);

  const popup = menu && createPortal(
    <div ref={menuNode} data-desk-menu role="menu" className="shadow-float" aria-label={t(columnOf(menu.entry.at) === "right" ? "inbox.tabs.rightLabel" : "inbox.tabs.label")}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) dismiss(false); }}
      onKeyDown={(event) => {
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "ArrowDown" ? (index + 1) % buttons.length
          : event.key === "ArrowUp" ? (index + buttons.length - 1) % buttons.length
          : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : null;
        if (next === null) return;
        event.preventDefault();
        buttons[next]?.focus();
      }}>
      {menuItems.map((item) => <button type="button" role="menuitem" key={item.label} disabled={item.disabled}
        onClick={() => { dismiss(false); item.run(); }}>{item.label}</button>)}
    </div>, document.body,
  );
  return { tabBar, feedback, popup };
}
