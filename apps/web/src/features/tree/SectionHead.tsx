import type { CSSProperties, ReactNode, Ref } from "react";
import { Icon } from "@/components/ui/icon";
import { TextMark } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";

/**
 * A heading's line: its square, name, count and way in on one baseline, the marks centred on the words' capitals.
 */
export const HEAD_PRESS = "rounded-sm hover:underline hover:underline-offset-3 active:text-muted";
export const SECTION_MARK = { error: "bg-error", review: "bg-turn", muted: "bg-muted", working: "bg-working", todo: "bg-todo", done: "bg-done" } as const;
/** A group heading, with a disclosure when the group can be collapsed. Its caller supplies the words, colour, and any measurements alongside them. */
export function SectionHead({ ref, id, first, compact = false, name, count, mark, open, onToggle, style, className, aside, children }: {
  ref?: Ref<HTMLDivElement>; id: string; first: boolean; compact?: boolean; name: string; count?: number; mark?: string; open?: boolean; onToggle?: () => void;
  style?: CSSProperties; className?: string | false; aside?: ReactNode; children?: ReactNode;
}) {
  const words = <span className="flex items-baseline gap-1.5">
    {/* The square stands on the list's mark line; the name starts on the rows' icons. */}
    {mark && <TextMark className="-mr-1.5 w-0">
      <i className={cn("relative left-[calc(var(--spacing-list-mark)-var(--spacing-list-text))] size-2 flex-none -translate-x-1/2 rounded-xs", mark)} />
    </TextMark>}
    <span>{name}</span>
    {count !== undefined && <span className="font-normal tabular-nums text-muted">{count}</span>}
    {onToggle && <TextMark><span className={cn("block size-3 text-muted transition-transform motion-reduce:transition-none", open && "rotate-90")}><Icon name="right" className="block size-full" /></span></TextMark>}
  </span>;
  return <div ref={ref} data-section={id} data-motion-key={`section:${id}`} className="flex border-b border-rule">
    <div style={style} className={cn(
      "sticky left-0 flex min-w-0 bg-bg pl-list-text text-base font-semibold text-ink",
      compact ? "h-auto items-center py-0" : "h-8 items-baseline-last pb-1.5 narrow:h-11 narrow:items-center narrow:pb-0",
      !compact && !first && "h-12 pt-4 narrow:h-13 narrow:pt-2",
      className,
    )}>
      <h2 className={cn("m-0 flex min-w-0 flex-1 items-baseline pr-2 text-base font-semibold",
        !onToggle && cn("gap-x-3", !compact && "narrow:flex-col narrow:items-start"))}>
        {onToggle ? <button type="button" aria-expanded={open} onClick={onToggle} className={cn("flex flex-none items-center gap-1.5", HEAD_PRESS, !compact && "narrow:min-h-11 narrow:pt-3 narrow:pb-0.5")}>
          {words}
        </button> : words}
        {children}
      </h2>
      {aside}
    </div>
  </div>;
}
