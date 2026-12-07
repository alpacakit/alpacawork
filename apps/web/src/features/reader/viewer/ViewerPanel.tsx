import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { BackButton } from "@/components/ui/back-button";
import { Button, HEAD_MARK } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { arise, duration } from "@/lib/motion";
import { useSurfaceDocument } from "@/lib/surface";
import { cn } from "@/lib/utils";
import { backInViewer, closeView, subscribeStep, viewerBackStep } from "@/state/history-step";
import { usePanelGoing } from "../panel-going";

/** Beside the docked reader, or over its reports when it takes the screen. */
export type ViewerPlace = "page" | "reader";

/** The desktop viewer's frame, shared by everything read in it. The reader sets its available width. */
export function ViewerPanel({ kind, label, place, children }: {
  kind: "file" | "diff" | "checklist"; label: string; place: ViewerPlace; children: ReactNode;
}) {
  const at = useSurfaceDocument();
  // Menus and the catalog can stand over this panel.
  useEscapeLayer(true, ESCAPE_LAYER.dialog - 1, closeView);
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    panel.current?.focus({ preventScroll: true });
    if (place === "page") arise(panel.current, { step: "slow", delay: duration("fast") / 2 });
  }, [place]);
  usePanelGoing(panel, place === "page" ? (now, before) => !!before.view && !now.view : null, "sink", [place]);
  const section = <section ref={panel} tabIndex={-1} aria-label={label} data-viewer={kind} data-viewer-place={place}
    data-diff-viewer={kind === "diff" ? "" : undefined}
    className={cn("flex flex-col overflow-hidden bg-lit outline-none", place === "page"
      ? "fixed top-(--window-top) bottom-(--window-foot) right-(--window-right) left-[calc(var(--window-fit)+var(--spacing-window)+var(--window-left))] z-(--layer-view) rounded-pane border-hairline border-lit-line shadow-float"
      : "absolute inset-0 z-3")}>
    {children}
  </section>;
  return place === "page" ? createPortal(section, at.querySelector("[data-page]") ?? at.body) : section;
}

export function ViewerDesktopClose() {
  const { t } = useTranslation("reader");
  const label = t("viewer.close");
  return <Button variant="ghost" size="icon" data-viewer-close="" aria-label={label} title={label} className={HEAD_MARK}
    onClick={closeView}><Icon name="close" /></Button>;
}

export function ViewerDesktopBack() {
  const { t } = useTranslation("reader");
  const previous = useSyncExternalStore(subscribeStep, viewerBackStep);
  return previous && <BackButton data-viewer-back label={t("readerHeader.back")} onClick={backInViewer} />;
}
