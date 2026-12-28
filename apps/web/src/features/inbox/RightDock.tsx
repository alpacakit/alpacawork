import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ColumnSlot } from "./column";
import type { OverviewPlacement } from "./column-fit";
import { ColumnEdge } from "./column-width";
import type { useRightPeek } from "./right-peek";
import { PinIcon } from "./ui/pin-icon";
import { inboxTip } from "./ui/tooltip";
import { Button } from "@/components/ui/button";

/**
 * The Overview at the screen's end: pinned open as a column, or a strip whose panel slides out over the desk
 * (`interaction`, useRightPeek). Either way the panel carries its own border handle, which its surface would clip.
 */
export function RightDock({ placement, interaction, strip, of, children }: {
  placement: OverviewPlacement;
  interaction: ReturnType<typeof useRightPeek>;
  strip?: ReactNode;
  /** Whose it is, where that is not the task. */
  of?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation("ui");
  const { mode, pinned, instant, exit } = interaction;
  const label = t("inbox.side");
  return <ColumnSlot data-inbox-side={pinned ? "pinned" : "strip"}>
    <div data-inbox-right={mode} ref={interaction.rootRef}>
      {!pinned && (
        <section data-inbox-right-strip aria-label={label}>
          {placement !== "compact" && <PinButton pinned={false} side="left" onClick={interaction.togglePin} />}
          {strip}
        </section>
      )}
      <aside id="inbox-right-panel" data-inbox-right-panel data-state={mode}
        data-exiting={exit} data-instant={instant || undefined}
        aria-label={label} aria-hidden={exit ? true : undefined} inert={mode === "closed" && exit !== "pointer-leave"}>
        <ColumnEdge column="overview" />
        <div data-inbox-right-surface inert={exit === "pointer-leave"}>
          <header data-inbox-right-head className="pane-side">
            <h2 className="min-w-0 truncate text-sm font-medium text-muted">{label}{of && <span className="ms-2 font-normal text-ink">{of}</span>}</h2>
            {pinned && <PinButton pinned onClick={interaction.togglePin} />}
          </header>
          {children}
        </div>
      </aside>
    </div>
  </ColumnSlot>;
}

const PinButton = memo(function PinButton({
  pinned,
  side,
  onClick,
}: {
  pinned: boolean;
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
      {...inboxTip(label, side)}
    >
      <PinIcon />
    </Button>
  );
});
