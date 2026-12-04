import type { ComponentProps } from "react";
import { Icon } from "@/components/ui/icon";

/** A choice of what is listed: its words and ⌄ alone, as wide as what is chosen, with the way back beside it. */
export function Narrowing({ value, clear, clearLabel, className = "", children, ...props }: ComponentProps<"select"> & { value: string; clear: () => void; clearLabel: string }) {
  return <span className={`inline-flex min-w-0 items-center ${className}`}>
    <span className={`relative inline-flex min-w-0 items-center rounded-md hover:bg-(--card-hover) hover:text-ink ${value ? "font-semibold text-ink" : "text-soft"}`}>
      <select {...props} value={value} className="h-8 min-w-0 max-w-full cursor-pointer appearance-none truncate rounded-md bg-transparent py-0 pr-6 pl-2 [field-sizing:content] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:h-11 [&>optgroup]:bg-lit [&>option]:bg-lit [&>option]:font-normal [&>option]:text-ink">{children}</select>
      <Icon name="down" className="pointer-events-none absolute right-[5px] size-3.5 text-muted" /></span>
    {value && <button type="button" aria-label={clearLabel} onClick={clear} className="inline-flex size-8 flex-none items-center justify-center rounded-md text-soft hover:bg-(--card-hover) hover:text-ink narrow:size-11"><Icon name="close" className="size-4" /></button>}</span>;
}
