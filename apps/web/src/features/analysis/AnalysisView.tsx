import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon, shareIcon, type IconName } from "@/components/ui/icon";
import { menuRow } from "@/components/ui/menu-rows";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Seg } from "@/components/ui/tabs";
import { moveMenuFocus } from "@/features/chrome/menu-move";
import type { ReaderMode } from "@/features/reader/Reader";
import { ListScroll } from "@/features/shell/ListScroll";
import { later as scheduleLater } from "@/lib/later";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import type { AnalysisDetailProps } from "./DetailFigures";
import { AnalysisLayers, loadAnalysisLayers } from "./AnalysisLayers";
import { ChangeTab } from "./ChangeTab";
import { IssueTab } from "./IssueTab";
import { ModelTab } from "./ModelTab";
import { useAnalysisRebuild } from "./rebuild";
import { SkillTab } from "./SkillTab";
import { TrendTab } from "./TrendTab";
import type { CoreTasksView, CostTasksView, ReworkTasksView } from "./contract";
import { useCore, useRework, useTasksCost } from "./data";
import { daysBetween, spanLabel } from "./format";
import { KeptIn, useKeptScroll } from "./kept";
import { AnalysisLiveProvider } from "./live";
import { showFace } from "./open";
import { PointerTip, ReadPart, useReadSet } from "./parts";
import { ANALYSIS_TABS, analysisFace, cardSpanOf, normalizeDrill, PERIODS, spanNow, stepChosen, type AnalysisPlace, type CompareFilters, type Period, type Span } from "./place";
import { SectionSkeleton } from "./OverviewParts";

type Props = { place: AnalysisPlace; mode: ReaderMode };

export function AnalysisView(props: Props) {
  return props.mode === "sheet" ? <AnalysisLiveProvider><AnalysisBody {...props} /></AnalysisLiveProvider> : <AnalysisBody {...props} />;
}

const NO_FILTERS: CompareFilters = {};
/** Opens one layer over the face now shown, whatever was open over it. */
function openLayer(layer: Partial<Pick<AnalysisPlace, "list" | "check" | "drill">>) {
  const { analysis, showAnalysis } = useViewStore.getState();
  if (analysis) showAnalysis({ ...analysisFace(analysis), ...layer });
}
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
  useKeptScroll(root, [tab, filters.change].filter(Boolean).join(":"));
  const days = head?.period ?? null;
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
  const tabProps = { project, span, filters, root, ...OPEN };
  return <>
    {/* The scroll frame takes back the 8px round the face and keeps the words' line itself: a phone's detail stands on
        16px, and on a computer the column it stands in already set the line. */}
    <ListScroll ref={setRoot} overlaid className={cn("overflow-x-hidden overflow-y-auto", mode === "sheet" ? "pane-side -mx-(--list-line) scroll-gutter [--stick-top:var(--bar-h,0px)] in-data-[bar-away=hidden]:[--stick-top:var(--screen-top,0px)]" : "pane-read -mx-(--scroll-side) scroll-gutter [--scroll-room:var(--hang)]")}>
      <div className="@container/analysis flex flex-col gap-6 pb-8">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 @max-[78rem]/analysis:gap-x-2 @max-[36rem]/analysis:gap-y-1 @max-[36rem]/analysis:justify-between">
          <div className="me-auto @max-[36rem]/analysis:w-full"><Seg place className="@max-[78rem]/analysis:[&>button]:px-2" label={t("tabs.label")} value={tab} onChange={next => showFace({ tab: next, filters: { ...filters, change: undefined } })}
            items={ANALYSIS_TABS.map(each => [each, t(`tabs.${each}`)] as const)} /></div>
          <Seg label={t("period.label")} value={preset} onChange={period => showSpan({ period: period as Period })}
            items={PERIODS.map(each => [each, t(`period.${each}`)] as const)} />
          <div className="flex items-center gap-0.5 whitespace-nowrap @max-[54rem]/analysis:order-last @max-[54rem]/analysis:w-full @max-[36rem]/analysis:min-h-12 @max-[36rem]/analysis:items-start">
            {/* The arrows stay under the pointer as it comes and goes: before the days its room is kept, and where the days have a line of their own it is a sign beside the arrows. */}
            <Button type="button" variant="quiet" aria-label={t("period.now")} title={t("period.now")} disabled={!now} onClick={() => { if (now) showSpan(now); }}
              className={cn("@max-[78rem]/analysis:px-2 @max-[54rem]/analysis:order-last", !now && "@min-[54rem]/analysis:invisible")}>
              <span className="@max-[54rem]/analysis:hidden">{t("period.now")}</span><Icon name="latest" className="hidden size-3.5 @max-[54rem]/analysis:block" />
            </Button>
            <b className="min-w-[13em] px-2 text-end font-semibold @max-[54rem]/analysis:min-w-0 @max-[54rem]/analysis:flex-1 @max-[54rem]/analysis:text-start @max-[36rem]/analysis:min-h-(--control) @max-[36rem]/analysis:content-center @max-[36rem]/analysis:whitespace-normal">
              {days ? spanLabel(days.from, days.to) : " "}
              {length > 1 && !preset && <span className="inline-block">{`${t("sep")}${t("period.days", { count: length })}`}</span>}
            </b>
            <StepButton direction="left" next={earlier} step={showSpan} />
            <StepButton direction="right" next={later} step={showSpan} />
            <ActionMenu actions={actions} />
          </div>
          <div className="flex items-center gap-2 @max-[78rem]/analysis:hidden">
            {actions.map(({ key, label, disabled, run, ...icon }) => <Button key={key} variant="outline" disabled={disabled} onClick={run}><ActionIcon {...icon} />{label}</Button>)}
          </div>
        </div>
        {/* The trend's own parts are read as they are scrolled to, each in room kept for it. */}
        <KeptIn name={tab}><div key={tab} data-analysis-tab={tab} data-read-in-order={tab === "trend" ? undefined : ""}>
          {tab === "trend" ? <Trend project={project} span={span} root={root} {...OPEN} />
            : tab === "model" ? <ModelTab {...tabProps} />
              : tab === "skill" ? <SkillTab {...tabProps} />
                : tab === "issue" ? <IssueTab {...tabProps} openCheck={openCheck} />
                  : <ChangeTab {...tabProps} />}
        </div></KeptIn>
      </div>
    </ListScroll>
    {mode === "sheet" && <AnalysisLayers place={place} project={project} days={days} />}
    <PointerTip root={root} />
  </>;
}

/** What can be done with the whole face: buttons on a wide page, one menu on a narrower one. */
type Action = { key: string; icon: IconName; label: string; disabled?: boolean; spins?: boolean; run: () => void };
const ActionIcon = ({ icon, spins }: Pick<Action, "icon" | "spins">) => <Icon name={icon} className={cn("size-3.5", spins && "motion-safe:animate-spin")} />;

function ActionMenu({ actions }: { actions: Action[] }) {
  const { t } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const label = t("inbox.moreActions");
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="quiet" size="icon" aria-label={label} title={label} aria-haspopup="menu" className="hidden @max-[78rem]/analysis:inline-flex @max-[54rem]/analysis:order-last">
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

type TrendProps = AnalysisDetailProps & { root: HTMLElement | null };
function Trend({ project, span, root, ...open }: TrendProps) {
  const set = useReadSet("trend", [useCore(project, span), useTasksCost(project, span), useRework(project, span)]);
  return <ReadPart set={set} skeleton={<SectionSkeleton shape="analysisOverview" />}>
    {([core, cost, rework]) => <TrendTab project={project} span={span} {...open} root={root} core={core as CoreTasksView} cost={cost as CostTasksView} rework={rework as ReworkTasksView} />}
  </ReadPart>;
}
