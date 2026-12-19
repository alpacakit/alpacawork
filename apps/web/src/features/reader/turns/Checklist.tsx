import type { ReactNode } from "react";
import { checkListScopeOf, type CheckStatus, type ChecklistSummary, type TaskChecklistView } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import { Button, HEAD_MARK } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Tag } from "@/components/ui/tag";
import { openInboxCheckCatalog } from "@/features/inbox/state";
import { CheckRegistration } from "@/features/checks/CheckRegistration";
import { followingGlobal } from "@/features/checks/check-registration";
import { ChecklistOf, EMPTY_CHECKLIST, useChecklistRead } from "./turn-checks";
import { useTurnWords } from "./turn-words";

type Group = TaskChecklistView["groups"][number];
type Item = Group["items"][number];

/** An item's state in the colour the rest of the screen gives it: passed, sent back, still to check, set aside. */
export const CHECK_TONE = { ok: "text-done", ng: "text-(--sent-back)", unchecked: "text-ink", excluded: "text-muted" } as const satisfies Record<CheckStatus, string>;
/** Drawn as one family with the task states (done, to do): a ring, and what became of the check inside it. */
export const CHECK_MARK = { ok: "done", ng: "failed", unchecked: "todo", excluded: "setAside" } as const satisfies Record<CheckStatus, IconName>;
/** What is to be checked: everything but what was set aside. */
export const countChecks = (summary: ChecklistSummary) => summary.ok + summary.ng + summary.unchecked;
const ROW = "group/row flex w-full min-w-0 gap-2 text-left hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";
/**
 * A line of a list of checks (a Task's, or the list of checks to reuse), pressed whole to unfold: each part sits on the
 * first line of the words, so a line that unfolds to its whole text keeps its marks where they were; the padding centres
 * one line in the row's height.
 */
export const CHECK_LINE = `${ROW} items-start py-[calc((--spacing(8)-1lh)/2)] text-soft narrow:py-[calc((--spacing(11)-1lh)/2)]`;
/** Under a line of checks, what it holds when unfolded: a well, so it reads as this line's and ends before the next line starts. */
export const CHECK_WELL = "mb-2 flex flex-col gap-3 rounded-md px-3 py-2.5";

/**
 * The list of reusable checks, opened from a checklist heading: a gear at the heading's end, as the other headings open
 * what stands behind them (the coordinator's AI, the limits' order), named in its label and tooltip.
 */
export function CheckCatalogButton({ taskId, className }: { taskId: string; className?: string }) {
  const { t } = useTurnWords();
  const label = t("checkCatalog.open");
  return <Button type="button" variant="ghost" size="icon" data-check-catalog-open aria-label={label} title={label}
    onClick={() => openInboxCheckCatalog(taskId)}
    className={cn(HEAD_MARK, "text-muted hover:text-ink", className)}>
    <Icon name="settings" className="size-3.5" />
  </Button>;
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
/** What is left to do first: NG, then still to check, then passed, then set aside; otherwise in the order they were added. */
export const CHECK_RANK = { ng: 0, unchecked: 1, ok: 2, excluded: 3 } as const satisfies Record<CheckStatus, number>;
const left = (row: Shown) => row.status === "ng" || row.status === "unchecked";

export function checkFolders(list: TaskChecklistView, shown: (item: Item) => Shown | undefined) {
  return list.groups.map(group => ({ group, rows: group.items.flatMap(item => shown(item) ?? []).sort((a, b) => CHECK_RANK[a.status] - CHECK_RANK[b.status]) }))
    .filter(each => each.rows.length).sort((a, b) => Number(!a.rows.some(left)) - Number(!b.rows.some(left)));
}

/**
 * Where a check comes from, shown in every detail view: a reused check by its number opening the list at that check,
 * the project it is registered in, or what made this task's own; then the global check it follows, when it is another.
 */
export function CheckSourceMeta({ item, scope, t, labelClassName }: {
  item: Item; scope: { task: string; project: string } | null; t: TFunction<"reader">; labelClassName?: string;
}) {
  const { source } = item;
  const follows = source.kind === "catalog" && followingGlobal(source.project, source.check, source.global);
  return <>
    <dt className={cn("self-start", labelClassName)}>{t("turns.checklist.sourceLabel")}</dt>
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
                  className="relative cursor-pointer rounded-sm font-mono text-working tabular-nums underline underline-offset-2 hover:bg-hover narrow:after:absolute narrow:after:-inset-x-1 narrow:after:-inset-y-3.5 narrow:after:content-['']">{source.check}</button>
              : <span className="font-mono text-working tabular-nums">{source.check}</span>}
          </span>
          {(scope || source.project === null) && <CheckRegistration owner={source.project} current={scope?.project} />}
        </> : <>
          <span>{t({
            instruction: "turns.checklist.source.instruction",
            policy: "turns.checklist.source.policy",
            none: "turns.checklist.source.none",
            migration: "turns.checklist.source.migration",
          }[source.kind])}</span>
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
export function CheckOrigin({ source, className }: { source: Item["source"]; className?: string }) {
  const { t } = useTurnWords();
  const catalog = source.kind === "catalog";
  return <span data-check-origin={catalog ? "catalog" : "task"}
    className={cn("whitespace-nowrap", catalog ? "font-mono text-working tabular-nums" : "text-soft", className)}>
    <span aria-hidden>{catalog ? source.check : t("turns.checklist.taskOnly")}</span>
    <span className="sr-only">{catalog ? t("turns.checklist.source.catalog", { check: source.check }) : t("turns.checklist.made")}</span>
  </span>;
}

/** One part of an unfolded line: its name, then what it says. */
export function Part({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-1"><p className="m-0 text-soft">{label}</p>{children}</div>;
}
