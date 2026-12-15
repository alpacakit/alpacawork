import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BackButton } from "@/components/ui/back-button";
import { Button, HEAD_MARK } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { backInViewer, closeView, subscribeStep, viewerBackStep } from "@/state/history-step";

/** The desktop viewer's frame, shared by everything read in it. The reader sets its available width. */
export function ViewerPanel({ kind, label, children }: {
  kind: "file" | "diff" | "checklist" | "deliverable"; label: string; children: ReactNode;
}) {
  // Menus and the catalog can stand over this panel.
  useEscapeLayer(true, ESCAPE_LAYER.dialog - 1, closeView);
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);
  return <section ref={panel} tabIndex={-1} aria-label={label} data-viewer={kind}
    data-diff-viewer={kind === "diff" ? "" : undefined}
    className="absolute inset-0 z-3 flex flex-col overflow-hidden bg-lit outline-none">
    {children}
  </section>;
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
