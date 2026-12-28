import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { useProjectMarks } from "@/data/project-marks";
import { pathExists, type FileShelves } from "@/domain/task-files";
import { DocumentList } from "@/features/reader/files/DocumentList";
import { FolderFilter } from "@/features/reader/files/FolderFilter";
import { useFileShelves, useShelfSheet } from "@/features/reader/files/file-shelves";
import { AutomationScopeTile } from "./AutomationMark";
import { useAutomationFiles } from "./data";
import type { Automation } from "./shape";

/** Whether an automation's files are kept in more than one project, so that each is said with its own. */
export const filesApart = ({ project, folderProjects }: Automation) => project === null || folderProjects.length > 1;

/** The files an automation keeps in its folder, read as a task's are. One for every project keeps them in each project apart. */
export function FilesPane({ automation }: { automation: Automation }) {
  const { t } = useTranslation("automations");
  const { folderProjects: projects } = automation;
  const marks = useProjectMarks();
  if (!projects.length) return <Message tone="empty" size="line" title={t("files.none")} />;
  return <div data-automation-files className="flex flex-col gap-5">
    {projects.map(project => <section key={project}>
      {filesApart(automation) && <h3 className="m-0 mb-2 flex items-center gap-1.5 text-sm font-semibold text-ink">
        <AutomationScopeTile project={project} />
        <span className="min-w-0 wrap-anywhere">{marks.get(project)?.name ?? project}</span>
      </h3>}
      <ProjectFiles project={project} automation={automation.id} />
    </section>)}
  </div>;
}

function ProjectFiles({ project, automation }: { project: string; automation: string }) {
  const { t } = useTranslation("automations");
  const { files, folder, error, refetch } = useAutomationFiles(project, automation);
  const shelves = useFileShelves(files && { files });
  if (!shelves) return error ? <ReadFailure what={t("files.failed")} error={error} retry={() => void refetch()} /> : <PendingRegion pending shape="rows" />;
  if (!shelves.folder.length) return <Message tone="empty" size="line" title={t("files.none")} />;
  return <FolderSheet project={project} root={folder} shelves={shelves} />;
}

function FolderSheet({ project, root, shelves }: { project: string; root: string; shelves: FileShelves }) {
  const { t } = useTranslation("automations");
  const [picked, setPicked] = useState(root);
  // A folder whose last file is gone gives way to the whole.
  const sheet = useShelfSheet(shelves, pathExists(picked, shelves.folder.map(file => file.name)) ? picked : root, root);
  return <div className="flex flex-col gap-2">
    {sheet.top.length > 0 && <FolderFilter shelves={shelves} sheet={sheet} all={t("files.all")} onChange={setPicked} />}
    <DocumentList owner={project} files={sheet.inView} under={sheet.activeFolder} />
  </div>;
}
