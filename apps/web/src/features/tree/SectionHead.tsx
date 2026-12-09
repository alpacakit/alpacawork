import type { CSSProperties, ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { TextMark } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";

/**
 * A heading's line: its square, name, count and way in on one baseline, the marks centred on the words' capitals. On a phone it is a finger's 44px, and its words sit
 * low in it, 6px over the rule as on a computer (h-8 pb-1.5), so a heading stands with the rows under it, not halfway
 * between the groups. The 44px and the rule are the heading's height either way.
 */
const HEAD_LINE = "flex items-center gap-1.5 narrow:min-h-11 narrow:pt-3 narrow:pb-0.5";
export const HEAD_PRESS = "rounded-sm hover:underline hover:underline-offset-3 active:text-muted";
export const SECTION_MARK = { error: "bg-error", review: "bg-turn", muted: "bg-muted", working: "bg-working", todo: "bg-todo", done: "bg-done" } as const;
/** A collapsible group heading. Its caller supplies the words, colour, and any measurements alongside them. */
export function SectionHead({ id, first, name, count, mark, open, onToggle, style, className, aside, children }: {
  id: string; first: boolean; name: string; count: number; mark: string; open: boolean; onToggle: () => void;
  style?: CSSProperties; className?: string | false; aside?: ReactNode; children?: ReactNode;
}) {
  return <div data-section={id} data-motion-key={`section:${id}`} className="flex border-b border-rule">
    <div style={style} className={cn("sticky left-0 flex h-8 bg-bg pl-list-text items-baseline-last pb-1.5 text-base font-semibold text-ink narrow:h-11 narrow:items-center narrow:pb-0",
      !first && "h-12 pt-4 narrow:h-13 narrow:pt-2", className)}>
      {/* Its words, the name's and the agents' and speed's after it, stand on one baseline (the line's last, so the
          heading still ends 6px over the rule); its marks centre on the capitals of the words beside them (CapCentred). */}
      <h2 className="m-0 flex min-w-0 flex-1 items-baseline pr-2 text-base font-semibold">
        <button type="button" aria-expanded={open} onClick={onToggle} className={cn(HEAD_LINE, HEAD_PRESS, "flex-none")}>
          <span className="flex items-baseline gap-1.5">
            {/* The square stands on the list's mark line, where a row's unread dot does; the name starts on the rows' icons. */}
            <TextMark className="-mr-1.5 w-0">
              <i className={cn("relative left-[calc(var(--spacing-list-mark)-var(--spacing-list-text))] size-2 flex-none -translate-x-1/2 rounded-xs", mark)} />
            </TextMark>
            <span>{name}</span>
            <span className="font-normal tabular-nums text-muted">{count}</span>
            <TextMark><span className={cn("block size-3 text-muted transition-transform motion-reduce:transition-none", open && "rotate-90")}><Icon name="right" className="block size-full" /></span></TextMark>
          </span>
        </button>
        {children}
      </h2>
      {aside}
    </div>
  </div>;
}
