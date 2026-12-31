import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { NativeSelect } from "@/components/ui/native-select";
import type { WorkspaceInfo } from "@/data/types";

/** The listed projects as a select's options: each by its title and ID, under the project it is in. */
export function ProjectOptions({ projects }: { projects: WorkspaceInfo["projects"] }) {
  const { t } = useTranslation("panels");
  return projects.map(({ id, title, depth }) => <option key={id} value={id}>{"\u00a0\u00a0".repeat(depth)}{t("project.named", { title, id })}</option>);
}

/** The parent of a project at the top, as a select and a write name it. */
export const TOP = "none";

/** Whether `parent` can no longer be chosen: it left the projects offered (archived, say) after it was picked. */
export const parentGone = (parent: string, projects: WorkspaceInfo["projects"]) => parent !== TOP && !projects.some(({ id }) => id === parent);

/** The project a project is in: the top, or one of `projects`. One no longer offered stays shown, by its ID, until another is picked. */
export function ParentProjectSelect({ projects, value, ...props }: Omit<ComponentProps<typeof NativeSelect>, "value"> & { value: string; projects: WorkspaceInfo["projects"] }) {
  const { t } = useTranslation("panels");
  return <NativeSelect variant="field" value={value} {...props}>
    {parentGone(value, projects) && <option value={value} disabled hidden>{value}</option>}
    <option value={TOP}>{t("project.parentTop")}</option>
    <ProjectOptions projects={projects} />
  </NativeSelect>;
}
