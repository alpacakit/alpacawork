import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Icon } from "./icon";

/**
 * The button that opens what a list can be narrowed by. Left open it is quiet and says only what it narrows by
 * (`label`); narrowing, it stands on the tint, as whatever is chosen does, and says what it is set to (`value`).
 */
export function FilterButton({ label, value, active, className, valueClassName, ...props }: Omit<ComponentProps<typeof Button>, "value" | "children"> & {
  label?: string; value?: string; active: boolean; valueClassName?: string;
}) {
  return <Button type="button" variant="outline" {...props}
    className={cn("max-w-full", active ? "bg-tint font-medium hover:bg-tint active:bg-tint-strong active:bg-none" : "text-muted hover:text-ink", className)}>
    {label && <span className={cn("han-room", value ? "flex-none cap-box" : "min-w-0 cap-truncate", active && "font-normal text-muted")}>{label}</span>}
    {value && <span className={cn("min-w-0 cap-truncate han-room text-start text-ink", active ? "font-semibold" : "font-medium", valueClassName)}>{value}</span>}
    <Icon name="down" aria-hidden className="size-3 flex-none opacity-70" />
  </Button>;
}
