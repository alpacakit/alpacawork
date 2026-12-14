import type { CSSProperties, ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { TextMark } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";

/**
 * A heading's line: its square, name, count and way in on one baseline, the marks centred on the words' capitals.
 */
export const HEAD_PRESS = "rounded-sm hover:underline hover:underline-offset-3 active:text-muted";
export const SECTION_MARK = { error: "bg-error", review: "bg-turn", muted: "bg-muted", working: "bg-working", todo: "bg-todo", done: "bg-done" } as const;

const MARK_BASE = "relative left-[calc(var(--spacing-list-mark)-var(--spacing-list-text))] size-2 flex-none -translate-x-1/2 rounded-xs";
const TOGGLE_ICON_CLOSED = "block size-3 text-muted transition-transform motion-reduce:transition-none";
const TOGGLE_ICON_OPEN = `${TOGGLE_ICON_CLOSED} rotate-90`;
const HEAD_BASE = "sticky left-0 flex min-w-0 bg-bg pl-list-text text-base font-semibold text-ink";
const HEAD_COMPACT = `${HEAD_BASE} h-auto items-center py-0`;
const HEAD_FIRST = `${HEAD_BASE} h-8 items-baseline-last pb-1.5 narrow:h-11 narrow:items-center narrow:pb-0`;
const HEAD_FOLLOWING = `${HEAD_BASE} items-baseline-last pb-1.5 narrow:items-center narrow:pb-0 h-12 pt-4 narrow:h-13 narrow:pt-2`;
const H2_BASE = "m-0 flex min-w-0 flex-1 items-baseline pr-2 text-base font-semibold";
const H2_STATIC_COMPACT = `${H2_BASE} gap-x-3`;
const H2_STATIC = `${H2_BASE} gap-x-3 narrow:flex-col narrow:items-start`;
const TOGGLE_BUTTON_COMPACT = `flex flex-none items-center gap-1.5 ${HEAD_PRESS}`;
const TOGGLE_BUTTON = `${TOGGLE_BUTTON_COMPACT} narrow:min-h-11 narrow:pt-3 narrow:pb-0.5`;

/** A group heading, with a disclosure when the group can be collapsed. Its caller supplies the words, colour, and any measurements alongside them. */
export function SectionHead({ id, first, compact = false, name, count, mark, open, onToggle, style, className, aside, children }: {
  id: string; first: boolean; compact?: boolean; name: string; count?: number; mark?: string; open?: boolean; onToggle?: () => void;
  style?: CSSProperties; className?: string | false; aside?: ReactNode; children?: ReactNode;
}) {
  const words = <span className="flex items-baseline gap-1.5">
    {/* The square stands on the list's mark line; the name starts on the rows' icons. */}
    {mark && <TextMark className="-mr-1.5 w-0">
      <i className={`${MARK_BASE} ${mark}`} />
    </TextMark>}
    <span>{name}</span>
    {count !== undefined && <span className="font-normal tabular-nums text-muted">{count}</span>}
    {onToggle && <TextMark><span className={open ? TOGGLE_ICON_OPEN : TOGGLE_ICON_CLOSED}><Icon name="right" className="block size-full" /></span></TextMark>}
  </span>;
  const headBase = compact ? HEAD_COMPACT : first ? HEAD_FIRST : HEAD_FOLLOWING;
  const h2Class = onToggle ? H2_BASE : compact ? H2_STATIC_COMPACT : H2_STATIC;
  return <div data-section={id} data-motion-key={`section:${id}`} className="flex border-b border-rule">
    <div style={style} className={className ? cn(headBase, className) : headBase}>
      <h2 className={h2Class}>
        {onToggle ? <button type="button" aria-expanded={open} onClick={onToggle} className={compact ? TOGGLE_BUTTON_COMPACT : TOGGLE_BUTTON}>
          {words}
        </button> : words}
        {children}
      </h2>
      {aside}
    </div>
  </div>;
}
