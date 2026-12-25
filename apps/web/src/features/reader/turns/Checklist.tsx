import type { ReactNode } from "react";
import { checkListScopeOf, type CheckStatus, type ChecklistSummary, type TaskChecklistView } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { GearButton } from "@/components/ui/gear-button";
import { ReadFailure } from "@/components/ui/loadable";
import { Tag } from "@/components/ui/tag";
import { openInboxCheckCatalog } from "@/features/inbox/state";
import { CheckRegistration } from "@/features/checks/CheckRegistration";
import { followingGlobal } from "@/features/checks/check-registration";
import { ChecklistOf, EMPTY_CHECKLIST, useChecklistRead } from "./turn-checks";
import { useTurnWords } from "./turn-words";
import { CHECK_RANK } from "@/components/ui/check-look";

type Group = TaskChecklistView["groups"][number];
type Item = Group["items"][number];

/** What is to be checked: everything but what was set aside. */
export const countChecks = (summary: ChecklistSummary) => summary.ok + summary.ng + summary.unchecked;

/**
 * The list of reusable checks, opened from a checklist heading: a gear at the heading's end, as the other headings open
 * what stands behind them (the coordinator's AI, the limits' order), named in its label and tooltip.
 */
export function CheckCatalogButton({ taskId }: { taskId: string }) {
  const { t } = useTranslation("reader");
  return <GearButton data-check-catalog-open label={t("checkCatalog.open")} onClick={() => openInboxCheckCatalog(taskId)} />;
}

/** What reading the checklist shows: its list, the failure that kept it (a list read before may stand behind it), or the wait. */
const checklistFace = (read: ReturnType<typeof useChecklistRead>) =>
  read.data?.checklist ? "read" as const : read.errorUpdateCount ? "failed" as const : "wait" as const;

function ChecklistReadFailure({ read }: { read: ReturnType<typeof useChecklistRead> }) {
  const { t } = useTurnWords();
  return <ReadFailure className="my-2" error={read.error ?? undefined} what={t("turns.checklist.unread")}
    retry={() => read.refetch({ cancelRefetch: false })} />;
}

/** Provides the checklist at History's revision to turn check widgets and reports read failures inline. */
export function TaskChecklist({ taskId, last, emptyReady = false, children }: {
  taskId: string; last: string | undefined; emptyReady?: boolean; children?: ReactNode;
}) {
  // The reader already started this read. Mounting its checklist displays the same result, including a failure.
  const read = useChecklistRead(taskId, last, { retryOnMount: false });
  const face = checklistFace(read);
  const behind = last !== undefined && read.isError && read.data?.of !== last;
  const list = last === undefined
    ? (emptyReady ? EMPTY_CHECKLIST : undefined)
    : read.data?.checklist ?? (face === "wait" ? null : undefined);
  return <ChecklistOf.Provider value={list}>
    {last !== undefined && (face === "failed" || behind) && <ChecklistReadFailure read={read} />}
    {children}
  </ChecklistOf.Provider>;
}

/**
 * A check as a list draws it: in the state it is drawn with, as of `at` (the record a request ended with), or as it is
 * now without it.
 */
export type Shown = { item: Item; status: CheckStatus; at?: string };
const left = (row: Shown) => row.status === "ng" || row.status === "unchecked";

export function checkFolders(list: TaskChecklistView, shown: (item: Item) => Shown | undefined) {
  return list.groups.map(group => ({ group, rows: group.items.flatMap(item => shown(item) ?? []).sort((a, b) => CHECK_RANK[a.status] - CHECK_RANK[b.status]) }))
    .filter(each => each.rows.length).sort((a, b) => Number(!a.rows.some(left)) - Number(!b.rows.some(left)));
}

/**
 * Where a check comes from, shown in every detail view: a reused check by its number opening the list at that check,
 * the project it is registered in, or what made this task's own; then the global check it follows, when it is another.
 */
export function CheckSourceMeta({ item, scope, t }: {
  item: Item; scope: { task: string; project: string } | null; t: TFunction<"reader">;
}) {
  const { source } = item;
  const follows = source.kind === "catalog" && followingGlobal(source.project, source.check, source.global);
  return <>
    <dt className="self-start">{t("turns.checklist.sourceLabel")}</dt>
    <dd data-check-meta-source className="m-0 flex min-w-0 flex-col items-start gap-0.5 text-ink">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {source.kind === "catalog" ? <>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden={scope ? true : undefined}>{t("turns.checklist.source.registered")}</span>
            {scope
              ? <button type="button" data-check-source-btn aria-label={t("turns.checklist.source.catalog", { check: source.check })}
                  onClick={() => openInboxCheckCatalog(scope.task, {
                    check: source.check, path: item.path ?? undefined, scope: checkListScopeOf(source.project),
                  })}
                  className="touch-target cursor-pointer rounded-control font-mono text-working tabular-nums underline underline-offset-2 hover:bg-hover [--touch-room-x:--spacing(4)] [--touch-room-y:--spacing(4)]">{source.check}</button>
              : <span className="font-mono text-working tabular-nums">{source.check}</span>}
          </span>
          <CheckFolderTag path={item.path} />
          {(scope || source.project === null) && <CheckRegistration owner={source.project} current={scope?.project} />}
        </> : <>
          <span>{t({
            instruction: "turns.checklist.source.instruction",
            policy: "turns.checklist.source.policy",
            none: "turns.checklist.source.none",
            migration: "turns.checklist.source.migration",
          }[source.kind])}</span>
          <CheckFolderTag path={item.path} />
          {source.kind !== "none" && <Tag>{t("turns.checklist.taskOnlyBadge")}</Tag>}
        </>}
      </span>
      {follows && <span className="text-soft">{t("turns.checklist.follows", { check: follows })}</span>}
    </dd>
  </>;
}

/**
 * Where a check comes from at the head of its row: a reused check by its number in the list of checks, or a check made
 * only for this task. The visible word stays short; a screen reader hears the full meaning.
 */
export function CheckOrigin({ source }: { source: Item["source"] }) {
  const { t } = useTurnWords();
  const catalog = source.kind === "catalog";
  return <span data-check-origin={catalog ? "catalog" : "task"}
    className={cn("whitespace-nowrap", catalog ? "font-mono text-working tabular-nums" : "text-soft")}>
    <span aria-hidden>{catalog ? source.check : t("turns.checklist.taskOnly")}</span>
    <span className="sr-only">{catalog ? t("turns.checklist.source.catalog", { check: source.check }) : t("turns.checklist.made")}</span>
  </span>;
}

/**
 * The folder a check belongs to, said the same way beside a check wherever its folder is not already the heading over it.
 */
export function CheckFolderTag({ path, className }: { path: string | null | undefined; className?: string }) {
  return path && <Tag data-check-folder-tag title={path} className={cn("max-w-32 min-w-0", className)}><span className="min-w-0 truncate">{path}</span></Tag>;
}

/** One part of an unfolded line: its name, then what it says. */
export function Part({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-1"><p className="m-0 text-soft">{label}</p>{children}</div>;
}
