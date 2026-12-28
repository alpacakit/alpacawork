import { useMemo, useRef, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { automationParts, type AutomationPart } from "@/domain/viewer-target";
import type { TaskFile } from "@/domain/task-files";
import { AutomationScopeTile } from "@/features/automations/AutomationMark";
import { useAutomation, useAutomationChangeVersion, useAutomationFilesNewest, useAutomationVersions, useUpcoming } from "@/features/automations/data";
import { filesApart } from "@/features/automations/FilesPane";
import type { Automation } from "@/features/automations/shape";
import { aiPills, nextText, versionStatus, versionStatusText, whenText } from "@/features/automations/words";
import { useChangeHistoryList } from "@/features/change-history/data";
import { linesAcrossDays } from "@/features/change-history/grouping";
import { CARD_LINE, LineRow } from "@/features/change-history/LineRow";
import { useDeviceValue } from "@/lib/device-storage";
import { useListMotion } from "@/lib/motion";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { useNow } from "@/state/clock";
import { CardGuide } from "./CardGuide";
import { countFigure } from "./card-figure";
import { DeskCardFrame } from "./DeskCard";
import { useVisibleTaskTab } from "./desk-tabs";
import { automationCard, orderWith, overviewLayout, showCard } from "./overview-layout";
import { CardChooser, OverviewStack } from "./OverviewStack";
import { StripButton } from "./OverviewStrip";
import { RowTime, ScanRow } from "./ScanRow";
import { iconForFile } from "./side-preview";
import { openInboxAutomationRun, openReaderFile } from "./state";

/** How many of the latest changes the card names; its tab has them all. */
const LATEST = 3;

export const AUTOMATION_PART_ICON = {
  about: "settings", changes: "changeHistory", files: "folder", code: "code",
} as const satisfies Record<AutomationPart, IconName>;

/** An automation's cards in the reader's order (overview-layout.ts), and those of them in view. */
function useAutomationCards() {
  const { t } = useTranslation("automations");
  const layout = useDeviceValue(overviewLayout);
  return useMemo(() => {
    const cards = automationParts.map((part) => ({ key: automationCard(part), part, icon: AUTOMATION_PART_ICON[part], name: t(`pane.${part}`) }));
    const offered = orderWith(layout, []).flatMap((key) => cards.find((card) => card.key === key) ?? []);
    return { offered, inView: offered.filter(({ key }) => layout.shown[key] ?? true) };
  }, [layout, t]);
}

/** The Overview of the automation read beside `task`: a card for each part of it, which opens as a tab, arranged as a task's are. */
export function AutomationOverview({ task, id }: { task: string; id: string }) {
  const { t } = useTranslation("automations");
  const { data: automation, error, refetch } = useAutomation(id);
  const { offered, inView } = useAutomationCards();
  const list = useRef<HTMLDivElement>(null), stack = useRef<HTMLUListElement>(null);
  useListMotion(list, [inView.map(({ key }) => key).join()], undefined, undefined, { watchesDrawing: true, keepsReading: true });
  return <div ref={measureScrollGutter} data-widget-right data-automation-overview={id} className="pane-side scroll-gutter-bleed">
    {automation ? <div ref={list} data-overview-list className="relative flex flex-none flex-col">
      <OverviewStack list={stack} cards={inView.map(({ key, part, name }) => {
        const Part = CARDS[part];
        return { key, label: name, node: <Part task={task} automation={automation} /> };
      })} />
      <CardChooser cards={offered.map(({ key, name }) => ({ key, label: name }))} shown={new Set(inView.map(({ key }) => key))}
        onShow={(key, on) => overviewLayout.set(showCard(overviewLayout.get(), key, on))} />
    </div>
      : error ? <ReadFailure what={t("window.failed", { id })} error={error} retry={() => void refetch()} />
      : <RegionSkeleton shape="overviewPrimary" />}
  </div>;
}

type PartProps = { task: string; automation: Automation };
const CARDS: Record<AutomationPart, (props: PartProps) => ReactNode> = { about: AboutCard, changes: ChangesCard, files: FilesCard, code: CodeCard };

function PartCard({ task, automation: { id }, part, count, children }: PartProps & { part: AutomationPart; count?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation("automations");
  const { value: active } = useVisibleTaskTab(task, (ref) => ref.kind === "automation-part" && ref.automationId === id && ref.pane === part || undefined);
  return <DeskCardFrame card={{ key: automationCard(part), icon: AUTOMATION_PART_ICON[part] }} label={t(`pane.${part}`)} count={count}
    active={!!active} openTab={() => openInboxAutomationRun(task, id, { pane: part })}>{children}</DeskCardFrame>;
}

function AboutCard({ task, automation }: PartProps) {
  const { t, i18n } = useTranslation("automations");
  const { facts, docs } = automation.live ?? automation.latest;
  const next = useUpcoming(automation, automation.enabled), now = useNow();
  const { condition, run } = aiPills(t, facts), ai = [...new Set([...condition, ...run])];
  return <PartCard task={task} automation={automation} part="about">
    <Facts>
      <Line name={t("about.when")}>
        {whenText(t, facts.when, facts.limits.timezone)}
        {next && <span className="block text-xs text-muted">{t("list.nextAt", { time: nextText(t, next, new Date(now), i18n.language) })}</span>}
      </Line>
      {docs.condition && <Line name={t("about.condition")}><span className="line-clamp-2">{docs.condition.summary}</span></Line>}
      <Line name={t("about.run")}><span className="line-clamp-3">{docs.run.summary}</span></Line>
      {ai.length > 0 && <Line name={t("about.ai")}>{ai.map((each) => <span key={each} className="block">{each}</span>)}</Line>}
    </Facts>
  </PartCard>;
}

function Facts({ children }: { children: ReactNode }) {
  return <dl data-card-words className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">{children}</dl>;
}
function Line({ name, children }: { name: string; children: ReactNode }) {
  return <div className="contents"><dt className="text-muted">{name}</dt><dd className="m-0 min-w-0 wrap-anywhere">{children}</dd></div>;
}

function ChangesCard({ task, automation }: PartProps) {
  const { t } = useTranslation("changes");
  const { id } = automation;
  const { data, entries, error, hasNextPage, refetch } = useChangeHistoryList({ kind: "automation", target: id }, useAutomationChangeVersion(id));
  const lines = useMemo(() => linesAcrossDays(entries), [entries]);
  return <PartCard task={task} automation={automation} part="changes" count={lines.length > 0 ? `${lines.length}${hasNextPage ? "+" : ""}` : undefined}>
    {!data ? error ? <ReadFailure what={t("list.failed")} error={error} retry={() => void refetch()} /> : <RegionSkeleton shape="rows" rows={LATEST} />
      : lines.length === 0 ? <CardGuide say={t("card.empty")} /> : <ul className="@container/changes m-0 list-none p-0">
        {lines.slice(0, LATEST).map((line, index) => <li key={line.id}>
          <LineRow className={CARD_LINE} line={line} above={lines[index - 1]} dated inAutomation={id} onClick={() => openInboxAutomationRun(task, id, { pane: "changes" })} />
        </li>)}
      </ul>}
  </PartCard>;
}

/** The files its runs left, as a task's deliverables stand in their card: the newest few, each of which opens. */
function FilesCard(props: PartProps) {
  const { t } = useTranslation("automations");
  const { files, error, refetch } = useAutomationFilesNewest(props.automation);
  return <PartCard {...props} part="files" count={files?.length || undefined}>
    {!files ? error ? <ReadFailure what={t("files.failed")} error={error} retry={() => void refetch()} /> : <RegionSkeleton shape="rows" rows={LATEST} />
      : files.length === 0 ? <CardGuide say={t("files.guide")} />
      : <ul className="m-0 flex list-none flex-col p-0">
        {files.slice(0, LATEST).map((each) => <FileLine key={`${each.project} ${each.label}`} {...each} apart={filesApart(props.automation)} />)}
      </ul>}
  </PartCard>;
}

function FileLine({ project, file, label, apart }: { project: string; file: TaskFile; label: string; /** Its project is said: the automation keeps files in more than one. */ apart: boolean }) {
  const { value: active } = useVisibleTaskTab(project, (ref) => ref.kind === "file" && ref.path === file.name || undefined);
  return <li><ScanRow data-summary-line={file.name} mark={<Icon name={iconForFile(file.name)} className="text-muted" />} title={label} hint={label} active={!!active}
    end={<>{apart && <AutomationScopeTile project={project} />}<RowTime at={file.at} /></>} onOpen={() => openReaderFile(project, file.name)} /></li>;
}

/** The version that runs and the one waiting to take its place, each with when it was saved. */
function CodeCard(props: PartProps) {
  const { automation } = props;
  const { t } = useTranslation("automations");
  const { data, error, refetch } = useAutomationVersions(automation);
  return <PartCard {...props} part="code">
    {!data ? error ? <ReadFailure what={t("code.versionsFailed")} error={error} retry={() => void refetch()} /> : <RegionSkeleton shape="rows" rows={1} />
      : <Facts>{data.map((version) => {
        const status = versionStatus(automation, version.digest);
        return status && <Line key={version.digest} name={versionStatusText(t, status)}>
          <span className="flex flex-wrap items-baseline justify-between gap-x-2">{t("code.versionNumber", { number: version.number })}<RowTime at={version.savedAt} /></span>
        </Line>;
      })}</Facts>}
  </PartCard>;
}

/** The folded Overview: a button for each card, which brings the panel out at it. */
export function AutomationStrip({ id, ...button }: { id: string } & Pick<ComponentProps<typeof StripButton>, "peek" | "onOpen">) {
  const { data: automation } = useAutomation(id), { inView } = useAutomationCards();
  return <div data-inbox-right-strip-widgets>
    {inView.map((card) => card.part === "files" && automation ? <FilesButton key={card.key} automation={automation} card={card} {...button} />
      : <StripButton key={card.key} card={card} {...button} />)}
  </div>;
}

function FilesButton({ automation, ...button }: { automation: Automation } & ComponentProps<typeof StripButton>) {
  const { files } = useAutomationFilesNewest(automation);
  return <StripButton {...button} figure={files?.length ? countFigure(files.length) : undefined} />;
}
