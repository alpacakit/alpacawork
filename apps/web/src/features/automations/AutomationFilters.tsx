import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { MENU_GROUP, MenuTick, menuRow } from "@/components/ui/menu-rows";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Seg } from "@/components/ui/tabs";
import { moveMenuFocus } from "@/features/chrome/menu-move";
import { SearchField } from "@/features/chrome/SearchField";
import { cn } from "@/lib/utils";
import { useNarrow, useViewStore } from "@/state/view-store";
import { AUTOMATION_DOCS_ENTRY, AUTOMATION_DOCS_TUTORIAL, automationDocUrl, isJapaneseLocale } from "./docs";
import { filterChoice, matchesAutomation, matchesResult, type AutomationFacts } from "./filters";
import { clearAutomationFilters, showAutomationsTab } from "./open";
import { actions, conditions, hooks, results, states, triggers, type AutomationsPlace } from "./place";
import type { Run } from "./shape";
import { runWeight, taskStateText } from "./words";

type Choice<K extends string> = { value: K; name: string; count?: number; hint?: string };
type Stage = "trigger" | "condition" | "action" | "result" | "from" | "to" | "state" | "period";

/** One filter of the automations or their runs: a button that says what is chosen, and its choices. */
export function FilterMenu<K extends string>({ stage, label, title = label, current, choices, active, onChange }: {
  stage: Stage; label: string; title?: string; current: K; choices: Choice<K>[]; active: boolean; onChange: (value: K) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = choices.find(choice => choice.value === current);
  const short = choices.every(choice => !choice.hint);
  const hasValue = !!selected && selected.value !== "";
  // Keep the stage label when unselected, when a non-empty default narrows the list (e.g. Result: Ran), or when "All" alone would be ambiguous.
  const showLabel = !active || selected?.value === "all";
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="outline" aria-label={selected ? `${title}: ${selected.name}` : title} aria-haspopup="menu"
        data-automation-filter={stage}
        className={cn("flex-none", active ? "bg-tab-shown font-medium hover:bg-tab-shown" : "text-muted hover:text-ink")}>
        {showLabel && <span>{label}</span>}
        {hasValue && <span className={active ? "font-semibold text-ink" : "font-medium text-ink"}>{selected.name}</span>}
        <Icon name="down" aria-hidden className="size-3 opacity-70" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" collisionPadding={8} role="menu" aria-label={title} onKeyDown={moveMenuFocus} data-automation-filter-menu={stage}
      pad="menu" className={cn("max-w-[calc(100vw-16px)]", short ? "w-60" : "w-80")}>
      <div aria-hidden className={MENU_GROUP}>{title}</div>
      {choices.map(({ value, name, count, hint }) => <button key={value} type="button"
        role="menuitemradio" aria-checked={current === value} data-automation-filter-choice={value}
        disabled={count === 0 && current !== value && value !== "" && value !== "ran" && value !== "all"}
        className={cn(menuRow(current === value), "group text-sm", !short && "items-start narrow:py-2")}
        onClick={() => { onChange(value); setOpen(false); }}>
        <MenuTick checked={current === value} className={!short ? "mt-0.5" : undefined} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 truncate">{name}</span>
            {count !== undefined && <span className="ms-auto flex-none text-xs font-normal tabular-nums text-muted group-disabled:text-soft">{count}</span>}
          </span>
          {hint && <span className="text-xs font-normal text-muted">{hint}</span>}
        </span>
      </button>)}
    </PopoverContent>
  </Popover>;
}

type Trigger = AutomationsPlace["trigger"];
export function TriggerFilter({ current, countFor, onChange }: { current: Trigger; countFor: (value: Trigger) => number; onChange: (value: Trigger) => void }) {
  const { t } = useTranslation("automations");
  return <FilterMenu<NonNullable<Trigger> | ""> stage="trigger" label={t("filter.stage.trigger")} current={current ?? ""} active={!!current}
    choices={[{ value: "", name: t("filter.all"), count: countFor(undefined) }, ...triggers.flatMap(value => {
      const count = countFor(value);
      return count || current === value ? [{ value, name: t(`filter.trigger.${value}`), count, hint: t(`filter.triggerHint.${value}`) }] : [];
    })]} onChange={value => onChange(value || undefined)} />;
}

type Result = AutomationsPlace["result"];
export function ResultFilter({ current, runs, onChange }: { current: Result; runs: readonly Run[] | undefined; onChange: (value: Result) => void }) {
  const { t } = useTranslation("automations");
  const hints: Partial<Record<NonNullable<Result>, string>> = { ran: t("filter.resultHint.ran"), all: t("filter.resultHint.all") };
  return <FilterMenu stage="result" label={t("filter.stage.result")} current={current ?? "ran"} active={!!current}
    choices={results.map(value => ({
      value, name: t(`filter.result.${value}`), hint: hints[value],
      count: runs?.reduce((sum, run) => sum + (matchesResult(run, value) ? runWeight(run) : 0), 0),
    }))} onChange={value => onChange(value === "ran" ? undefined : value)} />;
}

function AutomationHelpMenu({ onStartGuide }: { onStartGuide: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const [open, setOpen] = useState(false);
  const japanese = isJapaneseLocale(i18n.language);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="outline" size="icon" aria-label={t("help.label")} title={t("help.label")} aria-haspopup="menu"
        data-automation-help className="text-muted hover:text-ink">
        <Icon name="help" className="size-4" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" collisionPadding={8} role="menu" aria-label={t("help.label")} onKeyDown={moveMenuFocus}
      data-automation-help-menu pad="menu" className="w-auto min-w-60 max-w-[min(20rem,calc(100vw-16px))]">
      <button type="button" role="menuitem" data-automation-guide-start
        className={cn(menuRow(false), "text-sm")}
        onClick={() => { setOpen(false); onStartGuide(); }}>
        <Icon name="play" className="size-3.5 text-muted" />
        <span className="min-w-0 flex-1 whitespace-nowrap">{t("guide.start")}</span>
      </button>
      <a role="menuitem" href={automationDocUrl(AUTOMATION_DOCS_ENTRY)} target="_blank" rel="noreferrer"
        data-automation-docs-entry
        className={cn(menuRow(false), "text-sm no-underline")}
        onClick={() => setOpen(false)}>
        <Icon name="file" className="size-3.5 text-muted" />
        <span className="whitespace-nowrap">{t("docs.overview")}</span>
      </a>
      <a role="menuitem" href={automationDocUrl(AUTOMATION_DOCS_TUTORIAL)} target="_blank" rel="noreferrer"
        data-automation-docs-tutorial
        className={cn(menuRow(false), "text-sm no-underline")}
        onClick={() => setOpen(false)}>
        <Icon name="book" className="size-3.5 text-muted" />
        <span className="whitespace-nowrap">{t("docs.tutorial")}</span>
      </a>
      {!japanese && <p data-automation-docs-lang-note className="m-0 px-2 pt-2 pb-1 text-xs text-soft">
        {t("docs.japaneseNote")}
      </p>}
    </PopoverContent>
  </Popover>;
}

export function isFiltering(place: AutomationsPlace, query: string) {
  return !!(place.trigger || place.condition || place.action || (place.tab === "runs" && place.result) || query);
}

export function AutomationFilters({ place, facts, query, runs, count, inlineSearch = false, onStartGuide }: {
  place: AutomationsPlace; facts: AutomationFacts[]; query: string; runs?: Run[]; count: number | undefined; inlineSearch?: boolean; onStartGuide: () => void;
}) {
  const { t } = useTranslation("automations");
  const narrow = useNarrow();
  const isRuns = place.tab === "runs";
  const filtering = isFiltering(place, query);
  const all = t("filter.all");
  const choose = <K extends keyof AutomationsPlace>(key: K, value: AutomationsPlace[K]) =>
    useViewStore.getState().showAutomations(filterChoice(place, key, value));
  const countFor = <K extends keyof AutomationsPlace>(key: K, value: AutomationsPlace[K]) =>
    facts.filter(item => matchesAutomation(item, filterChoice(place, key, value), query)).length;
  const menu = <K extends "trigger" | "condition" | "action">(stage: K, label: string, options: Choice<NonNullable<AutomationsPlace[K]>>[]) =>
    <FilterMenu stage={stage} label={label} current={place[stage] ?? ""} active={!!place[stage]}
      choices={[{ value: "", name: all, count: countFor(stage, undefined) }, ...options]}
      onChange={value => choose(stage, value || undefined)} />;
  const trigger = <TriggerFilter current={place.trigger} countFor={value => countFor("trigger", value)} onChange={value => choose("trigger", value)} />;
  const condition = menu("condition", t("filter.stage.condition"), conditions.map(value => ({
    value, name: t(`filter.condition.${value}`), count: countFor("condition", value), hint: t(`filter.conditionHint.${value}`),
  })));
  const actionHints = { send: t("filter.actionHint.send"), local: t("filter.actionHint.local"), report: t("filter.actionHint.report") };
  const action = menu("action", t("filter.stage.action"), actions.flatMap(value => {
    const total = countFor("action", value);
    return value === "report" && !total && place.action !== value ? [] : [{
      value, name: t(`filter.action.${value}`), count: total,
      hint: value in actionHints ? actionHints[value as keyof typeof actionHints] : undefined,
    }];
  }));
  const result = isRuns && <ResultFilter current={place.result} runs={runs} onChange={value => choose("result", value)} />;
  const stateMenu = (key: "from" | "to") => <FilterMenu stage={key} label={t(`filter.${key}`)} title={t(`filter.${key}Menu`)}
    current={place[key] ?? ""} active={!!place[key]} onChange={value => choose(key, value || undefined)}
    choices={[{ value: "", name: t("filter.anyState"), count: countFor(key, undefined) }, ...states.map(value => ({
      value, name: taskStateText(t, value), count: countFor(key, value),
    }))]} />;
  let refinement: ReactNode = null;
  if (place.trigger === "state") refinement = <div className="flex flex-none items-center gap-0.5">
    {stateMenu("from")}<span aria-hidden className="text-sm text-muted">→</span>{stateMenu("to")}
  </div>;
  if (place.trigger === "signal") refinement = <Seg label={t("list.col.hook")} value={place.hook ?? ""}
    items={[["", all], ...hooks.map(value => [value, `${value.toUpperCase()} ${countFor("hook", value)}`] as const)]}
    disabled={hooks.filter(value => value !== place.hook && !countFor("hook", value))}
    onChange={value => choose("hook", value || undefined)} />;
  if (place.trigger === "message" || place.trigger === "run") {
    const isMessage = place.trigger === "message";
    const by = isMessage ? (["human", "ai"] as const) : (["owner", "member"] as const);
    const actors = by.map(value => ({ value, count: countFor("by", value) }));
    refinement = <Seg label={t(isMessage ? "filter.by" : "filter.whose")} value={place.by ?? ""}
      items={[["", `${all} ${countFor("by", undefined)}`],
        ...actors.map(({ value, count }) => [value, `${t(`filter.actor.${value}`)} ${count}`] as const)]}
      disabled={actors.filter(({ value, count }) => value !== place.by && !count).map(({ value }) => value)}
      onChange={value => choose("by", value || undefined)} />;
  }
  const schedule = !isRuns && place.trigger === "schedule" && <Seg label={t("filter.scheduleView")}
    className="ms-auto narrow:ms-0" value={place.tab === "calendar" ? "calendar" : "list"}
    items={[["list", t("list.viewList")], ["calendar", t("calendar.title")]]}
    onChange={showAutomationsTab} />;
  const summary = <div className="flex flex-none items-center gap-x-3 text-sm text-muted tabular-nums">
    {count !== undefined && place.tab !== "calendar" && <span data-automation-filter-count>{t(isRuns ? "filter.runCount" : "filter.count", { count })}</span>}
    {filtering && !!count && <Button type="button" variant="quiet" data-automation-clear-filters
      onClick={clearAutomationFilters}>{t("list.clearFilters")}</Button>}
  </div>;
  const search = inlineSearch && (
    <SearchField
      scope="automations"
      compact
      className="w-60 min-w-44 shrink narrow:w-full"
    />
  );
  // The rows stand 8px apart and the list's presses reach up from under the second: a finger's reach leans upward, so
  // the filters and the views over them each have the space above to themselves.
  return <div data-automation-filters className="mb-1 flex min-w-0 flex-col gap-2">
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Seg place className="pointer-coarse:[--touch-shift:--spacing(-2)]" label={t("list.views")} value={isRuns ? "runs" : "list"}
        items={[["list", t("list.tabList")], ["runs", t("runs.title")]]} onChange={showAutomationsTab} />
      <div className="ms-auto flex min-w-0 items-center gap-2">
        {!narrow && search}
        {summary}
        <AutomationHelpMenu onStartGuide={onStartGuide} />
      </div>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-2 pointer-coarse:[--touch-shift:--spacing(-1)]">
      {trigger}{refinement}{condition}{action}{result}{schedule}
    </div>
    {narrow && search}
  </div>;
}
