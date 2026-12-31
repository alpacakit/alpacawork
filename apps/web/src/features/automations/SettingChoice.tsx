import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Words } from "@/components/ui/words";
import { Icon } from "@/components/ui/icon";
import { MenuTick, menuRow } from "@/components/ui/menu-rows";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { moveMenuFocus } from "@/components/ui/menu-move";
import { cn } from "@/lib/utils";

/** The rows of settings a person changes in place: names at the start, controls at the end. */
export function SettingLines({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("flex flex-col gap-2 text-sm [word-break:auto-phrase]", className)}>{children}</div>;
}
/** One of them. */
export function SettingLine({ name, children, ...data }: { name: ReactNode; children: ReactNode } & Record<`data-${string}`, unknown>) {
  return <div className="flex items-center justify-between gap-3" {...data}><div className="min-w-0 flex-1 text-balance">{name}</div>{children}</div>;
}

export type Choice<K extends string> = { value: K; name: string; hint: string };

/**
 * One setting of an automation: the choice in effect, and in its menu what each choice does. The box is as wide whatever
 * is chosen, so a choice moves neither it nor the one above.
 */
export function SettingChoice<K extends string>({ name, note, choices, value, disabled, onChoose, ...data }: {
  name: string; /** What holds whichever is chosen. */ note: string; choices: readonly Choice<K>[]; value: K; disabled?: boolean;
  onChoose: (next: K) => void;
} & Record<`data-${string}`, unknown>) {
  const [open, setOpen] = useState(false), id = useId();
  const chosen = choices.find(each => each.value === value)?.name ?? value;
  return <SettingLine name={<span id={id}>{name}</span>} {...data}>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" aria-haspopup="menu" data-setting-choice={value} disabled={disabled}
          aria-label={`${name}: ${chosen}`} className="w-52 flex-none justify-between">
          <Words cut>{chosen}</Words>
          <Icon name="down" aria-hidden className="size-3 flex-none text-muted" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} role="menu" aria-labelledby={id} onKeyDown={moveMenuFocus}
        pad="menu" className="w-80 max-w-[calc(100vw-16px)]">
        {choices.map(each => <button key={each.value} type="button" role="menuitemradio" aria-checked={each.value === value}
          data-setting-pick={each.value} className={cn(menuRow(each.value === value), "items-start text-sm narrow:py-2")}
          onClick={() => { setOpen(false); if (each.value !== value) onChoose(each.value); }}>
          <MenuTick checked={each.value === value} className="mt-0.5" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span>{each.name}</span>
            <span className="text-xs font-normal text-muted">{each.hint}</span>
          </span>
        </button>)}
        <p className="m-0 border-t border-line px-2 pt-2 pb-1 text-xs text-muted">{note}</p>
      </PopoverContent>
    </Popover>
  </SettingLine>;
}
