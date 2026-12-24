import { memo, useCallback, useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ColumnSlot } from "./column";
import { ColumnEdge, type RightPlacement } from "./column-width";
import { deskModel, useDeskPeekVisibility } from "./desk-tabs";
import { useRightPeek } from "./right-peek";
import { PinIcon } from "./ui/pin-icon";
import { inboxTip } from "./ui/tooltip";
import { Button } from "@/components/ui/button";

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
  const { mode, pinned, peek, instant, exit } = interaction;
  const deskExit = desk && exit;
  useDeskPeekVisibility(key, !!desk?.visible && peek);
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
      <aside id="inbox-right-panel" data-inbox-right-panel data-state={mode}
        data-exiting={deskExit} data-instant={instant || undefined}
        aria-label={label} aria-hidden={deskExit ? true : undefined} inert={mode === "closed" && deskExit !== "pointer-leave"}>
        {desk ? <div className="contents" inert={deskExit === "pointer-leave"}>
          {desk.render(pinned ? pinButton : undefined, pinned || peek || !!deskExit)}
        </div> : <>
          <header data-inbox-right-head className="pane-side">
            <h2 className="min-w-0 truncate text-sm font-medium text-muted">{label}</h2>
            {pinButton}
          </header>
          {(pinned || peek) && body}
        </>}
      </aside>
    </div>
  );
  if (!desk) return panel;
  return <ColumnSlot data-inbox-side={pinned ? "pinned" : "strip"}>
    {pinned && desk.resize && <ColumnEdge column="right" desk={desk.key} />}
    {panel}
  </ColumnSlot>;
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
    <Button
      type="button"
      variant="quiet"
      size="icon"
      data-inbox-right-pin
      className="focus-inset"
      onClick={onClick}
      aria-label={label}
      aria-pressed={pinned}
      tabIndex={covered ? -1 : undefined}
      {...inboxTip(label, side)}
    >
      <PinIcon />
    </Button>
  );
});
