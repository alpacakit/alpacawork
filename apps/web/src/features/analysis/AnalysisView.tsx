import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Words } from "@/components/ui/words";
import { Icon, shareIcon, type IconName } from "@/components/ui/icon";
import { menuRow } from "@/components/ui/menu-rows";
import { FACE_TOP } from "@/components/ui/pane-bar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Seg } from "@/components/ui/tabs";
import { moveMenuFocus } from "@/components/ui/menu-move";
import type { ReaderMode } from "@/features/reader/Reader";
import { ListScroll } from "@/features/shell/ListScroll";
import { useHeldPress } from "@/lib/held-press";
import { later as scheduleLater } from "@/lib/later";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import type { AnalysisDetailProps, TabProps } from "./DetailFigures";
import { AnalysisLayers, loadAnalysisLayers } from "./AnalysisLayers";
import { ChangeTab } from "./ChangeTab";
import { IssueTab } from "./IssueTab";
import { ModelTab } from "./ModelTab";
import { useAnalysisRebuild } from "./rebuild";
import { useSettingChanges } from "./day-changes";
import { SkillTab } from "./SkillTab";
import { Swap, WaitFor } from "./swap";
import { TrendTab } from "./TrendTab";
import type { CoreTasksView, CostTasksView, ReworkTasksView } from "./contract";
import { useCore, useRework, useTasksCost } from "./data";
import { daysBetween, shortSpan, spanLabel } from "./format";
import { KeptIn, useKeptScroll } from "./kept";
import { AnalysisLiveProvider } from "./live";
import { openLayer, showFace } from "./open";
import { PointerTip, ReadPart } from "./parts";
import { ANALYSIS_TABS, cardSpanOf, normalizeDrill, PERIODS, spanDays, spanNow, stepChosen, type AnalysisPlace, type CompareFilters, type Period, type Span } from "./place";
import { SectionSkeleton } from "./OverviewParts";

type Props = { place: AnalysisPlace; mode: ReaderMode };

export function AnalysisView(props: Props) {
  return props.mode === "sheet" ? <AnalysisLiveProvider><AnalysisBody {...props} /></AnalysisLiveProvider> : <AnalysisBody {...props} />;
}

const NO_FILTERS: CompareFilters = {};
const OPEN: Pick<AnalysisDetailProps, "open" | "openList"> = { open: selection => openLayer({ drill: normalizeDrill(selection) }), openList: list => openLayer({ list }) };
const openCheck = (check: string) => openLayer({ check });

function AnalysisBody({ place, mode }: Props) {
  const { t } = useTranslation("analysis");
  useEffect(() => { scheduleLater(() => void loadAnalysisLayers().catch(() => {}), { priority: "background" }); }, []);
  const project = useViewStore(state => state.project);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const span = place.span;
  const tab = place.tab ?? ANALYSIS_TABS[0], filters = place.filters ?? NO_FILTERS;
  const head = useCore(project, span).data?.head;
  useHeldPress(root);
  useKeptScroll(root, [tab, filters.change].filter(Boolean).join(":"));
  // The days answer with the length pressed: they are told from the span itself, not from the numbers still to come.
  const days = head ? spanDays(span, head.today, head.firstDay) : null;
  const length = days ? daysBetween(days.from, days.to) : 0;
  // The lengths end today: days further back are none of them, so pressing one leads back to it.
  const preset = "period" in span ? span.period : "";
  const earlier = head ? stepChosen(span, head, -1) : null;
  const later = head ? stepChosen(span, head, 1) : null;
  const now = head ? spanNow(span, head.today) : null;
  const showSpan = (next: Span) => showFace({ span: next });
  const { rebuild, running } = useAnalysisRebuild();
  const actions: Action[] = [
    { key: "rebuild", icon: "reload", label: t("rebuild.action"), disabled: running, spins: running, run: () => void rebuild() },
    { key: "share", icon: shareIcon(), label: t("card.make"), run: () => useViewStore.getState().showAnalysis({ ...place, card: cardSpanOf(span) }) },
  ];
  return <>
    {/* The scroll frame takes back the 8px round the face and keeps the words' line itself: a phone's detail stands on
        16px, and on a computer the column it stands in already set the line. */}
    <ListScroll ref={setRoot} overlaid className={cn("overflow-x-hidden overflow-y-auto", mode === "sheet" ? "pane-side -mx-(--list-line) scroll-gutter [--stick-top:var(--bar-h,0px)]" : "pane-read -mx-(--scroll-side) scroll-gutter [--scroll-room:var(--hang)]")}>
      <div className="@container/analysis flex flex-col gap-6 pb-8">
        <div className={cn(FACE_TOP, "flex flex-wrap items-center gap-2 @max-pane-sm/analysis:justify-between @min-pane-lg/analysis:gap-x-4")}>
          <div className="me-auto @max-pane-sm/analysis:w-full"><Seg place className="@max-pane-lg/analysis:[&>button]:px-2" label={t("tabs.label")} value={tab} onChange={next => showFace({ tab: next, filters: { ...filters, change: undefined } })}
            items={ANALYSIS_TABS.map(each => [each, t(`tabs.${each}`)] as const)} /></div>
          <Seg label={t("period.label")} value={preset} onChange={period => showSpan({ period: period as Period })}
            items={PERIODS.map(each => [each, t(`period.${each}`)] as const)} />
          <div className="ms-auto flex items-center gap-0.5 whitespace-nowrap @max-pane-sm/analysis:w-full">
            {/* The arrows stay under the pointer as it comes and goes: before the days its room is kept, and where the days have a line of their own it is a sign beside the arrows. */}
            <Button type="button" variant="quiet" aria-label={t("period.now")} title={t("period.now")} disabled={!now} onClick={() => { if (now) showSpan(now); }}
              className={cn("@max-pane-lg/analysis:px-2 @max-pane-sm/analysis:order-last", !now && "@min-pane-sm/analysis:invisible")}>
              <Words className="@max-pane-lg/analysis:hidden">{t("period.now")}</Words><Icon name="latest" className="hidden size-3.5 @max-pane-lg/analysis:block" />
            </Button>
            <b className="px-2 text-end font-semibold @max-pane-sm/analysis:flex-1 @max-pane-sm/analysis:ps-0 @max-pane-sm/analysis:text-start @max-pane-sm/analysis:whitespace-normal @min-pane-sm/analysis:min-w-[9em] @min-pane-lg/analysis:min-w-[17em]">
              {/* Weekdays are said only where there is room for them. Either way the room is that of the longest span a language writes. */}
              {days ? <>
                <span className="@min-pane-lg/analysis:hidden">{shortSpan(days.from, days.to)}</span>
                <span className="@max-pane-lg/analysis:hidden">{spanLabel(days.from, days.to)}</span>
              </> : " "}
              {length > 1 && !preset && <span className="inline-block">{`${t("sep")}${t("period.days", { count: length })}`}</span>}
            </b>
            <StepButton direction="left" next={earlier} step={showSpan} />
            <StepButton direction="right" next={later} step={showSpan} />
            <ActionMenu actions={actions} />
          </div>
        </div>
        {/* The trend's own parts are read as they are scrolled to, each in room kept for it. */}
        <KeptIn name={tab}><div key={tab} data-analysis-tab={tab} data-read-in-order={tab === "trend" ? undefined : ""}>
          <Swap choice={{ project, span, filters }}>{shown => tab === "trend" ? <Trend {...shown} root={root} {...OPEN} />
            : tab === "model" ? <ModelTab {...shown} root={root} {...OPEN} />
              : tab === "skill" ? <SkillTab {...shown} root={root} {...OPEN} />
                : tab === "issue" ? <IssueTab {...shown} root={root} {...OPEN} openCheck={openCheck} />
                  : <ChangeTab {...shown} root={root} {...OPEN} />}</Swap>
        </div></KeptIn>
      </div>
    </ListScroll>
    {mode === "sheet" && <AnalysisLayers place={place} project={project} days={head?.period ?? null} />}
    <PointerTip root={root} />
  </>;
}

/** What can be done with the whole face, in one menu. */
type Action = { key: string; icon: IconName; label: string; disabled?: boolean; spins?: boolean; run: () => void };
const ActionIcon = ({ icon, spins }: Pick<Action, "icon" | "spins">) => <Icon name={icon} className={cn("size-3.5", spins && "motion-safe:animate-spin")} />;

function ActionMenu({ actions }: { actions: Action[] }) {
  const { t } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const label = t("inbox.moreActions");
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="quiet" size="icon" aria-label={label} title={label} aria-haspopup="menu" className="@max-pane-sm/analysis:order-last">
        <Icon name="more" className="size-4" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" collisionPadding={8} role="menu" aria-label={label} onKeyDown={moveMenuFocus} pad="menu" className="w-auto min-w-48 max-w-[calc(100vw-16px)]">
      {actions.map(({ key, label, disabled, run, ...icon }) => <button key={key} type="button" role="menuitem" disabled={disabled} className={menuRow(false)}
        onClick={() => { setOpen(false); run(); }}><ActionIcon {...icon} />{label}</button>)}
    </PopoverContent>
  </Popover>;
}

function StepButton({ direction, next, step }: { direction: "left" | "right"; next: Span | null; step: (span: Span) => void }) {
  const { t } = useTranslation("analysis");
  const name = t(direction === "left" ? "period.earlier" : "period.later");
  return <Button type="button" variant="quiet" size="icon" aria-label={name} title={name} disabled={next === null} onClick={() => { if (next) step(next); }}>
    <Icon name={direction} className="size-3.5" />
  </Button>;
}

function Trend({ project, span, root, open, openList }: TabProps) {
  const reads = [useCore(project, span), useTasksCost(project, span), useRework(project, span)];
  // What the charts mark is read after the numbers when the face first opens, and with them from then on.
  const changes = useSettingChanges(project, span, reads.every(read => read.data));
  return <>
    <ReadPart whole reads={reads} skeleton={<SectionSkeleton shape="analysisOverview" />}>
      {([core, cost, rework]) => <TrendTab project={project} span={span} open={open} openList={openList} root={root} core={core as CoreTasksView} cost={cost as CostTasksView} rework={rework as ReworkTasksView}
        settings={changes.data} settingsFailed={changes.isError} />}
    </ReadPart>
    <WaitFor reads={[changes]} />
  </>;
}
