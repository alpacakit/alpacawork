import { OpenedPlace } from "@/components/ui/opened-place";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/ui/copy-button";
import { FieldHint } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Loadable, ReadFailure } from "@/components/ui/loadable";
import { ProjectTile } from "@/components/ui/project-tile";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useProjects, useWorkspaceInfo } from "@/data/queries";
import { watchNewWriteConfirmation } from "@/data/write-intent";
import { projectArchiveIntentKey } from "@/features/archive/archive-operations";
import { useArchiveCatalog } from "@/features/archive/use-archive-catalog";
import { afterSave } from "@/features/forms/drafts";
import { textClip } from "@/lib/clipboard";
import { useDialogStore, type ProjectDialogTarget, type ProjectTab } from "@/state/dialog-store";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ModelSettings } from "./ModelSettings";
import { CreateProject } from "./CreateProject";
import { ProjectSettings } from "./ProjectSettings";
import { SettingsDraftNavigation, useSettingsLeave } from "./settings-leave";
import { SETTING_HEADING } from "@/components/settings/SettingSection";
import { cn } from "@/lib/utils";
import { SettingsBar, SettingsBody, SettingsFooter } from "./SettingsFrame";
import type { Project } from "./use-project-save";

/**
 * A project's settings, the one place it is made and changed in (the header's project menu): Create project when no
 * `project` is given, else that project's settings.
 */
export function ProjectDialog() {
  const opening = useDialogStore(state => state.dialog);
  if (opening?.kind !== "project") return null;
  return opening.project === undefined
    ? <CreateProject key={opening.request} />
    : <SettingsDraftNavigation kind="project" key={`${opening.project}:${opening.request}`}>
        <EditProject id={opening.project} focus={opening.focus} />
      </SettingsDraftNavigation>;
}

const PROJECT_TABS = ["basic", "models", "notifications", "behavior"] as const satisfies readonly ProjectTab[];

/**
 * One project's settings in four tabs; each project is a draft of its own, read afresh. Basic, Notifications and
 * Behavior are one draft with one save; Models is the workspace's model table held to this project, with its own
 * save, so a move between it and the others asks before unsaved changes are left.
 */
function EditProject({ id, focus }: { id: string; focus?: ProjectDialogTarget["focus"] }) {
  const { t, i18n } = useTranslation("panels");
  const projects = useProjects();
  const root = useWorkspaceInfo(info => info.root);
  const navigation = useSettingsLeave()!;
  const [tab, setTab] = useState<ProjectTab>("basic");
  // The tab on screen: the one before stays, with its save row, until Models is read (OpenedPlace).
  const [shown, setShown] = useState(tab);
  const show = (next: ProjectTab) => { if (next !== tab) navigation.leave(() => setTab(next), next); };
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [modelActions, setModelActions] = useState<HTMLDivElement | null>(null);
  const [modelsSaved, setModelsSaved] = useState(false);
  const project = projects.find((each) => each.id === id);
  const parent = project && projects.find((each) => each.id === project.parentId);
  // Archived, the dialog is done: it goes back to what it was opened from (Settings' Projects, the project now marked
  // there), or closes when it was opened on its own.
  const leave = useDialogStore((state) => state.back);
  const completion = useRef<ReturnType<typeof watchNewWriteConfirmation> | undefined>(undefined);
  useEffect(() => {
    const followed = watchNewWriteConfirmation(projectArchiveIntentKey(root, id), afterSave(leave));
    completion.current = followed;
    return () => { followed.stop(); completion.current = undefined; };
  }, [root, id, leave]);
  const onArchived = () => completion.current?.check();
  // A project not listed is looked up among the archived ones: its settings come back once it is restored.
  if (!project) return <ShelvedProject id={id} />;
  return <Tabs value={tab} activationMode="manual" className="min-h-0 flex-1" onValueChange={value => show(value as ProjectTab)}>
    <SettingsBar>
      <TabsList key={i18n.resolvedLanguage} aria-label={t("project.settingsTitle")} className="min-w-0 flex-auto gap-0.5 border-b-0 py-1">
        {PROJECT_TABS.map(value => <TabsTrigger key={value} value={value}>{t(`project.tabs.${value}`)}</TabsTrigger>)}
      </TabsList>
    </SettingsBar>
    {/* The words to ask an agent are about the Basic tab's fields; like Settings' tabs, a tab without its own shows none. */}
    <SettingsBody heading={<ProjectHeading project={project} within={parent?.title} />} examples={shown === "basic"}>
      <ProjectSettings key={project.id} project={project} projects={projects} actions={actions} tab={shown} onTab={show} focus={focus} onArchived={onArchived} />
      <OpenedPlace id={tab} within={project.id} onShown={() => setShown(tab)}>
        {tab === "models" && <TabsContent value="models" forceMount>
          <FieldHint className="mt-0 mb-6 [word-break:auto-phrase]">{t("models.projectLead")}</FieldHint>
          <ModelSettings project={project.id} actions={modelActions} saved={modelsSaved} onSaved={setModelsSaved} />
        </TabsContent>}
      </OpenedPlace>
    </SettingsBody>
    {shown === "models" ? <SettingsFooter ref={setModelActions} data-settings-foot /> : <SettingsFooter ref={setActions} />}
  </Tabs>;
}

function ProjectLayout({ project, children }: { project?: Pick<Project, "id" | "title" | "color">; children: ReactNode }) {
  return <>
    <SettingsBar />
    <SettingsBody heading={project && <ProjectHeading project={project} />}>{children}</SettingsBody>
  </>;
}

/**
 * An archived project, as serve lists it (`project/shelf`): its name, then that it is archived and what brings it back,
 * laid out as the settings of a listed one end with Archive project (heading, what it does, its button). Restored, it
 * is listed again and the dialog shows its settings. One archived inside another names the one to restore first; one
 * inside a deleted project offers nothing.
 */
function ShelvedProject({ id }: { id: string }) {
  const { t } = useTranslation("panels");
  const { shelf, onRestore, restoring, restoreFailure, restoreDisabled } = useArchiveCatalog();
  const shelved = shelf.data?.projects.find((each) => each.id === id && each.lifecycle === "archived");
  return <ProjectLayout project={shelved}>
      <Loadable query={shelf} skeleton={<RegionSkeleton shape="text" />} empty={null}>
        {() => {
          if (!shelved) return <FieldHint role="status">{t("project.gone")}</FieldHint>;
          const target = shelved.shelf.restoreTarget, own = target?.id === shelved.id;
          if (target === null) return <FieldHint role="status" className="mt-0">{t("archive.list.insideDeleted")}</FieldHint>;
          return <section data-project-restore>
            <h3 className={cn("m-0", SETTING_HEADING)}>{t("archive.restore.title")}</h3>
            <FieldHint className="[word-break:auto-phrase]">{own ? t("archive.restore.note") : t("archive.list.inside", { title: target.title })}</FieldHint>
            {own && <Button variant="outline" disabled={restoreDisabled || !!restoring} onClick={() => onRestore(target)}>
              {restoring === target.id ? t("archive.list.restoring") : t("archive.list.restore")}</Button>}
            {restoreFailure && restoreFailure.id === target.id && <ReadFailure error={restoreFailure.error} className="mt-2" />}
          </section>;
        }}
      </Loadable>
  </ProjectLayout>;
}

/** The page's title: the project's tile, its name and its ID with a copy mark, then the project it is in (`within`). */
function ProjectHeading({ project, within }: { project: Pick<Project, "id" | "title" | "color">; within?: string }) {
  const { t } = useTranslation("panels");
  return <span className="grid grid-cols-[auto_minmax(0,1fr)_fit-content(50%)] items-center gap-x-2 narrow:grid-cols-[auto_minmax(0,1fr)]" data-project-heading>
    <ProjectTile name={project.title} color={project.color} size={28} />
    <span className="flex min-w-0 items-center gap-2">
      <span dir="auto" className="min-w-0 cap-truncate">{project.title}</span>
      <span className="flex-none text-md font-normal text-soft tabular-nums cap-box">{project.id}</span>
      <CopyButton clip={() => textClip(project.id)} label={t("project.copyId", { id: project.id })} className="flex-none" />
    </span>
    {within && <span className="truncate text-sm font-normal text-muted narrow:col-start-2">{t("project.within", { title: within })}</span>}
  </span>;
}
