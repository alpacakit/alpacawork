import { useMemo, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { automationFolderPath } from "@alpacawork/contract/automation-program";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useFolderFiles } from "@/data/queries";
import type { AutomationPart } from "@/domain/viewer-target";
import { useAutomation, useAutomationChangeVersion, useUpcoming } from "@/features/automations/data";
import type { Automation } from "@/features/automations/shape";
import { aiPills, nextText, whenText } from "@/features/automations/words";
import { useChangeHistoryList } from "@/features/change-history/data";
import { linesAcrossDays } from "@/features/change-history/grouping";
import { CARD_LINE, LineRow } from "@/features/change-history/LineRow";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { useNow } from "@/state/clock";
import { DeskCardFrame } from "./DeskCard";
import { useVisibleTaskTab } from "./desk-tabs";
import { AUTOMATION_PARTS, type OverviewCardKey } from "./overview-layout";
import { openInboxAutomationRun } from "./state";
import { inboxTip } from "./ui/tooltip";

/** How many of the latest changes the card names; its tab has them all. */
const LATEST = 3;

export const AUTOMATION_PART_ICON = {
  about: "settings", changes: "changeHistory", files: "folder", code: "code",
} as const satisfies Record<AutomationPart, IconName>;

/** The Overview of the automation read beside `task`: a card for each part of it, which opens as a tab. */
export function AutomationOverview({ task, id }: { task: string; id: string }) {
  const { t } = useTranslation("automations");
  const { data: automation, error, refetch } = useAutomation(id);
  return <div ref={measureScrollGutter} data-widget-right data-automation-overview={id} className="pane-side scroll-gutter-bleed">
    {automation ? <ul data-overview-stack className="m-0 flex list-none flex-col p-0">
      {AUTOMATION_PARTS.map((part) => {
        const Part = CARDS[part];
        return <li key={part} data-overview-card><Part task={task} automation={automation} /></li>;
      })}
    </ul>
      : error ? <ReadFailure what={t("window.failed", { id })} error={error} retry={() => void refetch()} />
      : <RegionSkeleton shape="overviewPrimary" />}
  </div>;
}

type PartProps = { task: string; automation: Automation };
const CARDS: Record<AutomationPart, (props: PartProps) => ReactNode> = { about: AboutCard, changes: ChangesCard, files: FilesCard, code: CodeCard };

function PartCard({ task, automation: { id }, part, count, children }: PartProps & { part: AutomationPart; count?: ReactNode; children?: ReactNode }) {
  const { t } = useTranslation("automations");
  const { value: active } = useVisibleTaskTab(task, (ref) => ref.kind === "automation-part" && ref.automationId === id && ref.pane === part || undefined);
  return <DeskCardFrame card={{ key: `automation-${part}`, icon: AUTOMATION_PART_ICON[part] }} label={t(`pane.${part}`)} count={count}
    active={!!active} openTab={() => openInboxAutomationRun(task, id, { pane: part })}>{children}</DeskCardFrame>;
}

function AboutCard({ task, automation }: PartProps) {
  const { t, i18n } = useTranslation("automations");
  const { facts, docs } = automation.live ?? automation.latest;
  const next = useUpcoming(automation, automation.enabled), now = useNow();
  const { condition, run } = aiPills(t, facts), ai = [...new Set([...condition, ...run])];
  return <PartCard task={task} automation={automation} part="about">
    <dl data-card-words className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
      <Line name={t("about.when")}>
        {whenText(t, facts.when, facts.limits.timezone)}
        {next && <span className="block text-xs text-muted">{t("list.nextAt", { time: nextText(t, next, new Date(now), i18n.language) })}</span>}
      </Line>
      {docs.condition && <Line name={t("about.condition")}><span className="line-clamp-2">{docs.condition.summary}</span></Line>}
      <Line name={t("about.run")}><span className="line-clamp-3">{docs.run.summary}</span></Line>
      {ai.length > 0 && <Line name={t("about.ai")}>{ai.map((each) => <span key={each} className="block">{each}</span>)}</Line>}
    </dl>
  </PartCard>;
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
      : lines.length > 0 && <ul className="@container/changes m-0 list-none p-0">
        {lines.slice(0, LATEST).map((line, index) => <li key={line.id}>
          <LineRow className={CARD_LINE} line={line} above={lines[index - 1]} dated inAutomation={id} onClick={() => openInboxAutomationRun(task, id, { pane: "changes" })} />
        </li>)}
      </ul>}
  </PartCard>;
}

function FilesCard(props: PartProps) {
  const { automation } = props, { folderProjects: projects } = automation;
  // One for every project keeps its files in each apart, so there is no one count to give.
  return <PartCard {...props} part="files" count={projects.length === 0 ? 0 : projects.length === 1 ? <FileCount project={projects[0]!} automation={automation.id} /> : undefined} />;
}

function FileCount({ project, automation }: { project: string; automation: string }) {
  const { files } = useFolderFiles(project), folder = `${automationFolderPath(automation)}/`;
  return files?.filter((file) => file.name.startsWith(folder)).length;
}

function CodeCard(props: PartProps) {
  return <PartCard {...props} part="code" />;
}

/** The folded Overview: a button for each card, which brings the panel out at it. */
export function AutomationStrip({ peek, onOpen }: { peek: boolean; onOpen: (key: OverviewCardKey, event: MouseEvent<HTMLButtonElement>) => void }) {
  const { t } = useTranslation("automations");
  return <div data-inbox-right-strip-widgets>
    {AUTOMATION_PARTS.map((part) => {
      const label = t(`pane.${part}`);
      return <Button key={part} type="button" variant="quiet" size="icon" data-inbox-strip-card={`automation-${part}`} onClick={(event) => onOpen(`automation-${part}`, event)}
        aria-label={label} aria-expanded={peek} aria-controls="inbox-right-panel" tabIndex={peek ? -1 : undefined} {...inboxTip(label, "left")}><Icon name={AUTOMATION_PART_ICON[part]} /></Button>;
    })}
  </div>;
}
