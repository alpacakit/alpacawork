import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { FilterButton } from "@/components/ui/filter-button";
import { Input } from "@/components/ui/input";
import { MenuTick, menuRow } from "@/components/ui/menu-rows";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CheckFolderTag } from "@/features/reader/turns/Checklist";
import { useDeviceValue } from "@/lib/device-storage";
import { cn } from "@/lib/utils";
import { analysisPeriodDays } from "@alpacawork/contract/analysis-place";
import type { CompareChoices } from "./contract";
import { useCompareChoices } from "./data";
import { daysBetween, format, instant } from "./format";
import { SEARCHED } from "./kept";
import { setFilters, showFace } from "./open";
import { SectionSkeleton } from "./OverviewParts";
import { ReadPart, useReadSet } from "./parts";
import { PERIODS, type CompareFilters, type Span } from "./place";
import { seenChecks } from "./seen-checks";

type Choice = { key: string; label: string; count?: number; folder?: string | null };
type Chosen = "size" | "since" | "folder" | "check" | "model" | "skill";
/** One order on every tab, so that a condition kept from tab to tab is found where it was. */
const ORDER: readonly Chosen[] = ["skill", "size", "folder", "model", "check", "since"];

const checkChoice = (choice: CompareChoices["checks"][number]): Choice => ({ ...choice, label: `${choice.key} ${choice.label}` });

/** One condition held still: what it is set to, and on a press what it can be set to with the tasks each holds. */
export function FilterChip({ label, value, choices, recent = [], none, reading, more, words: said, steady, onOpen, onChange }: {
  label: string; value: string | undefined; none?: string; onChange: (key: string | undefined) => void;
  onOpen?: () => void;
  /** Undefined until they are read; `reading` stands in the list until then. */
  choices: Choice[] | undefined; reading?: ReactNode;
  /** Those of the choices that stand before the rest while nothing is searched, by their keys. */
  recent?: readonly string[];
  /** After the choices: what reads more of them. */
  more?: ReactNode;
  /** What is chosen in words, where the choices do not tell it. */
  words?: string;
  /** Its name comes with the choices: the chip keeps one width, so that their coming moves nothing. */
  steady?: boolean;
}) {
  const { t } = useTranslation("analysis");
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  const chosen = choices?.find(choice => choice.key === value);
  const pick = (key: string | undefined) => { setOpen(false); if (key !== value) onChange(key); };
  const needle = words.trim().toLowerCase();
  const first = needle ? [] : recent.flatMap(key => choices?.find(choice => choice.key === key) ?? []);
  const shown = needle ? choices?.filter(choice => `${choice.key} ${choice.label}`.toLowerCase().includes(needle))
    : choices && [...first, ...choices.filter(choice => !first.includes(choice))];
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (next) onOpen?.(); else setWords(""); }}>
    <PopoverTrigger asChild>
      <FilterButton label={label} value={chosen?.label ?? said ?? value} active={!!value}
        className={cn("justify-start", steady && "w-64")} valueClassName={cn(steady && "flex-1")} />
    </PopoverTrigger>
    <PopoverContent pad="menu" className="max-h-[min(24rem,var(--radix-popover-content-available-height))] w-[min(26rem,calc(100vw-16px))] overflow-y-auto">
      {choices && choices.length > SEARCHED && <Input value={words} onChange={event => setWords(event.target.value)} placeholder={t("compare.search")} aria-label={t("compare.search")} className="mb-1" />}
      {none && !needle && <button type="button" className={menuRow(!value)} aria-pressed={!value} onClick={() => pick(undefined)}><MenuTick checked={!value} />{none}</button>}
      {shown?.map((choice, at) => <button key={choice.key} type="button" className={cn(menuRow(choice.key === value), at > 0 && at === first.length && "mt-1 border-t border-line")} aria-pressed={choice.key === value} onClick={() => pick(choice.key)}>
        <MenuTick checked={choice.key === value} /><span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{choice.label}</span>
        <CheckFolderTag path={choice.folder} />
        {choice.count !== undefined && <span className="text-xs font-normal text-soft tabular-nums">{format("tasks", choice.count)}</span>}
      </button>)}
      {!choices ? reading : !shown?.length && <p className="px-2 py-2 text-sm text-muted">{t("compare.noChoice")}</p>}
      {!needle && more}
    </PopoverContent>
  </Popover>;
}

/** The conditions one tab counts by, each with what it can be set to in these days. */
export function FilterBar({ names, project, span, filters, required, set = setFilters }: {
  names: readonly Chosen[]; project: string | null; span: Span; filters: CompareFilters;
  /** The one that always has a value. */
  required?: Chosen; set?: (change: CompareFilters) => void;
}) {
  const { t } = useTranslation("analysis");
  // They are read when a list is first opened, or at once where what is chosen is named by them alone.
  const [asked, setAsked] = useState(false);
  const read = useCompareChoices(project, span, asked || !!filters.check || !!filters.since), choices = read.data;
  const reading = useReadSet("choices", [read]);
  const size = (key: string) => t(`compare.size.${key}`);
  const since = (at: string, zone: string) => t("compare.sinceRule", { at: instant(at, zone) });
  const choicesOf = (name: Chosen, of: CompareChoices): Choice[] => {
    switch (name) {
      case "size": return of.sizes.map(choice => ({ ...choice, label: size(choice.key) }));
      case "since": return of.ruleChanges.map(at => ({ key: at, label: since(at, of.head.timeZone) }));
      case "folder": return of.folders;
      case "check": return of.checks.map(checkChoice);
      case "model": return of.models;
      case "skill": return of.skills;
    }
  };
  /** Said without the choices, and for one of other days that these do not offer; a model, a skill and a folder go by their key. */
  const wordsOf = (name: Chosen, key: string | undefined) => {
    if (!key) return name === required ? "…" : undefined;
    if (name === "size") return size(key);
    if (name === "since" && choices) return since(key, choices.head.timeZone);
    return !choices && (name === "check" || name === "since") ? "…" : undefined;
  };
  const held = names.filter(name => name !== required), seen = useDeviceValue(seenChecks);
  return <div role="group" aria-label={t("overview.filters")} className="mb-5 flex flex-wrap gap-2">
    {ORDER.filter(name => names.includes(name)).map(name => <FilterChip key={name} label={t(`compare.filter.${name}`)} choices={choices && choicesOf(name, choices)} recent={name === "check" ? seen : undefined} words={wordsOf(name, filters[name])} steady={name === required || !!filters[name] && (name === "check" || name === "since")}
      onOpen={() => setAsked(true)} reading={<ReadPart set={reading} skeleton={<SectionSkeleton shape="analysisRows" />}>{() => null}</ReadPart>}
      value={filters[name]} none={name === required ? undefined : t("compare.any")} onChange={key => set({ [name]: key })} />)}
    {isNarrowed(held, filters) && <Button type="button" variant="quiet" onClick={() => set(Object.fromEntries(held.map(name => [name, undefined])))}>{t("overview.clearDimension")}</Button>}
  </div>;
}

/** The way to any check's detail by its words, those opened last first: not a condition, so it says what it does rather than what it is set to. */
export function CheckFinder({ project, span, openCheck }: { project: string | null; span: Span; openCheck: (check: string) => void }) {
  const { t } = useTranslation("analysis");
  const [asked, setAsked] = useState(false);
  const read = useCompareChoices(project, span, asked), reading = useReadSet("choices", [read]);
  return <FilterChip label={t("issues.findCheck")} value={undefined} recent={useDeviceValue(seenChecks)} onOpen={() => setAsked(true)}
    choices={read.data?.checks.map(checkChoice)} reading={<ReadPart set={reading} skeleton={<SectionSkeleton shape="analysisRows" />}>{() => null}</ReadPart>}
    onChange={key => { if (key) openCheck(key); }} />;
}

/** Whether any of these conditions is set. */
export const isNarrowed = (names: readonly Chosen[], filters: CompareFilters) => names.some(name => filters[name]);

/** Where a tab has nothing to show: why, and longer days to press. Under conditions (`filtered`) it is those that leave nothing, and what clears them stands beside them. */
export function NoRecord({ filtered, span, children }: { filtered?: boolean; span: Span;
  /** What there is none of, where it is not every record. */
  children?: ReactNode;
}) {
  const { t } = useTranslation("analysis");
  const days = "period" in span ? analysisPeriodDays[span.period] : daysBetween(span.from, span.to);
  const longer = filtered || days === null ? [] : PERIODS.filter(period => (analysisPeriodDays[period] ?? Infinity) > days);
  return <div className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-1">
    <p className="me-1 text-sm text-muted">{filtered ? t("empty.filtered") : children ?? t("empty.period")}</p>
    {longer.map(period => <Button key={period} type="button" variant="outline" size="small" onClick={() => showFace({ span: { period } })}>{t("empty.see", { period: t(`period.${period}`) })}</Button>)}
  </div>;
}
