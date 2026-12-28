import { Fragment, useState } from "react";
import { cn } from "@/lib/utils";
import { FilterButton } from "./filter-button";
import { moveMenuFocus } from "./menu-move";
import { MENU_GROUP, MenuTick, menuRow } from "./menu-rows";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

export type FilterChoice<K extends string> = {
  value: K;
  name: string;
  count?: number;
  hint?: string;
  /** Leaves everything, or what the list shows by itself: it can be chosen with nothing to show. "" always does. */
  whole?: boolean;
  /** Starts a part of the menu, under its name or, unnamed, under a line. */
  part?: string | boolean;
};

/**
 * One filter of a list: a button that says what is chosen, as wide as its words, and the choices it opens. `label` stands
 * on the button while nothing is chosen, `title` names the filter over its choices.
 */
export function FilterMenu<K extends string>({ name: filter, label, title = label, current, choices, active, short: noLabel, className, onChange }: {
  name: string; label: string; title?: string; current: K; choices: readonly FilterChoice<K>[]; active: boolean; onChange: (value: K) => void;
  /** Says only what is chosen, where the row has no room for the label too. */
  short?: boolean;
  /** Where the button stands: `flex-initial` lets it give way, its words cut short, in a row that has no more room. */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = choices.find(choice => choice.value === current);
  const short = choices.every(choice => !choice.hint);
  const hasValue = !!selected && selected.value !== "";
  // Keep the label when unselected, when a non-empty default narrows the list (e.g. Result: Ran), or when "All" alone would be ambiguous.
  const showLabel = !noLabel && (!active || !!selected?.whole);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <FilterButton aria-label={selected ? `${title}: ${selected.name}` : title} aria-haspopup="menu" data-filter={filter} className={cn("min-w-0 flex-none", className)}
        label={showLabel ? label : undefined} value={hasValue ? selected.name : undefined} active={active} />
    </PopoverTrigger>
    <PopoverContent align="start" collisionPadding={8} role="menu" aria-label={title} onKeyDown={moveMenuFocus} data-filter-menu={filter}
      pad="menu" className={cn("max-w-[calc(100vw-16px)]", short ? "w-max min-w-60" : "w-80")}>
      <div aria-hidden className={MENU_GROUP}>{title}</div>
      {choices.map(({ value, name, count, hint, whole, part }) => <Fragment key={value}>
        {part === true ? <div aria-hidden className="mx-2 my-1 border-t border-line" /> : part && <div aria-hidden className={MENU_GROUP}>{part}</div>}
        <button type="button" role="menuitemradio" aria-checked={current === value} data-filter-choice={value}
          disabled={count === 0 && current !== value && value !== "" && !whole}
          className={cn(menuRow(current === value), "text-sm", !short && "items-start narrow:py-2")}
          onClick={() => { onChange(value); setOpen(false); }}>
          <MenuTick checked={current === value} className={!short ? "mt-0.5" : undefined} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 truncate">{name}</span>
              {count !== undefined && <span className="ms-auto flex-none text-xs font-normal tabular-nums text-muted in-disabled:text-inherit">{count}</span>}
            </span>
            {hint && <span className="text-xs font-normal text-muted in-disabled:text-inherit">{hint}</span>}
          </span>
        </button>
      </Fragment>)}
    </PopoverContent>
  </Popover>;
}
