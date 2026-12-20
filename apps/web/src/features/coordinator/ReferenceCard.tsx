import { useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { useHoverCardInteraction, useHoverCardTarget } from "@/components/ui/hover-card";
import { useCanHover } from "@/lib/input-capabilities";
import { storedReaderTask, useViewStore } from "@/state/view-store";
import { LabelCard } from "./LabelPopover";

type Follow = () => void;
export type ReferenceCardSurface<T extends HTMLElement = HTMLElement> = {
  anchor: RefObject<T | null>;
  cardRef: RefObject<HTMLDivElement | null>;
  hovering: boolean;
  onEnter: () => void;
  onLeave: () => void;
  close: () => void;
};

/** Hover previews and opens directly with a mouse. A touch press opens the same card as a dialog. */
export function useReferenceCardOn<T extends HTMLElement>(
  resolve: (anchor: T, previewed: boolean) => Follow | Promise<Follow | undefined>,
  renderCard: (surface: ReferenceCardSurface<T>) => ReactNode,
  { opens = false, hoverPreview = true }: { opens?: boolean; hoverPreview?: boolean } = {},
) {
  const anchor = useRef<T>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const opening = useRef<Promise<Follow | undefined> | null>(null);
  const canHover = useCanHover();
  const [requestedMode, setMode] = useState<"hover" | "press" | null>(null);
  const mode = !hoverPreview && requestedMode === "hover" ? null : requestedMode;
  const close = () => { opening.current = null; setMode(null); };
  const hover = useHoverCardInteraction<T>({
    enabled: canHover && hoverPreview && mode !== "press", shown: mode === "hover", card: cardRef,
    open: () => { if (hoverPreview && !opening.current) setMode("hover"); },
    close: () => { if (!opening.current) close(); },
  });
  const complete = (follow: Follow | undefined) => {
    if (follow) { close(); follow(); }
    else setMode("press");
  };
  const direct = canHover || opens;
  const press = () => {
    hover.cancel();
    if (!direct) { setMode(mode === "press" ? null : "press"); return; }
    const from = anchor.current;
    if (opening.current || !from) return;
    const reader = storedReaderTask(useViewStore.getState());
    const destination = resolve(from, mode === "hover");
    if (typeof destination === "function") { complete(destination); return; }
    opening.current = destination;
    void destination.then(follow => {
      if (opening.current !== destination) return;
      opening.current = null;
      if (anchor.current !== from || storedReaderTask(useViewStore.getState()) !== reader) { close(); return; }
      complete(follow);
    });
  };
  return {
    anchor,
    trigger: { ...hover.handlers, onClick: press,
      "aria-haspopup": direct ? undefined : "dialog" as const },
    card: mode && renderCard({ anchor, cardRef, hovering: mode === "hover", onEnter: hover.cancel, onLeave: hover.leave, close }),
  };
}

export function ReferenceCard({ anchor, cardRef, hovering, onEnter, onLeave, name, header, close, action, children }: ReferenceCardSurface & {
  name: string; header: ReactNode; action: ReactNode; children: ReactNode;
}) {
  useHoverCardTarget(cardRef, hovering);
  return <LabelCard anchor={anchor} cardRef={cardRef} autoFocus={!hovering} onPointerEnter={onEnter} onPointerLeave={onLeave}
    name={name} header={header} close={close} actions={action}>{children}</LabelCard>;
}

export function ReferenceCardBody({ error, retry, pending, children }: {
  error: unknown; retry?: () => unknown; pending: boolean; children: ReactNode;
}) {
  return error ? <ReadFailure error={error} retry={retry} />
    : <>{children}<PendingRegion pending={pending} shape="title" /></>;
}

export function ReferenceOpenButton({ kind, open }: { kind: "task" | "deliverable" | "check"; open: () => void }) {
  const { t } = useTranslation("ui");
  return <button type="button" {...{ [`data-${kind}-card-open`]: "" }} className="rounded-sm border border-line px-2 py-1"
    onClick={open}>{t("input.openTask")}</button>;
}
