import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Tip } from "./tip";

/**
 * A Button that says why it does nothing. While `blocked` holds the reason it looks disabled, but a mouse resting on
 * it, a press or the keyboard opens the reason. With none, it is the plain Button.
 */
export function BlockedButton({ blocked, className, disabled, onClick, align, ...props }: ComponentProps<typeof Button> & {
  blocked?: string;
  /** The side of the button the reason lines up with. */
  align?: ComponentProps<typeof Tip>["align"];
}) {
  if (!blocked) return <Button className={className} disabled={disabled} onClick={onClick} {...props} />;
  return <Tip hover align={align} body={blocked}>
    <Button aria-disabled aria-description={blocked} className={cn("aria-disabled:cursor-default aria-disabled:opacity-38", className)} {...props} />
  </Tip>;
}
