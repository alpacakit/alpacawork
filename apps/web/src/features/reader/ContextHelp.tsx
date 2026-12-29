import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { HelpTip } from "@/components/ui/tip";

/**
 * The mark that says what context is for and who receives it. A task's page and the project settings that choose the
 * fields of its tasks' context open the same words; a project's own context (its summary) has its own.
 */
export function ContextHelp({ isProject = false, align }: { isProject?: boolean; align?: ComponentProps<typeof HelpTip>["align"] }) {
  const { t } = useTranslation("reader");
  return <HelpTip label={t("overview.contextHelpLabel")} trigger={{ "data-context-help": true }} align={align} className="w-80">
    <ContextHelpBody isProject={isProject} />
  </HelpTip>;
}

/**
 * Structured explanation of what context is for and when it is passed to AIs, laid out with a short lead sentence and
 * a bullet list so its purpose and each recipient can be scanned without reading a block of prose.
 */
function ContextHelpBody({ isProject }: { isProject: boolean }) {
  const { t } = useTranslation("reader");
  const lead = isProject ? t("overview.projectContextHelpLead") : t("overview.contextHelpLead");
  const items = isProject
    ? [
      { title: t("overview.projectContextHelpWhatTitle"), body: t("overview.projectContextHelpWhatBody") },
      { title: t("overview.projectContextHelpWhoTitle"), body: t("overview.projectContextHelpWhoBody") },
      { title: t("overview.projectContextHelpWhenTitle"), body: t("overview.projectContextHelpWhenBody") },
    ]
    : [
      { title: t("overview.contextHelpOwnerTitle"), body: t("overview.contextHelpOwnerBody") },
      { title: t("overview.contextHelpOthersTitle"), body: t("overview.contextHelpOthersBody") },
    ];
  return <div className="flex flex-col gap-2">
    <p className="m-0 font-medium text-muted">{t("overview.contextHelpLabel")}</p>
    <p className="m-0">{lead}</p>
    <ul className="m-0 grid list-disc gap-2 ps-4">
      {items.map(item => <li key={item.title}>
        <span className="block font-semibold">{item.title}</span>
        <span className="block pt-0.5 text-muted">{item.body}</span>
      </li>)}
    </ul>
    {!isProject && <p className="m-0 border-t border-line pt-2 text-muted">{t("overview.contextHelpUserNote")}</p>}
  </div>;
}
