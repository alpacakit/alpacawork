import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { isDefaultField } from "@alpacawork/contract";
import type { TaskDetail } from "@/data/types";
import { GearButton } from "@/components/ui/gear-button";
import { Message } from "@/components/ui/message";
import { PendingRegion } from "@/components/ui/loadable";
import { HelpTip } from "@/components/ui/tip";
import { dayClock } from "@/domain/day-clock";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { useDialogStore } from "@/state/dialog-store";
import { useFieldCatalog } from "@/data/fields";
import { usePolicies } from "@/data/policies";
import { shownContextParts } from "@/domain/field-display";
import { MarkdownBody } from "./MarkdownBody";

type DatedTask = Pick<TaskDetail, "createdAt" | "updatedAt" | "kind">;
export type ContextTask = DatedTask & Pick<TaskDetail, "id" | "title" | "files" | "values">;

/**
 * The Task's context: its values as its launches carry them (contract renderContext, the server's text, with shipped
 * field titles in the reader's language: domain/field-display), drawn as
 * Markdown on the reader's Context page, opened from the entry under the title. They stand nowhere beside the
 * reports. Its agents write the values (CLI); the page only reads them. A project's own policy, which its launches carry
 * under its summary, stands under its values.
 */
export function TaskAbout({ task, onFollow }: { task: ContextTask; onFollow: (id: string) => void }) {
  const { t } = useTranslation("reader");
  // The shipped definitions already contain everything their values need for display.
  const needsCatalog = task.values.fields.some(id => task.values.values[id] !== undefined && !isDefaultField(id));
  const { catalog, query } = useFieldCatalog(needsCatalog);
  const isProject = task.kind === "project";
  const { query: policies, policyOf } = usePolicies(task.id, isProject);
  const pending = needsCatalog && query.isLoading || isProject && policies.isLoading;
  const [goal, values] = pending ? ["", ""] : shownContextParts(task.values, catalog);
  const policy = isProject && policyOf(task.id)?.text;
  const rest = policy ? [values, `## ${t("panels:project.policy")}`, policy].filter(Boolean).join("\n\n") : values;
  const markdownTask = useMemo(
    () => ({ id: task.id, title: task.title, files: task.files }),
    [task.id, task.title, task.files],
  );
  return <div data-task-about className="pb-6" dir="auto">
    <TaskDates task={task} />
    {/* Its own box, so what comes first is first here and starts level with the dates, which it wraps around. */}
    <div data-task-context aria-busy={pending} className={isProject ? "narrow:[word-break:auto-phrase]" : undefined}>
      {pending ? <PendingRegion pending shape="text" />
        : goal || rest ? <>{goal && <MarkdownBody text={goal} task={markdownTask} onFollow={onFollow} />}{rest && <div className="not-first:[&>[data-markdown-body]>:first-child]:mt-type-section"><MarkdownBody text={rest} task={markdownTask} onFollow={onFollow} /></div>}</>
        : <Message tone="empty" size="line" className="mt-type-section first:mt-0" title={t("overview.empty")} />}
    </div>
  </div>;
}

/** A project's context holds its policy, which its settings change. A task's has nothing to set. */
export function ContextSettings({ task, className }: { task: Pick<TaskDetail, "id" | "kind">; className?: string }) {
  const { t } = useTranslation("changes");
  if (task.kind !== "project") return null;
  return <GearButton data-context-settings className={className} label={t("detail.openProjectSettings")} onClick={() => useDialogStore.getState().openProject(task.id)} />;
}

/**
 * When the task began and when its record last moved (its first and latest log entries), as every timeline says a time.
 * Until a later time can be told from its creation there is one time to say. It stands at the end of the page's first
 * line with the help mark that says when the context is passed on (a project's context has its own wording): seen on
 * opening. A project on a phone gives the times their own line so its summary can use the full width. The mark stays
 * when there is no time to tell. Only a fact's heading or the empty note stands beside it: a body may open with code, a table or a picture,
 * so it starts below.
 */
function TaskDates({ task }: { task: ContextTask }) {
  const { t } = useTranslation("reader");
  const { t: people, i18n } = useTranslation("people");
  const now = useNow();
  const when = (at: string | null | undefined) => at ? dayClock(Date.parse(at), now, people, i18n.language) : "";
  const created = when(task.createdAt);
  const updated = when(task.updatedAt);
  const moved = updated && updated !== created;
  // The head above covers what reaches past it, so the help mark's reach lies 3px lower.
  return <p data-task-dates className={cn("float-end mt-0 mb-1 ms-4 flex items-center gap-1 pt-0.5 text-xs text-muted tabular-nums pointer-coarse:[--touch-shift:--spacing(0.75)]",
    task.kind === "project" && "narrow:float-none narrow:ms-0 narrow:mb-2 narrow:flex-wrap narrow:justify-end")}>
    {created && <time data-task-created dateTime={task.createdAt!}>{t("overview.createdAt", { time: created })}</time>}
    {created && moved && " · "}
    {moved && <time data-task-updated dateTime={task.updatedAt}>{t("overview.updatedAt", { time: updated })}</time>}
    <HelpTip label={t("overview.contextHelpLabel")} trigger={{ "data-context-help": true }} className="w-80">
      <ContextHelpBody isProject={task.kind === "project"} />
    </HelpTip>
    <ContextSettings task={task} />
  </p>;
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
