import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { MenuTick, menuRow } from "@/components/ui/menu-rows";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { CompareView } from "./contract";
import { format, instant } from "./format";
import { setFilters } from "./open";
import type { CompareFilters } from "./place";

type Choice = { key: string; label: string; count?: number };
type Chosen = "size" | "since" | "folder" | "check" | "model" | "skill";
/** A list longer than this is searched by its words. */
const SEARCHED = 12;

/** One condition held still: what it is set to, and on a press what it can be set to with the tasks each holds. */
export function FilterChip({ label, value, choices, none, onChange }: {
  label: string; value: string | undefined; choices: Choice[]; none?: string; onChange: (key: string | undefined) => void;
}) {
  const { t } = useTranslation("analysis");
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  const chosen = choices.find(choice => choice.key === value);
  const pick = (key: string | undefined) => { setOpen(false); if (key !== value) onChange(key); };
  const needle = words.trim().toLowerCase();
  const shown = needle ? choices.filter(choice => `${choice.key} ${choice.label}`.toLowerCase().includes(needle)) : choices;
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setWords(""); }}>
    <PopoverTrigger asChild>
      <Button type="button" variant="outline" className={cn("max-w-full min-w-0 justify-start gap-1.5", value && "border-ink/40 bg-tint")}>
        <span className="flex-none text-muted">{label}</span><b className="min-w-0 truncate font-semibold">{value ? chosen?.label ?? value : none}</b>
        <Icon name="down" className="size-3 flex-none" />
      </Button>
    </PopoverTrigger>
    <PopoverContent pad="menu" className="max-h-[min(24rem,var(--radix-popover-content-available-height))] w-[min(26rem,calc(100vw-16px))] overflow-y-auto">
      {choices.length > SEARCHED && <Input value={words} onChange={event => setWords(event.target.value)} placeholder={t("compare.search")} aria-label={t("compare.search")} className="mb-1" />}
      {none && !needle && <button type="button" className={menuRow(!value)} aria-pressed={!value} onClick={() => pick(undefined)}><MenuTick checked={!value} />{none}</button>}
      {shown.map(choice => <button key={choice.key} type="button" className={menuRow(choice.key === value)} aria-pressed={choice.key === value} onClick={() => pick(choice.key)}>
        <MenuTick checked={choice.key === value} /><span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{choice.label}</span>
        {choice.count !== undefined && <span className="text-xs font-normal text-soft tabular-nums">{format("tasks", choice.count)}</span>}
      </button>)}
      {!shown.length && <p className="px-2 py-2 text-sm text-muted">{t("compare.noChoice")}</p>}
    </PopoverContent>
  </Popover>;
}

/** The conditions one tab counts by, as the answer it now shows offers them. */
export function FilterBar({ names, filters, view, required, set = setFilters }: {
  names: readonly Chosen[]; filters: CompareFilters; view: CompareView | undefined;
  /** The one that always has a value. */
  required?: Chosen; set?: (change: CompareFilters) => void;
}) {
  const { t } = useTranslation("analysis");
  const choicesOf = (name: Chosen): Choice[] => {
    if (!view) return [];
    const { choices, ruleChanges, head } = view;
    switch (name) {
      case "size": return choices.sizes.map(choice => ({ ...choice, label: t(`compare.size.${choice.key}`) }));
      case "since": return ruleChanges.map(at => ({ key: at, label: t("compare.sinceRule", { at: instant(at, head.timeZone) }) }));
      case "folder": return choices.folders;
      case "check": return choices.checks.map(choice => ({ ...choice, label: `${choice.key} ${choice.label}` }));
      case "model": return choices.models;
      case "skill": return choices.skills;
    }
  };
  return <div role="group" aria-label={t("overview.filters")} className="mb-5 flex flex-wrap gap-2">
    {names.map(name => <FilterChip key={name} label={t(`compare.filter.${name}`)} choices={choicesOf(name)}
      value={filters[name]} none={name === required ? undefined : t("compare.any")} onChange={key => set({ [name]: key })} />)}
  </div>;
}
