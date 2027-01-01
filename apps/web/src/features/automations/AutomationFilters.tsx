import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { startGuide } from "@/features/guide/guide-state";
import { Button } from "@/components/ui/button";
import { Words } from "@/components/ui/words";
import { FilterMenu, type FilterChoice } from "@/components/ui/filter-menu";
import { Icon } from "@/components/ui/icon";
import { menuRow } from "@/components/ui/menu-rows";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/search-input";
import { Seg } from "@/components/ui/tabs";
import { moveMenuFocus } from "@/components/ui/menu-move";
import { registerSearchClose } from "@/features/chrome/search-ref";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { AUTOMATION_DOCS_ENTRY, AUTOMATION_DOCS_TUTORIAL, automationDocUrl, isJapaneseLocale } from "./docs";
import { filterChoice, matchesAutomation, type AutomationFacts } from "./filters";
import { actions, actors, automationPlace, conditions, hooks, states, triggers, type AutomationsPlace } from "./place";
import { ResultFilters } from "./RunResults";
import { ScopeFilter } from "./ScopeFilter";
import { clearFilters, type AutomationsStand } from "./stand";
import { taskStateText } from "./words";

type Trigger = AutomationsPlace["trigger"];
function TriggerFilter({ current, countFor, onChange }: { current: Trigger; countFor: (value: Trigger) => number; onChange: (value: Trigger) => void }) {
  const { t } = useTranslation("automations");
  return <FilterMenu<NonNullable<Trigger> | ""> name="trigger" label={t("filter.stage.trigger")} current={current ?? ""} active={!!current}
    choices={[{ value: "", name: t("filter.all"), count: countFor(undefined) }, ...triggers.flatMap(value => {
      const count = countFor(value);
      return count || current === value ? [{ value, name: t(`filter.trigger.${value}`), count, hint: t(`filter.triggerHint.${value}`) }] : [];
    })]} onChange={value => onChange(value || undefined)} />;
}

function AutomationHelpMenu() {
  const { t, i18n } = useTranslation("automations");
  const [open, setOpen] = useState(false);
  const japanese = isJapaneseLocale(i18n.language);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="quiet" size="icon" aria-label={t("help.label")} title={t("help.label")} aria-haspopup="menu"
        data-automation-help>
        <Icon name="help" className="size-4" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" collisionPadding={8} role="menu" aria-label={t("help.label")} onKeyDown={moveMenuFocus}
      data-automation-help-menu pad="menu" className="w-auto min-w-60 max-w-[min(20rem,calc(100vw-16px))]">
      <button type="button" role="menuitem" data-automation-guide-start
        className={cn(menuRow(false), "text-sm")}
        onClick={() => { setOpen(false); startGuide("automation"); }}>
        <Icon name="play" className="size-3.5 text-muted" />
        <span className="min-w-0 flex-1 whitespace-nowrap">{t("help.tour")}</span>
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

/** The words the automations are narrowed by. Closing the search (Escape) draws the field anew, letting go of words not yet applied. */
function AutomationSearch({ stand: { query, search, appSearch }, className }: { stand: AutomationsStand; className: string }) {
  const { t } = useTranslation("automations");
  const [closed, setClosed] = useState(0);
  return <SearchInput key={closed} paused escapeClears={!appSearch} name="q" value={query} onSearch={search}
    label={t("search.inputLabel")} placeholder={t("search.placeholder")} className={className}
    {...appSearch && { ref: (input: HTMLInputElement | null) => registerSearchClose(input, () => setClosed(times => times + 1)),
      "data-search-input": "", "data-search-scope": "automations" }} />;
}

export function isFiltering({ place, query }: AutomationsStand) {
  return !!(place.scope || place.trigger || place.by || place.condition || place.action || (place.tab === "runs" && place.result) || query);
}

/** What the views of the automations are narrowed by. A view offers what tells its rows apart; what narrows it from another one shows too, and can be let go. */
export function AutomationFilters({ stand, facts, query, count, inlineSearch }: {
  stand: AutomationsStand; facts: AutomationFacts[]; /** The words as they are matched. */ query: string; count: number | undefined; inlineSearch: boolean;
}) {
  const { place, move } = stand;
  const { t } = useTranslation("automations");
  const narrow = useNarrow();
  const isRuns = place.tab === "runs", isCalendar = place.tab === "calendar";
  const isTable = place.tab === "list" || isRuns, offers = (key: "trigger" | "condition" | "action") => isTable || !!place[key];
  const filtering = isFiltering(stand);
  const all = t("filter.all");
  const choose = <K extends keyof AutomationsPlace>(key: K, value: AutomationsPlace[K]) =>
    move(filterChoice(place, key, value));
  const countFor = <K extends keyof AutomationsPlace>(key: K, value: AutomationsPlace[K]) =>
    facts.filter(item => matchesAutomation(item, filterChoice(place, key, value), query)).length;
  const scope = !isCalendar && <ScopeFilter of={facts} current={place.scope} countFor={value => countFor("scope", value)} onChange={value => choose("scope", value)} />;
  const menu = <K extends "trigger" | "condition" | "action">(stage: K, label: string, options: FilterChoice<NonNullable<AutomationsPlace[K]>>[]) =>
    offers(stage) && <FilterMenu name={stage} label={label} current={place[stage] ?? ""} active={!!place[stage]}
      choices={[{ value: "", name: all, count: countFor(stage, undefined) }, ...options]}
      onChange={value => choose(stage, value || undefined)} />;
  const trigger = offers("trigger") && <TriggerFilter current={place.trigger} countFor={value => countFor("trigger", value)} onChange={value => choose("trigger", value)} />;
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
  const result = isRuns && <ResultFilters height="control" value={place.result ?? "all"} onChange={value => choose("result", value === "all" ? undefined : value)} />;
  const stateMenu = (key: "from" | "to") => <FilterMenu name={key} label={t(`filter.${key}`)} title={t(`filter.${key}Menu`)}
    current={place[key] ?? ""} active={!!place[key]} onChange={value => choose(key, value || undefined)}
    choices={[{ value: "", name: t("filter.anyState"), count: countFor(key, undefined) }, ...states.map(value => ({
      value, name: taskStateText(t, value), count: countFor(key, value),
    }))]} />;
  let refinement: ReactNode = null;
  if (place.trigger === "task") refinement = <div className="flex flex-none items-center gap-0.5">
    {stateMenu("from")}<span aria-hidden className="text-sm text-muted">→</span>{stateMenu("to")}
  </div>;
  if (place.trigger === "signal") refinement = <Seg height="control" label={t("list.col.hook")} value={place.hook ?? ""}
    items={[["", all], ...hooks.map(value => [value, `${value.toUpperCase()} ${countFor("hook", value)}`] as const)]}
    disabled={hooks.filter(value => value !== place.hook && !countFor("hook", value))}
    onChange={value => choose("hook", value || undefined)} />;
  // Requests and runs offer who is behind them below; anyone chosen over another trigger stays there to be seen and let go.
  const own = place.trigger === "request" ? actors.any : place.trigger === "run" ? actors.run : null;
  const by = (own ? !!place.by && !own.some(value => value === place.by) : !!place.by || (place.tab === "lifecycle" && !place.trigger)) && <FilterMenu name="by" label={t("filter.causedBy")} current={place.by ?? ""} active={!!place.by}
    choices={[{ value: "", name: all, count: countFor("by", undefined) }, ...actors.any.map(value => ({ value, name: t(`filter.actor.${value}`), count: countFor("by", value) }))]}
    onChange={value => choose("by", value || undefined)} />;
  if (own) {
    const choices = own.map(value => ({ value, count: countFor("by", value) }));
    refinement = <Seg height="control" label={t(place.trigger === "request" ? "filter.by" : "filter.whose")} value={place.by ?? ""}
      items={[["", `${all} ${countFor("by", undefined)}`],
        ...choices.map(({ value, count }) => [value, `${t(`filter.actor.${value}`)} ${count}`] as const)]}
      disabled={choices.filter(({ value, count }) => value !== place.by && !count).map(({ value }) => value)}
      onChange={value => choose("by", value || undefined)} />;
  }
  const summary = (count !== undefined || filtering) && <div className="ms-auto flex flex-none items-center gap-x-3 text-sm text-muted tabular-nums">
    {/* Bare words that end a phone's filter row keep the words' line, not the ground's. */}
    {count !== undefined && <Words data-automation-filter-count className="narrow:last:me-(--hang)">{t("filter.count", { count })}</Words>}
    {filtering && count !== 0 && <Button type="button" variant="quiet" data-automation-clear-filters
      onClick={() => clearFilters(stand)}>{t("list.clearFilters")}</Button>}
  </div>;
  const search = inlineSearch && (!isCalendar || !!query) && (
    <AutomationSearch stand={stand} className="w-60 min-w-44 shrink narrow:w-full" />
  );
  // The rows stand 8px apart and the list's presses reach up from under the second: a finger's reach leans upward, so
  // the filters and the views over them each have the space above to themselves.
  // Framed fields stand where a row's ground does, --hang outside the words' line, and the switch over them with them.
  return <div data-automation-filters className="-mx-(--hang) mb-1 flex min-w-0 flex-col gap-2">
    <div className="flex min-w-0 flex-wrap items-center gap-2 narrow:items-start">
      <Seg place className="narrow:flex-1 narrow:[&>button]:px-2 pointer-coarse:[--touch-shift:--spacing(-2)]" label={t("list.views")} value={place.tab}
        items={[["list", t("list.tabList")], ["runs", t("runs.title")], ["calendar", t("calendar.title")], ["lifecycle", t("lifecycle.title")]]} onChange={tab => move(automationPlace({ ...place, tab }))} />
      <div className="ms-auto flex min-w-0 items-center gap-2">
        {!narrow && search}
        {!narrow && summary}
        <AutomationHelpMenu />
      </div>
    </div>
    {/* The calendar holds the project among its own controls, which stand beside a task as well. */}
    <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden pointer-coarse:[--touch-shift:--spacing(-1)]">
      {scope}{trigger}{refinement}{by}{condition}{action}{result}{narrow && summary}
    </div>
    {narrow && search}
  </div>;
}
