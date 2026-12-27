import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { automationFolderPath } from "@alpacawork/contract/automation-program";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Seg } from "@/components/ui/tabs";
import { useProjectMarks } from "@/data/project-marks";
import { useFolderFiles } from "@/data/queries";
import { baseName, listFolder, newestFirst } from "@/domain/task-files";
import { DocumentList } from "@/features/reader/files/DocumentList";
import { AutomationScopeTile } from "./AutomationMark";
import type { Automation } from "./shape";

/** The files an automation keeps in its folder, read as a task's are. One for every project keeps them in each project apart. */
export function FilesPane({ automation }: { automation: Automation }) {
  const { t } = useTranslation("automations");
  const { folderProjects: projects } = automation;
  const marks = useProjectMarks();
  if (!projects.length) return <Message tone="empty" icon="file" title={t("files.none")} />;
  const named = automation.project === null || projects.length > 1;
  return <div data-automation-files className="flex flex-col gap-5">
    {projects.map(project => <section key={project}>
      {named && <h3 className="m-0 mb-2 flex items-center gap-1.5 text-sm font-semibold text-ink">
        <AutomationScopeTile project={project} />
        <span className="min-w-0 wrap-anywhere">{marks.get(project)?.name ?? project}</span>
      </h3>}
      <ProjectFiles project={project} folder={`${automationFolderPath(automation.id)}/`} />
    </section>)}
  </div>;
}

function ProjectFiles({ project, folder }: { project: string; folder: string }) {
  const { t } = useTranslation("automations");
  const { files: held, error, refetch } = useFolderFiles(project);
  const files = useMemo(() => held?.filter(file => file.name.startsWith(folder)).sort(newestFirst), [held, folder]);
  const [picked, setPicked] = useState(folder);
  if (!files) return error ? <ReadFailure what={t("files.failed")} error={error} retry={() => void refetch()} /> : <PendingRegion pending shape="rows" />;
  if (!files.length) return <Message tone="empty" icon="file" title={t("files.none")} />;
  const { folders } = listFolder(folder, files);
  const shown = folders.some(({ path }) => path === picked) ? picked : folder;
  return <div className="flex flex-col gap-2">
    {folders.length > 0 && <Seg label={t("reader:files.path")} value={shown} onChange={setPicked}
      items={[[folder, t("files.all"), files.length], ...folders.map(({ path, count }): [string, string, number] => [path, baseName(path), count])]} />}
    <DocumentList owner={project} files={files.filter(file => file.name.startsWith(shown))} under={shown} />
  </div>;
}
