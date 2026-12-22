import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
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
type Stage = "trigger" | "condition" | "action" | "result" | "from" | "to";

function FilterMenu<K extends string>({ stage, label, title = label, current, choices, active, onChange }: {
  stage: Stage; label: string; title?: string; current: K; choices: Choice<K>[]; active: boolean; onChange: (value: K) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = choices.find(choice => choice.value === current);
  const state = stage === "from" || stage === "to";
  const hasValue = !!selected && selected.value !== "";
  // Keep the stage label when unselected, when a non-empty default narrows the list (e.g. Result: Ran), or when "All" alone would be ambiguous.
  const showLabel = !active || selected?.value === "all";
  const hasHints = choices.some(choice => Boolean(choice.hint));
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger aria-label={selected ? `${title}: ${selected.name}` : title} aria-haspopup="menu"
      data-automation-filter={stage}
      className={cn("relative inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors narrow:h-8 narrow:after:absolute narrow:after:-inset-y-1.5 narrow:after:inset-x-0 narrow:after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active ? "border-lit-line bg-tab-shown font-medium text-ink" : "border-line bg-field text-muted hover:bg-row-hover hover:text-ink")}>
      {showLabel && <span>{label}</span>}
      {hasValue && <span className={active ? "font-semibold text-ink" : "font-medium text-ink"}>{selected.name}</span>}
      <Icon name="down" aria-hidden className="size-3 opacity-70" />
    </PopoverTrigger>
    <PopoverContent align="start" collisionPadding={8} role="menu" aria-label={title} onKeyDown={moveMenuFocus} data-automation-filter-menu={stage}
      className={cn("max-w-[calc(100vw-16px)] p-1.5", state ? "w-56" : "w-72")}>
      <div aria-hidden className={MENU_GROUP}>{title}</div>
      {choices.map(({ value, name, count, hint }) => <button key={value} type="button"
        role="menuitemradio" aria-checked={current === value} data-automation-filter-choice={value}
        disabled={count === 0 && current !== value && value !== "" && value !== "ran" && value !== "all"}
        className={cn(menuRow(current === value), "group text-sm", hasHints && "items-start py-1.5 narrow:py-2")}
        onClick={() => { onChange(value); setOpen(false); }}>
        <MenuTick checked={current === value} className={hasHints ? "mt-0.5" : undefined} />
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

function AutomationHelpMenu({ onStartGuide }: { onStartGuide: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const [open, setOpen] = useState(false);
  const japanese = isJapaneseLocale(i18n.language);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger aria-label={t("help.label")} title={t("help.label")} aria-haspopup="menu"
      data-automation-help
      className="relative inline-flex size-7 flex-none cursor-pointer items-center justify-center rounded-md border border-line bg-field text-muted transition-colors hover:bg-row-hover hover:text-ink narrow:size-8 narrow:after:absolute narrow:after:-inset-1 narrow:after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Icon name="help" className="size-4" />
    </PopoverTrigger>
    <PopoverContent align="end" collisionPadding={8} role="menu" aria-label={t("help.label")} onKeyDown={moveMenuFocus}
      data-automation-help-menu className="w-auto min-w-56 max-w-[min(22rem,calc(100vw-16px))] p-1.5">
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
      {!japanese && <p data-automation-docs-lang-note className="m-0 px-2.5 pt-1.5 pb-0.5 text-xs text-soft">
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
  const trigger = menu("trigger", t("filter.stage.trigger"), triggers.flatMap(value => {
    const total = countFor("trigger", value);
    return total || place.trigger === value
      ? [{ value, name: t(`filter.trigger.${value}`), count: total, hint: t(`filter.triggerHint.${value}`) }] : [];
  }));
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
  const resultHints = { ran: t("filter.resultHint.ran"), all: t("filter.resultHint.all") };
  const result = isRuns && <FilterMenu stage="result" label={t("filter.stage.result")} current={place.result ?? "ran"} active={!!place.result}
    choices={results.map(value => ({
      value, name: t(`filter.result.${value}`), count: runs?.reduce((sum, run) => sum + (matchesResult(run, value) ? runWeight(run) : 0), 0),
      hint: value in resultHints ? resultHints[value as keyof typeof resultHints] : undefined,
    }))} onChange={value => choose("result", value)} />;
  const stateMenu = (key: "from" | "to") => <FilterMenu stage={key} label={t(`filter.${key}`)} title={t(`filter.${key}Menu`)}
    current={place[key] ?? ""} active={!!place[key]} onChange={value => choose(key, value || undefined)}
    choices={[{ value: "", name: t("filter.anyState"), count: countFor(key, undefined) }, ...states.map(value => ({
      value, name: taskStateText(t, value), count: countFor(key, value),
    }))]} />;
  let refinement: ReactNode = null;
  if (place.trigger === "state") refinement = <div className="flex flex-none items-center gap-0.5">
    {stateMenu("from")}<span aria-hidden className="text-sm text-muted">→</span>{stateMenu("to")}
  </div>;
  if (place.trigger === "signal") refinement = <Seg size="sm" label={t("list.col.hook")} value={place.hook ?? ""}
    items={[["", all], ...hooks.map(value => [value, `${value.toUpperCase()} ${countFor("hook", value)}`] as const)]}
    disabled={hooks.filter(value => value !== place.hook && !countFor("hook", value))}
    onChange={value => choose("hook", value || undefined)} />;
  if (place.trigger === "message" || place.trigger === "run") {
    const isMessage = place.trigger === "message";
    const by = isMessage ? (["human", "ai"] as const) : (["owner", "member"] as const);
    const actors = by.map(value => ({ value, count: countFor("by", value) }));
    refinement = <Seg size="sm" label={t(isMessage ? "filter.by" : "filter.whose")} value={place.by ?? ""}
      items={[["", `${all} ${countFor("by", undefined)}`],
        ...actors.map(({ value, count }) => [value, `${t(`filter.actor.${value}`)} ${count}`] as const)]}
      disabled={actors.filter(({ value, count }) => value !== place.by && !count).map(({ value }) => value)}
      onChange={value => choose("by", value || undefined)} />;
  }
  const schedule = !isRuns && place.trigger === "schedule" && <Seg size="sm" label={t("filter.scheduleView")}
    className="ms-auto narrow:ms-0" value={place.tab === "calendar" ? "calendar" : "list"}
    items={[["list", t("list.viewList")], ["calendar", t("calendar.title")]]}
    onChange={showAutomationsTab} />;
  const summary = <div className="flex flex-none items-center gap-x-3 text-sm text-muted tabular-nums">
    {count !== undefined && place.tab !== "calendar" && <span data-automation-filter-count>{t(isRuns ? "filter.runCount" : "filter.count", { count })}</span>}
    {filtering && !!count && <button type="button" data-automation-clear-filters className="cursor-pointer rounded-sm underline underline-offset-2 hover:text-ink"
      onClick={clearAutomationFilters}>{t("list.clearFilters")}</button>}
  </div>;
  const search = inlineSearch && (
    <SearchField
      scope="automations"
      compact
      className="h-7 w-60 min-w-44 shrink gap-1.5 border-line bg-field px-2 narrow:h-8 narrow:w-full"
    />
  );
  return <div data-automation-filters className="mb-2 flex min-w-0 flex-col gap-y-2 border-b border-rule pb-2.5 narrow:gap-y-1.5">
    <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2">
      <Seg label={t("list.views")} value={isRuns ? "runs" : "list"}
        items={[["list", t("list.tabList")], ["runs", t("runs.title")]]} onChange={showAutomationsTab} />
      <div className="ms-auto flex min-w-0 items-center gap-x-2.5">
        {!narrow && search}
        {summary}
        <AutomationHelpMenu onStartGuide={onStartGuide} />
      </div>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {trigger}{refinement}{condition}{action}{result}{schedule}
    </div>
    {narrow && search}
  </div>;
}
