import { cn } from "@/lib/utils";
import { Icon } from "./icon";

/**
 * The rows a floating card picks from (the state card): a quiet bold name over a group, and rows whose picked one is
 * filled, bold and ticked at its start.
 */
export const MENU_GROUP = "menu-hang px-2 pt-2 pb-0.5 text-xs font-semibold text-muted";

/**
 * A menu row's face: one line is as tall as a control (a finger's 44px on a phone), two lines take their own height;
 * the current choice carries the tint. A row that is a hidden radio's label shows that radio's focus, a row that is a
 * button its own.
 */
export const menuRow = (checked: boolean) => cn(
  "menu-hang relative flex min-h-(--control) cursor-pointer items-center gap-2 rounded-inner px-2 py-1 text-left text-base hover:bg-hover",
  // A row that holds its control (a label round a radio) takes the ring for it.
  "focus-inset has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:[outline-offset:var(--focus-offset)]",
  "disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent narrow:min-h-11 pointer-coarse:min-h-11",
  checked && "bg-tint font-semibold hover:bg-tint");

/** The tick before a row: drawn on the picked row, kept as room on the others so their words line up. */
export function MenuTick({ checked, className }: { checked: boolean; className?: string }) {
  return <span className={cn("size-3.5 flex-none", checked ? "text-ink" : "text-transparent", className)}><Icon name="check" className="size-3.5" /></span>;
}
