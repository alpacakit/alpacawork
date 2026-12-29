import { useRef, useState, type ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Popover, PopoverAnchor } from "./popover";
import { TipBox, useTip } from "./tip";

/**
 * A Button that says why it does nothing. While `blocked` holds the reason it looks disabled, but a mouse resting on
 * it or a press opens the reason. With none, it is the plain Button. It stays the same button as the reason comes and
 * goes, so it keeps the focus, and the reason's box is made only once it is asked for: many can be blocked at once.
 */
export function BlockedButton({ blocked, className, disabled, onClick, ...props }: Omit<ComponentProps<typeof Button>, "ref"> & {
  blocked?: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [asked, setAsked] = useState(false);
  const { open, setOpen, box, resting } = useTip(next => { if (next) setAsked(true); });
  if (!blocked && open) setOpen(false);
  // A press takes the focus into the reason, so closing gives it back; resting a mouse here moves it neither way.
  const opened = useRef(open);
  if (open) opened.current = open;
  return <>
    <Button ref={button} {...props} {...(blocked ? {
      ...resting, "aria-disabled": true, "aria-description": blocked,
      className: cn("aria-disabled:cursor-default aria-disabled:opacity-38", className),
      onClick: () => { if (!open) setOpen(true); },
    } : { className, disabled, onClick })} />
    {blocked && asked && <Popover open={!!open} onOpenChange={next => setOpen(next)}>
      <PopoverAnchor virtualRef={button} />
      {/* A press on the button itself is not one outside: it leaves the reason open, as a Tip's does. */}
      <TipBox ref={box} scrim={open === "press"} align="end" side="bottom"
        onOpenAutoFocus={event => { if (open === "hover") event.preventDefault(); }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          const page = button.current?.ownerDocument;
          if (opened.current === "press" && page?.activeElement === page?.body) button.current?.focus({ preventScroll: true });
        }}
        onInteractOutside={event => { if (button.current?.contains(event.target as Node)) event.preventDefault(); }}>{blocked}</TipBox>
    </Popover>}
  </>;
}
