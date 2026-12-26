import { duration, easing, reducedMotion } from "@/lib/motion";
import { scheduleFrame } from "@/lib/scroll-hub";
import { columnOf, drawnDesk, emptyTabs, MIN_SLOT_HEIGHT, moveTab, opposite, planSplit, tabsAt, topOf, visibleSlots, type MoveTarget } from "./desk-layout";
import { deskModel, moveDeskTab } from "./desk-tabs";
import { COLUMN_MIN } from "./column-fit";
import type { Column, Slot } from "./tab-kinds";

export type Caption = "dropHere" | "dropUp" | "dropDown" | "dropRight" | "dropCenter";
type Gap = { bar: HTMLElement; before?: HTMLElement; tabs: HTMLElement[] };
type Drop = { target: MoveTarget; caption: Caption } & (
  | { gap: Gap }
  | { box: DOMRect; edge?: number }
);
const inset = (box: DOMRect) => new DOMRect(box.left + 6, box.top + 6, box.width - 12, box.height - 12);
const place = (left: number, top: number) => `translate(${left}px, ${top}px)`;

function edgeDrop(x: number, y: number, column: Column, main: HTMLElement): Drop | undefined {
  const bounds = main.getBoundingClientRect();
  const list = main.querySelector("[data-inbox-left]")?.getBoundingClientRect() ?? bounds;
  const style = getComputedStyle(main);
  const rtl = style.direction === "rtl";
  const fromLeft = column === "center" !== rtl;
  const gap = parseFloat(style.columnGap) || 0;
  const padding = parseFloat(style.paddingInlineEnd) || 0;
  // The right column would stand before the Overview, whose near edge then takes the drop.
  const overview = main.querySelector("[data-inbox-side]")?.getBoundingClientRect();
  const end = overview ? (rtl ? overview.right + gap : overview.left - gap) : rtl ? bounds.left + padding : bounds.right - padding;
  const boundary = column === "center" ? (rtl ? list.left - gap : list.right + gap) : end;
  const inward = fromLeft ? x - boundary : boundary - x;
  if (y < list.top || y >= list.bottom || Math.abs(inward) > 160 || (column === "center" && inward < 0)) return;
  // As the grid will draw the two (workbench.css): the right column at the person's width, else half of the room.
  const room = Math.abs(end - (rtl ? list.left - gap : list.right + gap)) - gap;
  const kept = parseFloat(style.getPropertyValue("--layout-right-w")) || room / 2;
  const right = Math.max(COLUMN_MIN, Math.min(kept, room - COLUMN_MIN));
  const width = column === "right" ? right : Math.max(COLUMN_MIN, room - right);
  const box = new DOMRect(fromLeft ? boundary : boundary - width, list.top, width, list.height);
  return { target: { at: topOf(column) }, box: inset(box), edge: fromLeft ? -120 : 120, caption: column === "right" ? "dropRight" : "dropCenter" };
}

function hit(x: number, y: number, id: string, main: HTMLElement, task: string): Drop | undefined {
  const { store, preferences } = deskModel(task);
  const { tasks, oneColumn } = store.getState();
  const saved = preferences.get(), all = tasks[task] ?? emptyTabs;
  const { layout, tabs } = drawnDesk(saved, all, oneColumn);
  const element = document.elementFromPoint(x, y);
  if (!element || !main.contains(element)) return;
  const edge = !layout.maximized && !oneColumn && (
    (!main.querySelector('[data-desk-column="right"]') && edgeDrop(x, y, "right", main))
    || (!main.querySelector('[data-desk-column="center"]') && edgeDrop(x, y, "center", main))
  );
  const bar = element.closest<HTMLElement>("[data-inbox-tabbar]");
  // A tab strip stays a precise insertion target even inside the edge's wider hit area.
  if (edge && !bar) return edge;
  const slot = element.closest<HTMLElement>("[data-desk-slot]");
  if (!slot) return;
  const at = slot.dataset.deskSlot as Slot;
  const column = columnOf(at);
  if (bar) {
    const rtl = getComputedStyle(bar).direction === "rtl";
    const children = [...bar.querySelectorAll<HTMLElement>("[data-desk-tab]:not([data-desk-tucked])")];
    const sourceIndex = children.findIndex((tab) => tab.dataset.deskTab === id);
    const others = children.filter((tab) => tab.dataset.deskTab !== id);
    const left = bar.getBoundingClientRect().left - bar.scrollLeft;
    // offsetLeft stays at the unshifted position while the gap eases open.
    const before = others.find((tab) => {
      const middle = left + tab.offsetLeft + tab.offsetWidth / 2;
      return rtl ? x > middle : x < middle;
    });
    const noChange = sourceIndex !== -1 && nextIndex(others, before) === sourceIndex;
    const gap = noChange ? { bar, tabs: [] } : { bar, before, tabs: others };
    return { target: { at, before: before?.dataset.deskTab }, gap, caption: "dropHere" };
  }
  const box = slot.getBoundingClientRect();
  const body = slot.querySelector("[data-desk-body]")?.getBoundingClientRect();
  const pane = slot.closest<HTMLElement>("[data-desk-column]");
  const gap = pane ? parseFloat(getComputedStyle(pane).rowGap) || 0 : 0;
  const space = box.height - gap;
  if (body && space >= MIN_SLOT_HEIGHT * 2) {
    const ratio = (y - body.top) / body.height;
    const barBottom = slot.querySelector("[data-inbox-tabbar]")?.getBoundingClientRect().bottom ?? body.top;
    // Keep the middle of another pane available for joining it.
    const split = y >= barBottom + 24 && ratio >= 0 && ratio < 0.15 ? "top" : ratio > 0.5 ? "bottom" : null;
    if (split) {
      const target = { column, split } as const;
      const plan = planSplit(saved, all, id, target, oneColumn);
      if (plan) {
        const result = moveTab(saved, { [task]: all }, task, id, target, oneColumn);
        const next = drawnDesk(result.layout, result.tasks[task] ?? emptyTabs, oneColumn);
        const remaining = visibleSlots(next.layout, next.tabs);
        const other = opposite(column);
        const removed = remaining.every(at => columnOf(at) !== other)
          ? main.querySelector(`[data-desk-column="${other}"]`)?.getBoundingClientRect()
          : undefined;
        const left = Math.min(box.left, removed?.left ?? box.left);
        const right = Math.max(box.right, removed?.right ?? box.right);
        const upper = Math.max(MIN_SLOT_HEIGHT, Math.min(space - MIN_SLOT_HEIGHT, space * plan.ratio));
        const bottom = split === "bottom";
        return {
          target,
          box: inset(new DOMRect(left, bottom ? box.top + upper + gap : box.top, right - left, bottom ? space - upper : upper)),
          caption: bottom ? "dropDown" : "dropUp",
        };
      }
    }
  }
  if (tabsAt(layout, tabs, at).some((tab) => tab.id === id)) return;
  return { target: { at }, box: inset(box), caption: column === "right" ? "dropRight" : "dropCenter" };
}

const nextIndex = (tabs: HTMLElement[], before?: HTMLElement) => before ? tabs.indexOf(before) : tabs.length;

function measureGap(gap: Gap, width: number) {
  const { bar, before, tabs } = gap;
  const last = tabs.at(-1);
  if (!last) return;
  const style = getComputedStyle(bar);
  const rtl = style.direction === "rtl";
  const space = Number.parseFloat(style.columnGap) || 0;
  const anchor = before ?? last;
  const left = before
    ? before.offsetLeft + (rtl ? before.offsetWidth - width : 0)
    : rtl ? last.offsetLeft - space - width : last.offsetLeft + last.offsetWidth + space;
  return { bar, left, top: anchor.offsetTop, shift: (rtl ? -1 : 1) * width, tabs: tabs.slice(nextIndex(tabs, before)) };
}

export function startDeskDrag(
  event: PointerEvent,
  source: HTMLElement,
  task: string,
  translate: (caption: Caption) => string,
  onActive: (active: boolean) => void,
  suppressClick: () => void,
) {
  const main = source.closest("main");
  const id = source.dataset.deskTab;
  if (!main || !id) return;
  const origin = source.getBoundingClientRect();
  const grabX = event.clientX - origin.left, grabY = event.clientY - origin.top;
  const controller = new AbortController();
  const { signal } = controller;
  const layer = document.createElement("div");
  layer.dataset.inbox = "columns";
  layer.dataset.deskDragLayer = "";
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  const preview = document.createElement("div");
  preview.dataset.deskDropZone = "";
  const previewFrame = document.createElement("div");
  previewFrame.dataset.deskPreviewFrame = "";
  previewFrame.append(preview);
  const ghost = document.createElement("div");
  ghost.dataset.deskDragGhost = "";
  const chip = source.cloneNode(true) as HTMLElement;
  delete chip.dataset.deskTab;
  chip.dataset.active = "";
  chip.dataset.deskGhostChip = "";
  chip.querySelector("[data-inbox-tab-close]")?.remove();
  chip.classList.add("shadow-float");
  chip.style.height = `${origin.height}px`;
  const captions = document.createElement("div");
  captions.dataset.deskCaption = "";
  ghost.append(chip, captions);
  layer.append(previewFrame, ghost);
  const placeholder = document.createElement("div");
  placeholder.dataset.deskGap = "";

  let active = false;
  let settling = false;
  let chipWidth = origin.width;
  let anchorX = grabX;
  const lift = reducedMotion() ? 1 : 1.03;
  let left = origin.left, top = origin.top;
  let drop: Drop | undefined;
  let lastCaption: Caption | undefined;
  let lastPreview: { box: DOMRect; edge?: number } | undefined;
  let previewMotion: Animation | undefined;
  let cancelFrame: (() => void) | undefined;
  let ghostHeight = 0;
  let captionHeight = 0;
  let captionWidths: Map<Caption, number>;
  const moving = {};
  const labels: readonly Caption[] = ["dropHere", "dropUp", "dropDown", "dropRight", "dropCenter"];
  const captionText = (label: Caption) => {
    const text = document.createElement("span");
    text.textContent = translate(label);
    return text;
  };

  function clearGap() {
    if (drop && "gap" in drop) {
      for (const tab of drop.gap.tabs) tab.style.removeProperty("--desk-gap-shift");
      placeholder.remove();
    }
  }

  function previewChanged(next: Drop | undefined) {
    const shape = next && "box" in next ? next : undefined;
    if (!shape || !lastPreview) return shape !== lastPreview;
    const { box, edge } = shape;
    const previous = lastPreview.box;
    return edge !== lastPreview.edge || previous.x !== box.x || previous.y !== box.y
      || previous.width !== box.width || previous.height !== box.height;
  }

  function drawPreview(next: Drop | undefined, old?: DOMRect) {
    const shape = next && "box" in next ? next : undefined;
    previewMotion?.cancel();
    if (!shape) {
      if (!lastPreview) return;
      preview.style.opacity = "0";
      if (lastPreview.edge && !settling && !reducedMotion()) preview.style.transform = place(lastPreview.edge, 0);
      lastPreview = undefined;
      return;
    }
    const { box, edge } = shape;
    Object.assign(preview.style, {
      left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
      opacity: "1", transform: "none",
    });
    if (!reducedMotion() && (old || edge)) {
      const start = old
        ? place(old.left - box.left + (old.width - box.width) / 2, old.top - box.top + (old.height - box.height) / 2)
        : place(edge ?? 0, 0);
      previewMotion = preview.animate([{ transform: start }, { transform: "none" }], { duration: duration("base"), easing: easing("out") });
    }
    lastPreview = shape;
  }

  function caption(next: Caption | undefined, opacity: string) {
    if (lastCaption === next) return;
    const previous = captions.lastElementChild;
    for (const older of [...captions.children]) if (older !== previous) older.remove();
    if (previous) {
      previous.animate([{ opacity }, { opacity: 0 }], { duration: duration("fast"), fill: "forwards" })
        .addEventListener("finish", () => previous.remove(), { once: true });
    }
    if (next) {
      const text = captionText(next);
      text.dataset.deskCaptionLabel = next;
      captions.append(text);
      text.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration("fast") });
    }
    lastCaption = next;
  }

  function moveFrame(x: number, y: number) {
    const next = hit(x, y, id!, main!, task);
    const prevGap = drop && "gap" in drop ? drop.gap : undefined;
    const nextGap = next && "gap" in next ? next.gap : undefined;
    const gapChanged = prevGap?.bar !== nextGap?.bar || prevGap?.before !== nextGap?.before || prevGap?.tabs.length !== nextGap?.tabs.length;
    const gap = gapChanged && nextGap ? measureGap(nextGap, chipWidth) : undefined;
    const changePreview = previewChanged(next);
    const oldPreview = changePreview && lastPreview && next && "box" in next ? preview.getBoundingClientRect() : undefined;
    const nextCaption = next?.caption;
    const previousCaption = captions.lastElementChild as HTMLElement | null;
    const opacity = nextCaption !== lastCaption && previousCaption ? getComputedStyle(previousCaption).opacity : "1";
    const captionLabels = nextCaption === lastCaption
      ? Array.from(captions.children, (child) => (child as HTMLElement).dataset.deskCaptionLabel as Caption)
      : [previousCaption?.dataset.deskCaptionLabel as Caption | undefined, nextCaption];
    const captionWidth = Math.max(0, ...captionLabels.map(label => label ? captionWidths.get(label) ?? 0 : 0));
    const overhang = Math.max(0, (captionWidth - chipWidth) / 2);
    const side = 8;
    const minX = side + Math.max(overhang, anchorX * (lift - 1));
    const maxX = innerWidth - side - chipWidth - Math.max(overhang, (chipWidth - anchorX) * (lift - 1));
    left = Math.max(minX, Math.min(maxX, x - anchorX));
    const height = ghostHeight + (captionLabels.some(Boolean) ? captionHeight : 0);
    top = Math.max(side, Math.min(innerHeight - side - height, y - grabY));

    cancelFrame = scheduleFrame(moving, "write", () => {
      cancelFrame = undefined;
      if (gapChanged) {
        clearGap();
        if (gap) {
          placeholder.style.cssText = `left:${gap.left}px;top:${gap.top}px;width:${chipWidth}px;height:${origin.height}px`;
          gap.bar.append(placeholder);
          for (const tab of gap.tabs) tab.style.setProperty("--desk-gap-shift", `${gap.shift}px`);
        }
      }
      if (changePreview) drawPreview(next, oldPreview);
      caption(nextCaption, opacity);
      ghost.style.transform = place(left, top);
      drop = next;
    });
  }

  function dispose() {
    controller.abort();
    cancelFrame?.();
    clearGap();
    source.removeAttribute("data-desk-dragging");
    if (active && !settling) document.documentElement.removeAttribute("data-desk-grabbing");
    layer.remove();
    onActive(false);
  }

  function finish(target?: MoveTarget) {
    if (!active || settling) { if (!settling) dispose(); return; }
    settling = true;
    suppressClick();
    const lastText = captions.lastElementChild;
    const opacity = lastText ? getComputedStyle(lastText).opacity : "1";
    controller.abort();
    cancelFrame?.();
    clearGap();
    document.documentElement.removeAttribute("data-desk-grabbing");
    drawPreview(undefined);
    caption(undefined, opacity);
    if (target) {
      source.removeAttribute("data-desk-dragging");
      moveDeskTab(task, id!, target);
    }
    requestAnimationFrame(() => {
      if (!layer.isConnected) return;
      const landed = [...main!.querySelectorAll<HTMLElement>(`[data-desk-tab="${CSS.escape(id!)}"]`)]
        .find((tab) => tab.getClientRects().length);
      const end = landed?.getBoundingClientRect() ?? origin;
      const reduce = reducedMotion();
      const endPose = `${place(end.left, end.top)} scale(${end.width / chipWidth}, ${end.height / origin.height})`;
      chip.style.scale = "1";
      if (target && landed) {
        landed.dataset.deskLanding = "";
        if ("split" in target) {
          const row = landed.closest("[data-desk-row]");
          row?.animate(reduce ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }],
            { duration: duration("base"), easing: easing("out") });
        }
      }
      ghost.animate([
        { transform: place(left, top), opacity: 1 },
        { transform: reduce ? place(left, top) : endPose, opacity: target && !reduce ? 1 : 0 },
      ], { duration: duration("base"), easing: easing("out"), fill: "forwards" }).addEventListener("finish", () => {
        source.removeAttribute("data-desk-dragging");
        layer.remove();
        onActive(false);
        if (target && landed) {
          landed.dataset.deskLanding = "wash";
          setTimeout(() => landed.removeAttribute("data-desk-landing"), duration("read"));
        }
      }, { once: true });
    });
  }

  document.addEventListener("dragstart", (move) => move.preventDefault(), { signal });
  document.addEventListener("pointermove", (move) => {
    if (event.pointerId !== move.pointerId) return;
    if (!active) {
      if (Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < 6) return;
      active = true;
      const bounds = main.getBoundingClientRect();
      const style = getComputedStyle(main);
      const clip = `inset(0 ${Math.max(0, innerWidth - bounds.right + parseFloat(style.paddingRight))}px 0 ${Math.max(0, bounds.left + parseFloat(style.paddingLeft))}px)`;
      const samples = labels.map(label => [label, captionText(label)] as const);
      const meter = captions.cloneNode() as HTMLDivElement;
      Object.assign(meter.style, { position: "absolute", visibility: "hidden" });
      meter.append(...samples.map(([, sample]) => sample));
      layer.append(meter);
      document.body.append(layer);
      // The ghost and all captions share one measurement when the drag starts.
      chipWidth = chip.offsetWidth;
      ghostHeight = ghost.offsetHeight;
      captionWidths = new Map(samples.map(([label, sample]) => [label, sample.offsetWidth]));
      captionHeight = meter.offsetHeight;
      anchorX = Math.max(0, Math.min(anchorX, chipWidth));
      meter.remove();
      previewFrame.style.clipPath = clip;
      ghost.style.width = `${chipWidth}px`;
      source.dataset.deskDragging = "";
      document.documentElement.dataset.deskGrabbing = "";
      if (lift > 1) {
        chip.style.transformOrigin = `${anchorX}px ${grabY}px`;
        chip.animate([{ scale: 1 }, { scale: lift }], { duration: duration("fast"), easing: easing("out") });
        chip.style.scale = String(lift);
      }
      onActive(true);
    }
    cancelFrame = scheduleFrame(moving, "read", () => moveFrame(move.clientX, move.clientY));
  }, { signal });
  document.addEventListener("pointerup", (up) => {
    if (event.pointerId === up.pointerId) finish(active ? hit(up.clientX, up.clientY, id, main, task)?.target : undefined);
  }, { signal });
  document.addEventListener("pointercancel", (cancelled) => {
    if (event.pointerId === cancelled.pointerId) finish();
  }, { signal });
  window.addEventListener("blur", () => finish(), { signal });
  return { cancel: () => finish(), dispose };
}
