import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { Button, PRESSED_OUTLINE } from "./button";
import { Words } from "./words";
import { Icon } from "./icon";

/**
 * The button that opens what a list can be narrowed by. Left open it is quiet and says only what it narrows by
 * (`label`); narrowing, it stands on the tint, as whatever is chosen does, and says what it is set to (`value`).
 */
export function FilterButton({ label, value, active, className, valueClassName, ...props }: Omit<ComponentProps<typeof Button>, "value" | "children"> & {
  label?: string; value?: string; active: boolean; valueClassName?: string;
}) {
  return <Button type="button" variant="outline" {...props}
    className={cn("max-w-full", active ? cn(PRESSED_OUTLINE, "font-medium active:bg-tint-strong active:bg-none") : "text-muted hover:text-ink", className)}>
    {label && <Words cut={!value} className={cn(value && "flex-none", active && "font-normal text-muted")}>{label}</Words>}
    {value && <Words cut className={cn("text-start text-ink", active ? "font-semibold" : "font-medium", valueClassName)}>{value}</Words>}
    <Icon name="down" aria-hidden className="size-3 flex-none opacity-70" />
  </Button>;
}
