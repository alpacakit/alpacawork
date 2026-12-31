import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useOpeningState } from "@/components/ui/opened-place";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { closeView } from "@/state/history-step";
import { tipKey } from "@/features/inbox/ui/tooltip";

/** The desktop viewer's frame, shared by everything read in it. The reader sets its available width. */
export function ViewerPanel({ kind, label, children }: {
  kind: "file" | "diff" | "check-catalog"; label: string; children: ReactNode;
}) {
  // Menus can stand over this panel.
  useEscapeLayer(true, ESCAPE_LAYER.dialog - 1, closeView);
  const panel = useRef<HTMLElement>(null);
  const shown = useOpeningState() === "shown";
  useLayoutEffect(() => {
    if (shown) panel.current?.focus({ preventScroll: true });
  }, [shown]);
  return <section ref={panel} tabIndex={-1} aria-label={label} data-viewer={kind}
    data-diff-viewer={kind === "diff" ? "" : undefined}
    className="absolute inset-0 z-3 flex flex-col overflow-hidden bg-surface outline-none">
    {children}
  </section>;
}

export function ViewerDesktopClose() {
  const { t } = useTranslation("reader");
  const label = t("viewer.close");
  return <Button variant="quiet" size="icon" data-viewer-close="" aria-label={label} title={label} {...tipKey("Esc")}
    onClick={closeView}><Icon name="close" /></Button>;
}
