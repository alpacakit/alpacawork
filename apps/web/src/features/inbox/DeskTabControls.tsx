import { Icon, type IconName } from "@/components/ui/icon";
import { moveMenuFocus } from "@/components/ui/menu-move";
import { menuRow } from "@/components/ui/menu-rows";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { closeTabShortcut, MenuKey } from "@/features/chrome/shortcut-label";
import { useMemo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { columnOf, opposite, planSplit, shownAt, tabsAt, topOf, visibleSlots, type DeskArrangement, type Entry, type TaskTabs } from "./desk-layout";
import { closeDeskTab, closeDeskTabsBeside, deskModel, focusDeskTab, moveDeskTab, resetDeskLayout } from "./desk-tabs";
import { kinds } from "./tab-kinds";
import { startDeskDrag, type Caption } from "./desk-tab-drag";

type MenuAction = { label: string; icon?: IconName; key?: string; run: () => void; disabled?: boolean };
/** The tab the menu is about, and what it offers as it opens: the rows stay as they are while the menu goes. */
type Menu = { entry: Entry; tab: HTMLElement; groups: MenuAction[][] };
const tabButton = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLButtonElement>('[data-desk-tab] [role="tab"]') : null;

export function useDeskTabControls(task: string | null, entries: Entry[], layout: DeskArrangement, tabs: TaskTabs) {
  const { t } = useTranslation("ui");
  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [active, setActive] = useState(false);
  const drag = useRef<ReturnType<typeof startDeskDrag>>(undefined);
  const menuPoint = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null);
  const suppressClick = useRef(false);
  const live = useRef<{ start: (event: PointerEvent) => void; showMenu: (event: MouseEvent | KeyboardEvent) => void }>(null);
  live.current = { start, showMenu };
  useEffect(() => () => drag.current?.dispose(), [task]);
  useEffect(() => setMenuOpen(false), [task]);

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
    const tab = tabButton(event.target)?.closest<HTMLElement>("[data-desk-tab]");
    const entry = entries.find(({ id }) => id === tab?.dataset.deskTab);
    if (!tab || !entry || !task) return;
    event.preventDefault();
    // Under the tab, whose name stays readable, at the pointer's side.
    const { left, bottom } = tab.getBoundingClientRect();
    const x = "clientX" in event && event.clientX ? event.clientX : left;
    menuPoint.current = { getBoundingClientRect: () => new DOMRect(x, bottom, 0, 0) };
    setMenu({ entry, tab, groups: actionsFor(task, entry) });
    setMenuOpen(true);
  }

  function actionsFor(task: string, entry: Entry): MenuAction[][] {
    const column = columnOf(entry.at);
    const other = opposite(column);
    const target = entries.find((tab) => columnOf(tab.at) === other)?.at ?? topOf(other);
    const fixed = !!kinds[entry.ref.kind].fixed;
    const beside = tabsAt(layout, tabs, entry.at);
    const closable = (among: Entry[]) => among.filter((tab) => tab.id !== entry.id && !kinds[tab.ref.kind].fixed);
    const others = closable(beside);
    const after = closable(beside.slice(beside.findIndex((tab) => tab.id === entry.id)));
    const place: MenuAction[] = [];
    // A window with room for one column has no other to move to.
    if (!deskModel(task).store.getState().oneColumn) place.push(
      { label: t(other === "right" ? "inbox.tabs.moveRight" : "inbox.tabs.moveCenter"), icon: "columns", run: () => moveDeskTab(task, entry.id, { at: target }) });
    place.push(visibleSlots(layout, tabs).filter(at => columnOf(at) === column).length === 2
      ? { label: t("inbox.tabs.mergeSplit"), icon: "rows", run: () => moveDeskTab(task, entry.id, { column, merge: true }) }
      : { label: t("inbox.tabs.dropDown"), icon: "rows", disabled: !planSplit(layout, tabs, entry.id, { column, split: "bottom" }),
        run: () => moveDeskTab(task, entry.id, { column, split: "bottom" }) });
    place.push({ label: t("inbox.tabs.resetLayout"), icon: "reload", run: () => resetDeskLayout(entry.id) });
    return [place, [
      // Opening the menu brings its pane to the front, so the key closes the tab shown there.
      { label: t("inbox.tabs.closeTab"), icon: "close", key: !fixed && shownAt(layout, tabs, entry.at)?.id === entry.id ? closeTabShortcut() : undefined,
        disabled: fixed, run: () => closeDeskTab(task, entry) },
      { label: t("inbox.tabs.closeOthers"), disabled: !others.length, run: () => closeDeskTabsBeside(task, entry, others) },
      { label: t("inbox.tabs.closeAfter"), disabled: !after.length, run: () => closeDeskTabsBeside(task, entry, after) },
    ]];
  }

  // The tab the menu is about stays marked while the pointer is in the menu.
  useLayoutEffect(() => {
    if (!menu || !menuOpen) return;
    menu.tab.dataset.deskMenu = "";
    return () => { delete menu.tab.dataset.deskMenu; };
  }, [menu, menuOpen]);

  useEscapeLayer(active, ESCAPE_LAYER.popup, () => drag.current?.cancel());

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

  const popup = <Popover open={menuOpen} onOpenChange={setMenuOpen}>
    <PopoverAnchor virtualRef={menuPoint} />
    <PopoverContent role="menu" pad="menu" className="w-auto min-w-48" onKeyDown={moveMenuFocus}
      aria-label={menu ? t(columnOf(menu.entry.at) === "right" ? "inbox.tabs.rightLabel" : "inbox.tabs.label") : undefined}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (menu && document.activeElement === document.body) focusDeskTab(menu.entry.id);
      }}>
      {menu?.groups.map((items, index) => <div key={index} role="group" className={cn(index > 0 && "mt-1 border-t border-line pt-1")}>
        {items.map(({ label, icon, key, disabled, run }) => <button key={label} type="button" role="menuitem" disabled={disabled} className={menuRow(false)}
          onClick={() => { setMenuOpen(false); run(); }}>
          {icon ? <Icon name={icon} className="size-4 text-muted" /> : <span className="size-4 flex-none" />}
          <span className="flex-1 whitespace-nowrap">{label}</span>
          {key && <MenuKey>{key}</MenuKey>}
        </button>)}
      </div>)}
    </PopoverContent>
  </Popover>;
  return { tabBar, popup };
}
