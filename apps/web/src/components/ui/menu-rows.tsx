import { cn } from "@/lib/utils";
import { Icon } from "./icon";

/**
 * The rows a floating card picks from (the state card): a quiet bold name over a group, and rows whose picked one is
 * filled, bold and ticked at its start.
 */
export const MENU_GROUP = "px-2 pt-2 pb-0.5 text-xs font-semibold text-muted";

/** A row's face; a row that is a hidden radio's label shows that radio's focus, a row that is a button its own. */
export const menuRow = (checked: boolean) => cn(
  "relative flex w-full min-h-control-sm cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-base hover:bg-hover",
  "focus-visible:outline-2 focus-visible:outline-muted has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-muted",
  "disabled:cursor-default disabled:text-muted disabled:hover:bg-transparent narrow:min-h-control-lg pointer-coarse:min-h-control-lg",
  checked && "bg-hover font-semibold");

/** The tick before a row: drawn on the picked row, kept as room on the others so their words line up. */
export function MenuTick({ checked, className }: { checked: boolean; className?: string }) {
  return <span className={cn("size-3.5 flex-none", checked ? "text-ink" : "text-transparent", className)}><Icon name="check" className="size-3.5" /></span>;
}
