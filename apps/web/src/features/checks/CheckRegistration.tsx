import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { ProjectTile } from "@/components/ui/project-tile";
import { useProjects } from "@/data/queries";
import { cn } from "@/lib/utils";

/** A check's registration, labelled relative to the current project. */
export function CheckRegistration({ owner, current, className }: { owner: string | null; current?: string; className?: string }) {
  const { t } = useTranslation("reader");
  const projects = useProjects();
  const project = projects.find(each => each.id === owner);
  const name = project?.title ?? owner;
  const parent = projects.find(each => each.id === current)?.parentId;
  const title = name && projects.some(each => each.id !== owner && each.title === name) ? `${name} (${owner})` : name;
  const label = owner === null ? t("checkCatalog.scopeGlobal")
    : owner === current ? title
    : owner === parent ? t("checkCatalog.scopeParent", { project: title })
    : t("checkCatalog.scopeAncestor", { project: title });
  return <span data-check-registration className={cn("inline-flex min-w-0 items-center gap-1.5 text-muted", className)}>
    {owner === null ? <Icon name="globe" aria-hidden="true" className="size-4 flex-none" />
      : project && <ProjectTile name={project.title} color={project.color} size={16} />}
    <span className="min-w-0 wrap-anywhere">{label}</span>
  </span>;
}
