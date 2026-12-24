import type { ComponentProps, ReactNode } from "react";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { LightOver } from "@/components/ui/passing-light";
import { TextMark } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";

const HEAD_PRESS = "rounded-control hover:underline hover:underline-offset-3 active:text-muted";

/**
 * Heading label shared across section headers and list disclosures: optional square mark, name, tabular count,
 * and optional trailing disclosure chevron centred on the label's capitals.
 */
export function DisclosureLabel({
  name,
  count,
  open,
  mark,
  quiet = false,
  truncate = false,
}: {
  name: ReactNode;
  count?: number;
  open?: boolean;
  mark?: string;
  quiet?: boolean;
  truncate?: boolean;
}) {
  return (
    <span className={cn("flex max-w-full min-w-0 items-baseline", quiet ? "gap-1" : "gap-1.5")}>
      {/* The square hangs in the lead column in front of the name, which starts where the rows' words do. */}
      {mark && (
        <TextMark className="-me-1.5 w-0">
          <i className={cn("relative -left-4 size-2 flex-none -translate-x-1/2 rounded-mark", mark)} />
        </TextMark>
      )}
      <span data-disclosure-name className={truncate ? "truncate" : quiet ? "shrink-0 whitespace-nowrap" : undefined}>{name}</span>
      {count !== undefined && (
        <span data-disclosure-count className={cn("flex-none font-normal tabular-nums", !quiet && "text-muted")}>{count}</span>
      )}
      {open !== undefined && <TextMark><DisclosureChevron open={open} /></TextMark>}
    </span>
  );
}

/**
 * Collapsible heading trigger pairing `DisclosureLabel` with an accessible `aria-expanded` button.
 * Accepts trailing content (such as live running-agent summaries on the In progress bar) inside the same hit target.
 * `light`: the work light goes over the whole line while true; false keeps it ready, and left out there is none.
 */
export function DisclosureButton({
  name,
  count,
  open,
  onToggle,
  mark,
  quiet = false,
  truncate = false,
  light,
  className,
  children,
  ...button
}: {
  name: ReactNode;
  count?: number;
  open: boolean;
  onToggle: () => void;
  mark?: string;
  quiet?: boolean;
  truncate?: boolean;
  light?: boolean;
  children?: ReactNode;
} & Omit<ComponentProps<"button">, "type" | "onClick" | "aria-expanded" | "children">) {
  const line = <>
    <DisclosureLabel name={name} count={count} open={open} mark={mark} quiet={quiet} truncate={truncate} />
    {children}
  </>;
  return (
    <button
      type="button"
      data-disclosure-button
      aria-expanded={open}
      onClick={onToggle}
      {...button}
      className={cn("flex flex-none cursor-pointer items-center text-left", className)}
    >
      {line}
      {light !== undefined && <LightOver line on={light}>{line}</LightOver>}
    </button>
  );
}

/**
 * A group heading, with a disclosure when the group can be collapsed.
 * - `sticky` (default): sticky bar on the list's icon rail with a full-width bottom rule (Automations).
 * - `quiet`: non-sticky single-rail typographic heading for the inbox list, with an inset hairline shelf.
 */
export function SectionHead({
  id,
  first = false,
  variant = "sticky",
  name,
  count,
  mark,
  open,
  onToggle,
  children,
}: {
  id: string;
  first?: boolean;
  variant?: "sticky" | "quiet";
  name: string;
  count?: number;
  mark?: string;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}) {
  if (variant === "quiet") {
    return (
      <div data-section={id} data-motion-key={`section:${id}`} data-section-variant="quiet" className="flex flex-col">
        <div data-section-bar className="flex min-w-0 items-center">
          <h2 className="m-0 flex min-w-0 flex-1 items-center">
            {onToggle ? (
              // A finger reaches a section's name from the gap above it, so the name can stay on its rule.
              <DisclosureButton name={name} count={count} open={Boolean(open)} onToggle={onToggle} quiet
                className="touch-target-y [--touch-room-y:--spacing(3)] pointer-coarse:[--touch-shift:--spacing(-1.75)]" />
            ) : (
              <DisclosureLabel name={name} count={count} quiet />
            )}
            {children}
          </h2>
        </div>
        <div data-section-rule aria-hidden="true" />
      </div>
    );
  }

  return (
    <div data-section={id} data-motion-key={`section:${id}`} className="flex border-b border-line">
      <div className={cn(
        "sticky left-0 flex min-w-0 bg-surface ps-6 text-base font-semibold text-ink",
        "h-8 items-baseline-last pb-1.5 narrow:h-11 narrow:items-center narrow:pb-0",
        !first && "h-12 pt-4 narrow:h-13 narrow:pt-2",
      )}>
        <h2 className={cn(
          "m-0 flex min-w-0 flex-1 items-baseline pr-2 text-base font-semibold",
          !onToggle && "gap-x-3 narrow:flex-col narrow:items-start",
        )}>
          {onToggle ? (
            <DisclosureButton
              name={name}
              count={count}
              open={Boolean(open)}
              onToggle={onToggle}
              mark={mark}
              className={cn("gap-1.5 narrow:min-h-11 narrow:pt-3 narrow:pb-0.5", HEAD_PRESS)}
            />
          ) : (
            <DisclosureLabel name={name} count={count} mark={mark} />
          )}
          {children}
        </h2>
      </div>
    </div>
  );
}
