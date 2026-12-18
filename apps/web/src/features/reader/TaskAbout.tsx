import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { isDefaultField } from "@alpacawork/contract";
import type { Task, TaskDetail } from "@/data/types";
import { Message } from "@/components/ui/message";
import { PendingRegion } from "@/components/ui/loadable";
import { HelpTip } from "@/components/ui/tip";
import { dayClock } from "@/domain/day-clock";
import { useNow } from "@/state/clock";
import { useFieldCatalog } from "@/data/fields";
import { shownContextParts } from "@/domain/field-display";
import { MarkdownBody } from "./MarkdownBody";

/**
 * The Task's context: its values as its launches carry them (contract renderContext, the server's text, with shipped
 * field titles in the reader's language: domain/field-display), drawn as
 * Markdown on the reader's Context page, opened from the entry under the title. They stand nowhere beside the
 * reports. Its agents write the values (CLI); the page only reads them.
 */
export function TaskAbout({ task, onFollow }: { task: TaskDetail; onFollow: (id: string) => void }) {
  const { t } = useTranslation("reader");
  // The shipped definitions already contain everything their values need for display.
  const needsCatalog = task.values.fields.some(id => task.values.values[id] !== undefined && !isDefaultField(id));
  const { catalog, query } = useFieldCatalog(needsCatalog);
  const pending = needsCatalog && query.isLoading;
  const [goal, rest] = pending ? ["", ""] : shownContextParts(task.values, catalog);
  const markdownTask = useMemo(
    () => ({ id: task.id, title: task.title, files: task.files }),
    [task.id, task.title, task.files],
  );
  return <div data-task-about className="pb-6" dir="auto">
    <TaskDates task={task} />
    {/* Its own box, so what comes first is first here and starts level with the dates, which it wraps around. */}
    <div data-task-context aria-busy={pending}>
      {pending ? <PendingRegion pending shape="text" />
        : goal || rest ? <>{goal && <MarkdownBody text={goal} task={markdownTask} onFollow={onFollow} />}{rest && <div className="not-first:[&>[data-markdown-body]>:first-child]:mt-type-section"><MarkdownBody text={rest} task={markdownTask} onFollow={onFollow} /></div>}</>
        : <Message tone="empty" size="line" className="mt-type-section first:mt-0" title={t("overview.empty")} />}
    </div>
  </div>;
}

/**
 * When the task began and when its record last moved (its first and latest log entries), as every timeline says a time.
 * Until a later time can be told from its creation there is one time to say. It stands at the end of the page's first
 * line with the help mark that says when the context is passed on (a project's context has its own wording): seen on
 * opening, on any width, without pushing the goal down or being read before it. The mark stays when there is no time
 * to tell. Only a fact's heading or the empty note stands beside it: a body may open with code, a table or a picture,
 * so it starts below.
 */
function TaskDates({ task }: { task: Task }) {
  const { t } = useTranslation("reader");
  const { t: people, i18n } = useTranslation("people");
  const now = useNow();
  const when = (at: string | null | undefined) => at ? dayClock(Date.parse(at), now, people, i18n.language) : "";
  const created = when(task.createdAt);
  const updated = when(task.updatedAt);
  const moved = updated && updated !== created;
  return <p data-task-dates className="float-end mt-0 mb-1 ms-4 flex items-center gap-1 pt-0.75 text-xs text-muted tabular-nums">
    {created && <time data-task-created dateTime={task.createdAt!}>{t("overview.createdAt", { time: created })}</time>}
    {created && moved && " · "}
    {moved && <time data-task-updated dateTime={task.updatedAt}>{t("overview.updatedAt", { time: updated })}</time>}
    <HelpTip label={t("overview.contextHelpLabel")} trigger={{ "data-context-help": true }} className="w-72">
      <ContextHelpBody isProject={task.kind === "project"} />
    </HelpTip>
  </p>;
}

/**
 * Structured explanation of when the context is passed to AIs, laid out as a short bullet list so each recipient or
 * rule can be scanned without reading a block of prose.
 */
function ContextHelpBody({ isProject }: { isProject: boolean }) {
  const { t } = useTranslation("reader");
  if (isProject) {
    return <>
      <p className="m-0 mb-2 font-medium text-muted">{t("overview.contextHelpLabel")}</p>
      <ul className="m-0 grid list-disc gap-2 ps-3.5">
        <li>
          <span className="block font-medium">{t("overview.projectContextHelpWhatTitle")}</span>
          <span className="mt-0.5 block">{t("overview.projectContextHelpWhatBody")}</span>
        </li>
        <li>
          <span className="block font-medium">{t("overview.projectContextHelpWhoTitle")}</span>
          <span className="mt-0.5 block">{t("overview.projectContextHelpWhoBody")}</span>
        </li>
        <li>
          <span className="block font-medium">{t("overview.projectContextHelpWhenTitle")}</span>
          <span className="mt-0.5 block">{t("overview.projectContextHelpWhenBody")}</span>
        </li>
      </ul>
    </>;
  }
  return <>
    <p className="m-0 mb-2 font-medium text-muted">{t("overview.contextHelpLabel")}</p>
    <ul className="m-0 grid list-disc gap-2 ps-3.5">
      <li>
        <span className="block font-medium">{t("overview.contextHelpOwnerTitle")}</span>
        <span className="mt-0.5 block">{t("overview.contextHelpOwnerBody")}</span>
      </li>
      <li>
        <span className="block font-medium">{t("overview.contextHelpOthersTitle")}</span>
        <span className="mt-0.5 block">{t("overview.contextHelpOthersBody")}</span>
      </li>
    </ul>
    <p className="m-0 mt-2 border-t border-rule pt-2 text-muted">{t("overview.contextHelpUserNote")}</p>
  </>;
}
