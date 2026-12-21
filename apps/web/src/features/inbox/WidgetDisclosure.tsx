import { useState, type MouseEventHandler, type ReactNode } from "react";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";

type DataAttributes = { [name: `data-${string}`]: string | number | boolean | undefined };

/** A control for showing more of a widget, above or below the rows it reveals. */
export function MoreLine({ label, open, fresh, onClick, ...attributes }: {
  label: string;
  open: boolean;
  fresh?: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
} & DataAttributes) {
  return (
    <button
      {...attributes}
      type="button"
      data-widget-more
      aria-expanded={open}
      onClick={onClick}
      className="flex flex-none cursor-pointer items-center gap-(--inbox-sp-1) text-left"
    >
      {fresh && <span data-inbox-new-dot aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate tabular-nums">{label}</span>
      <DisclosureChevron open={open} />
    </button>
  );
}

/** A widget subsection with a fixed heading and a body that unfolds below it. */
export function WidgetDisclosure({ label, children, ...heading }: { label: string; children: ReactNode } & DataAttributes) {
  const [open, setOpen] = useState(false);
  return (
    <div data-widget-disclosure className="mt-(--inbox-sp-2) flex flex-col">
      <MoreLine {...heading} label={label} open={open} onClick={() => setOpen(value => !value)} />
      <DisclosureBody open={open} release>
        <div className="pt-(--inbox-sp-1)">{children}</div>
      </DisclosureBody>
    </div>
  );
}
