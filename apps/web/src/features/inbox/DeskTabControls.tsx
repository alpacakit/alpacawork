import { menuRow } from "@/components/ui/menu-rows";
import { useMemo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { columnOf, opposite, planSplit, topOf, visibleSlots, type DeskArrangement, type Entry, type TaskTabs } from "./desk-layout";
import { closeDeskTab, deskModel, focusDeskTab, moveDeskTab, resetDeskLayout } from "./desk-tabs";
import { kinds } from "./tab-kinds";
import { startDeskDrag, type Caption } from "./desk-tab-drag";

type Menu = { entry: Entry; x: number; y: number };
type MenuAction = { label: string; run: () => void; disabled?: boolean };
const tabButton = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLButtonElement>('[data-desk-tab] [role="tab"]') : null;

export function useDeskTabControls(task: string | null, entries: Entry[], layout: DeskArrangement, tabs: TaskTabs) {
  const { t } = useTranslation("ui");
  const [menu, setMenu] = useState<Menu | null>(null);
  const [active, setActive] = useState(false);
  const drag = useRef<ReturnType<typeof startDeskDrag>>(undefined);
  const menuNode = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const live = useRef<{ start: (event: PointerEvent) => void; showMenu: (event: MouseEvent | KeyboardEvent) => void }>(null);
  live.current = { start, showMenu };
  useEffect(() => () => drag.current?.dispose(), [task]);
  useEffect(() => setMenu(null), [task]);

  function start(event: PointerEvent) {
    const source = tabButton(event.target)?.closest<HTMLElement>("[data-desk-tab]");
    if (!task || !source || event.button !== 0 || !event.isPrimary || drag.current) return;
    const captions: Record<Caption, string> = {
      dropHere: t("inbox.tabs.dropHere"), dropUp: t("inbox.tabs.dropUp"), dropDown: t("inbox.tabs.dropDown"),
      dropRight: t("inbox.tabs.dropRight"), dropCenter: t("inbox.tabs.dropCenter"),
    };
    drag.current = startDeskDrag(event.nativeEvent, source, task,
      (caption) => captions[caption],
      (moving) => { setActive(moving); if (!moving) drag.current = undefined; },
      () => { suppressClick.current = true; });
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
    if (active) drag.current?.cancel();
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
    // A window with room for one column has no other to move to.
    if (!deskModel(task).store.getState().oneColumn) menuItems.push(
      { label: t(other === "right" ? "inbox.tabs.moveRight" : "inbox.tabs.moveCenter"), run: () => moveDeskTab(task, entry.id, { at: target }) });
    menuItems.push(
      { label: t("inbox.tabs.splitDown"), disabled: !planSplit(layout, tabs, entry.id, { column, split: "bottom" }),
        run: () => moveDeskTab(task, entry.id, { column, split: "bottom" }) },
    );
    if (visibleSlots(layout, tabs).filter(at => columnOf(at) === column).length === 2) menuItems.push({
      label: t("inbox.tabs.mergeSplit"), run: () => moveDeskTab(task, entry.id, { column, merge: true }),
    });
    menuItems.push({ label: t("inbox.tabs.resetLayout"), run: () => resetDeskLayout(entry.id) });
    if (!kinds[entry.ref.kind].fixed) menuItems.push({ label: t("inbox.tabs.closeTab"), run: () => closeDeskTab(task, entry) });
  }

  const popup = menu && createPortal(
    <div ref={menuNode} role="menu" className="fixed z-(--layer-dialog) flex w-60 flex-col frame-box-1 frame-lined border-lit-line surface-raised text-ink shadow-float" aria-label={t(columnOf(menu.entry.at) === "right" ? "inbox.tabs.rightLabel" : "inbox.tabs.label")}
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
      {menuItems.map((item) => <button type="button" role="menuitem" key={item.label} disabled={item.disabled} className={menuRow(false)}
        onClick={() => { dismiss(false); item.run(); }}>{item.label}</button>)}
    </div>, document.body,
  );
  return { tabBar, popup };
}
