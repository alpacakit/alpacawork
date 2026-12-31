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

/** The project a project is in: the top, or one of `projects`. */
export function ParentProjectSelect({ projects, ...props }: ComponentProps<typeof NativeSelect> & { projects: WorkspaceInfo["projects"] }) {
  const { t } = useTranslation("panels");
  return <NativeSelect variant="field" {...props}>
    <option value={TOP}>{t("project.parentTop")}</option>
    <ProjectOptions projects={projects} />
  </NativeSelect>;
}
