import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ColumnEdge, type RightPlacement } from "./column-width";
import { deskModel, useDeskPeekVisibility } from "./desk-tabs";
import { useRightPeek } from "./right-peek";
import { PinIcon } from "./ui/pin-icon";
import { inboxTip } from "./ui/tooltip";

export type DockContent = {
  key: string;
  visible: boolean;
  resize: boolean;
  render: (pin: ReactNode, expanded: boolean) => ReactNode;
  strip: (open: (event: MouseEvent<HTMLButtonElement>) => void, expanded: boolean) => ReactNode;
};
export function RightDock({ placement, desk, widgets, body }: {
  placement: RightPlacement;
  desk?: DockContent;
  widgets?: (interaction: ReturnType<typeof useRightPeek>) => ReactNode;
  body?: ReactNode;
}) {
  const { t } = useTranslation("ui");
  const key = desk?.key ?? null;
  const { store, pin: preference } = deskModel(key);
  const request = store(state => desk ? state.peekRequest : undefined);
  const interaction = useRightPeek(placement === "pinned", request, desk?.visible ?? true, preference);
  useLayoutEffect(() => {
    if (request && store.getState().peekRequest === request) store.setState({ peekRequest: undefined });
  }, [request, store]);
  const { mode, pinned, peek, instant } = interaction;
  const panelRef = useRef<HTMLElement>(null);
  const [retainPreview, setRetainPreview] = useState(false);
  const exiting = mode === "closed" && !instant && retainPreview;
  const deskPeek = !!desk?.visible && peek;
  useLayoutEffect(() => {
    if (deskPeek) {
      setRetainPreview(true);
      return;
    }
    if (!exiting) {
      setRetainPreview(false);
      return;
    }
    // Keep this surface mounted through its CSS transition so a returning pointer
    // can reverse it without remounting the tab or losing its scroll position.
    let active = true;
    const frame = requestAnimationFrame(() => {
      const moves = panelRef.current?.getAnimations?.() ?? [];
      void Promise.allSettled(moves.map(move => move.finished)).then(() => {
        if (active) setRetainPreview(false);
      });
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [deskPeek, exiting]);
  useDeskPeekVisibility(key, deskPeek);
  const label = t("inbox.side");
  const togglePin = useRef(interaction.togglePin);
  togglePin.current = interaction.togglePin;
  const pin = useCallback(() => togglePin.current(), []);
  const onPin = placement === "compact" ? undefined : pin;
  const pinButton = useMemo(() => onPin && <PinButton pinned={pinned} onClick={onPin} />, [onPin, pinned]);
  if (desk && !desk.visible) return null;
  const panel = (
    <div data-inbox-right={mode} data-desk-right={desk ? "" : undefined} ref={interaction.rootRef}>
      {!pinned && (
        <section data-inbox-right-strip aria-label={label}>
          {/* The desk strip stays beside its preview, so it owns the pin until the panel is pinned. */}
          {onPin && <PinButton pinned={false} covered={peek && !desk} side="left" onClick={onPin} />}
          {desk?.strip(interaction.openTab, peek)}
          {widgets?.(interaction)}
        </section>
      )}
      <aside id="inbox-right-panel" ref={panelRef} data-inbox-right-panel data-state={mode}
        data-exiting={exiting || undefined} data-instant={instant || undefined}
        aria-label={label} aria-hidden={exiting || undefined} inert={mode === "closed" && !exiting}>
        {desk ? <div className="contents" inert={exiting}>
          {desk.render(pinned ? pinButton : undefined, pinned || peek || exiting)}
        </div> : <>
          <header data-inbox-right-head>
            <h2 data-inbox-right-title>{label}</h2>
            {pinButton}
          </header>
          {(pinned || peek) && body}
        </>}
      </aside>
    </div>
  );
  if (!desk) return panel;
  return <div data-inbox-col data-inbox-side={pinned ? "pinned" : "strip"} className="flex min-h-0 min-w-0 flex-col">
    {pinned && desk.resize && <ColumnEdge column="right" desk={desk.key} />}
    {panel}
  </div>;
}

const PinButton = memo(function PinButton({
  pinned,
  covered = false,
  side,
  onClick,
}: {
  pinned: boolean;
  covered?: boolean;
  side?: "left";
  onClick: () => void;
}) {
  const { t } = useTranslation("ui");
  const label = t(pinned ? "inbox.rightPin.unpin" : "inbox.rightPin.pin");
  return (
    <button
      type="button"
      data-inbox-icon-button
      data-inbox-right-icon-button
      data-inbox-right-pin
      onClick={onClick}
      aria-label={label}
      aria-pressed={pinned}
      tabIndex={covered ? -1 : undefined}
      {...inboxTip(label, side)}
    >
      <PinIcon />
    </button>
  );
});
