import { useTranslation } from "react-i18next";
import type { ProjectShelfDTO } from "@alpacawork/contract/control";
import { useReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { ProjectTile } from "@/components/ui/project-tile";
import { SettingLinkRow } from "@/components/settings/SettingLinkRow";
import { SettingSection } from "@/components/settings/SettingSection";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SettingReadFailure } from "@/components/settings/SettingReadFailure";
import { useProjects } from "@/data/queries";
import { useArchiveCatalog } from "@/features/archive/use-archive-catalog";
import { useDialogStore } from "@/state/dialog-store";

type Archived = ProjectShelfDTO["projects"][number];

/**
 * Every project, each a row (its name, then its summary on one line) that opens its settings: the listed ones as the index has them (under the project they
 * are in), then the archived ones as serve lists them (`project/shelf`), under a heading of their own. A project archived on its
 * own inside another archived one sits under the one serve names to restore first (`shelf.restoreTarget`). A project
 * only hidden by an archived one above it is no row: it comes back with that one. Restoring is the project's settings'.
 */
export function ProjectsSettingsTab() {
  const { t } = useTranslation("panels");
  const projects = useProjects();
  const { shelf } = useArchiveCatalog();
  const shelfFailure = useReadFailure(shelf);
  const archived = archivedRows(shelf.data?.projects ?? []);
  const unread = shelf.data === undefined && !shelfFailure.failed;
  return <div data-projects-tab>
    {(projects.length > 0 || !archived.length) && <SettingSection id="projects-listed" title={t("settings.tabs.projects")}>
      {projects.length > 0 ? <ul className={GROUP} data-projects-list>
        {projects.map((project) => <ProjectRow key={project.id} id={project.id} title={project.title} summary={project.summary} color={project.color} depth={project.depth} />)}
      </ul> : unread ? <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={2} /></SettingPlaceholder>
        : !shelfFailure.failed && <div data-projects-empty className="row-inset py-3"><Message tone="empty" title={t("archive.list.empty")} /></div>}
    </SettingSection>}
    {/* The archived ones (most often none) come in after the listed with nothing in their place meanwhile: a placeholder
        there would most often only go away again. */}
    {(archived.length > 0 || shelf.data === undefined && shelfFailure.failed) && <SettingSection id="projects-archived" title={t("archive.list.heading")}>
      {archived.length > 0 ? <ul className={GROUP} data-archived-list>
        {archived.map(({ project, inside }) => <ProjectRow key={project.id} id={project.id} title={project.title} color={project.color} depth={inside ? 1 : 0} />)}
      </ul> : <SettingReadFailure what={t("archive.list.loadError")} error={shelfFailure.error} retry={shelfFailure.retry} />}
    </SettingSection>}
  </div>;
}

/** One group's rows, parted as its list's are. */
const GROUP = "row-lines m-0 flex list-none flex-col p-0";

/** The archived projects in order: each one restorable now, with those archived inside it right under it. */
function archivedRows(projects: Archived[]): { project: Archived; inside: boolean }[] {
  const archived = projects.filter((project) => project.lifecycle === "archived");
  const own = (project: Archived) => project.shelf.restoreTarget === null || project.shelf.restoreTarget.id === project.id;
  const rows = archived.filter(own).flatMap((project) => [{ project, inside: false },
    ...archived.filter((each) => !own(each) && each.shelf.restoreTarget?.id === project.id).map((each) => ({ project: each, inside: true }))]);
  const placed = new Set(rows.map(({ project }) => project.id));
  return [...rows, ...archived.filter((project) => !placed.has(project.id)).map((project) => ({ project, inside: true }))];
}

function ProjectRow({ id, title, summary, color, depth }: { id: string; title: string; summary?: string; color: string; depth: number }) {
  const openProject = useDialogStore((state) => state.openProject);
  return <li data-project-row={id}>
    <SettingLinkRow onClick={() => openProject(id)}>
      {/* A project inside another stands in from the list's edge by its depth. */}
      <span className="flex min-w-0 items-center gap-3" style={depth ? { paddingInlineStart: `${depth * 1.5}rem` } : undefined}>
        <ProjectTile name={title} color={color} size={24} />
        <span className="min-w-0">
          <span dir="auto" className="[overflow-wrap:anywhere]">{title}</span>
          <span className="ml-2 text-sm text-soft tabular-nums">{id}</span>
          {summary && <span dir="auto" title={summary} data-project-summary className="mt-type-close block truncate text-sm text-muted">{summary}</span>}
        </span>
      </span>
    </SettingLinkRow>
  </li>;
}
