import type { HistoryEntry, HistoryRestoreInput, HistoryRestorePlan } from "@alpacawork/contract";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogCloseButton, DialogTitle, Drawer, DrawerContent } from "@/components/ui/dialog";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { errorText } from "@/data/client";
import { useProjects, useWriteDisabled } from "@/data/queries";
import { formatLogTime } from "@/domain/time";
import { automationRunAddress } from "@/domain/viewer-target";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { useRestoreApply, useRestorePlan } from "./data";
import { fieldLabel, formatDiffValue, kindLabel } from "./format";
import { isRestoreConflict } from "./grouping";
import { openChangeHistoryDetailTab } from "./open";

type PlanItem = HistoryRestorePlan["items"][number];

export function RestoreDrawer({
  request,
  anchorEntry,
  onClose,
  onRestored,
}: {
  request: HistoryRestoreInput | null;
  anchorEntry: HistoryEntry | null;
  onClose: () => void;
  onRestored: (restoredSeqs: number[]) => void;
}) {
  const { t, i18n } = useTranslation("changes");
  const open = request !== null;
  const planQuery = useRestorePlan(request);
  const apply = useRestoreApply();
  const writeDisabled = useWriteDisabled();
  const projects = useProjects();
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.title])),
    [projects],
  );

  const [selectedSeqs, setSelectedSeqs] = useState<Set<number>>(() => new Set());
  const [minorOpen, setMinorOpen] = useState(false);
  const [conflictNotice, setConflictNotice] = useState(false);

  const plan = planQuery.data;

  // Reset selections whenever a fresh restore plan (new token) arrives.
  useEffect(() => {
    if (!plan) return;
    setSelectedSeqs(
      new Set(
        plan.items
          .filter((item) => item.status === "ready" && item.selected)
          .map((item) => item.entry.seq),
      ),
    );
  }, [plan?.token]);

  // Reset transient notices when opening a different request.
  useEffect(() => {
    setConflictNotice(false);
    setMinorOpen(false);
    apply.reset();
  }, [request?.seq, request?.mode]);

  if (!open || !request) return null;

  const mainItems = (plan?.items ?? []).filter((item) => !item.entry.minor);
  const minorItems = (plan?.items ?? []).filter((item) => item.entry.minor);
  const selectableItems = (plan?.items ?? []).filter((item) => item.status === "ready");
  const chosenItems = selectableItems.filter((item) => selectedSeqs.has(item.entry.seq));
  const selectedMinorCount = minorItems.filter(
    (item) => item.status === "ready" && selectedSeqs.has(item.entry.seq),
  ).length;

  const openAutomation = (entry: HistoryEntry) => {
    onClose();
    openChangeHistoryDetailTab(automationRunAddress(entry.target.id), entry.title);
  };

  const toggleItem = (seq: number) => {
    setSelectedSeqs((current) => {
      const next = new Set(current);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });
  };

  const submitRestore = () => {
    if (!plan || chosenItems.length === 0 || writeDisabled || apply.isPending) return;
    setConflictNotice(false);
    apply.mutate(
      {
        seq: plan.request.seq,
        mode: plan.request.mode,
        token: plan.token,
        items: chosenItems.map((item) => ({ seq: item.entry.seq, expected: item.expected })),
      },
      {
        onSuccess: (result) => {
          notify.success(t("restore.done", { count: result.restored.length }));
          onRestored(result.restored);
          onClose();
        },
        onError: (error) => {
          if (isRestoreConflict(error)) {
            setConflictNotice(true);
            void planQuery.refetch();
          }
        },
      },
    );
  };

  const heading =
    request.mode === "point" ? t("restore.titlePoint") : t("restore.titleUndo");
  const subtitle = anchorEntry
    ? t(request.mode === "point" ? "restore.subtitlePoint" : "restore.subtitleUndo", {
        title: anchorEntry.title,
        time: formatLogTime(new Date(anchorEntry.at).toISOString(), i18n.language),
      })
    : null;

  return (
    <Drawer open onOpenChange={(next) => { if (!next && !apply.isPending) onClose(); }}>
      <DrawerContent side="end" data-change-restore-drawer>
        <header className="flex flex-none items-start justify-between gap-2 border-b border-line px-5 pt-4 pb-3.5 narrow:px-4">
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-base font-semibold">{heading}</DialogTitle>
            {subtitle && (
              <p className="m-0 mt-1 text-xs text-muted [overflow-wrap:anywhere]">{subtitle}</p>
            )}
          </div>
          <DialogCloseButton />
        </header>

        <DialogBody className="px-5 py-4 narrow:px-4">
          {conflictNotice && (
            <Message
              data-change-restore-conflict
              tone="caution"
              size="band"
              className="mb-3"
              title={t("restore.conflictTitle")}
              description={t("restore.conflictBody")}
            />
          )}

          {apply.isError && !conflictNotice && (
            <Message
              data-change-restore-error
              tone="error"
              size="band"
              className="mb-3"
              title={t("restore.applyFailed")}
              description={errorText(apply.error)}
            />
          )}

          {writeDisabled && (
            <Message
              data-change-restore-readonly
              tone="info"
              size="band"
              className="mb-3"
              title={t("restore.writeDisabledTitle")}
              description={t("restore.writeDisabledBody")}
            />
          )}

          {planQuery.isError ? (
            <ReadFailure
              what={t("restore.planFailed")}
              error={planQuery.error}
              retry={() => void planQuery.refetch()}
            />
          ) : planQuery.isPending || !plan ? (
            <RegionSkeleton shape="rows" />
          ) : (
            <div className="space-y-4">
              {plan.items.length === 0 ? (
                <Message
                  tone="empty"
                  title={t("restore.nothingTitle")}
                  description={t("restore.nothingBody")}
                />
              ) : (
                <section aria-label={t("restore.itemsHeading")} className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="m-0 text-xs font-semibold text-muted">
                      {t("restore.itemsHeading")}
                    </h3>
                    <span className="text-xs text-soft tabular-nums">
                      {t("restore.selectableCount", { count: selectableItems.length })}
                    </span>
                  </div>

                  {mainItems.length > 0 && (
                    <ul className="m-0 list-none space-y-2 p-0">
                      {mainItems.map((item) => (
                        <RestoreItemRow
                          key={item.entry.seq}
                          item={item}
                          checked={selectedSeqs.has(item.entry.seq)}
                          onToggle={() => toggleItem(item.entry.seq)}
                          projectNames={projectNames}
                          onOpenAutomation={openAutomation}
                        />
                      ))}
                    </ul>
                  )}

                  {minorItems.length > 0 && (
                    <div data-change-restore-minor className="rounded-md border border-line bg-well/40">
                      <button
                        type="button"
                        aria-expanded={minorOpen}
                        onClick={() => setMinorOpen((openState) => !openState)}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-muted hover:bg-hover narrow:min-h-11"
                      >
                        <span>
                          {t("restore.minorToggle", {
                            count: minorItems.length,
                            selected: selectedMinorCount,
                          })}
                        </span>
                        <DisclosureChevron open={minorOpen} />
                      </button>
                      {minorOpen && (
                        <ul className="m-0 list-none space-y-2 border-t border-rule p-2.5">
                          {minorItems.map((item) => (
                            <RestoreItemRow
                              key={item.entry.seq}
                              item={item}
                              checked={selectedSeqs.has(item.entry.seq)}
                              onToggle={() => toggleItem(item.entry.seq)}
                              projectNames={projectNames}
                              onOpenAutomation={openAutomation}
                            />
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </section>
              )}

              {/* Git references are always displayed separately and excluded from app restore count */}
              {plan.git.length > 0 && (
                <section
                  data-change-restore-git
                  aria-label={t("restore.gitHeading")}
                  className="space-y-2 border-t border-rule pt-3"
                >
                  <div className="flex items-center gap-1.5">
                    <Icon name="code" className="size-3.5 text-muted" />
                    <h3 className="m-0 text-xs font-semibold text-muted">{t("restore.gitHeading")}</h3>
                  </div>
                  <p className="m-0 text-xs text-muted">{t("restore.gitNote")}</p>
                  <ul className="m-0 list-none space-y-1.5 p-0">
                    {plan.git.map((gitEntry) => (
                      <li
                        key={gitEntry.seq}
                        className="rounded-md border border-line bg-well/50 px-3 py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                          <span className="font-medium text-ink [overflow-wrap:anywhere]">
                            {gitEntry.title}
                          </span>
                          <span className="font-mono text-soft tabular-nums">
                            {gitEntry.target.id}
                          </span>
                        </div>
                        <span className="text-soft tabular-nums">
                          {formatLogTime(new Date(gitEntry.at).toISOString(), i18n.language)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </DialogBody>

        <footer className="flex flex-none flex-wrap items-center justify-between gap-2 border-t border-line bg-raised px-5 py-3 narrow:px-4">
          <span
            data-change-restore-count
            aria-live="polite"
            className="text-xs font-medium text-muted tabular-nums"
          >
            {t("restore.selectedSummary", { count: chosenItems.length })}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={apply.isPending}
              className="narrow:min-h-10"
              onClick={onClose}
            >
              {t("restore.cancel")}
            </Button>
            <Button
              type="button"
              data-change-restore-submit
              disabled={
                !plan ||
                planQuery.isFetching ||
                chosenItems.length === 0 ||
                writeDisabled ||
                apply.isPending
              }
              className="narrow:min-h-10"
              onClick={submitRestore}
            >
              {apply.isPending
                ? t("restore.submitting")
                : t("restore.submit", { count: chosenItems.length })}
            </Button>
          </div>
        </footer>
      </DrawerContent>
    </Drawer>
  );
}

function RestoreItemRow({
  item,
  checked,
  onToggle,
  projectNames,
  onOpenAutomation,
}: {
  item: PlanItem;
  checked: boolean;
  onToggle: () => void;
  projectNames: ReadonlyMap<string, string>;
  onOpenAutomation: (entry: HistoryEntry) => void;
}) {
  const { t, i18n } = useTranslation("changes");
  const selectable = item.status === "ready";
  const liveOnly = item.status === "unsupported" && item.entry.target.kind === "automation" &&
    item.changes.some((change) => change.label === "liveVersion");
  const affectedNames = (item.affectedProjects ?? []).map((id) => projectNames.get(id) ?? id);

  return (
    <li
      data-restore-item={item.entry.seq}
      data-restore-status={item.status}
      className={cn(
        "rounded-md border px-3 py-2.5 text-xs transition-colors",
        selectable
          ? checked
            ? "border-lit-line bg-bg"
            : "border-line bg-bg/70 opacity-85"
          : "border-line bg-well/60 text-muted",
      )}
    >
      <label className={cn("flex items-start gap-2.5", selectable ? "cursor-pointer" : "cursor-default")}>
        <input
          type="checkbox"
          checked={selectable && checked}
          disabled={!selectable}
          onChange={onToggle}
          className="mt-0.5 size-4 flex-none accent-ink"
        />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Tag>{kindLabel(t, item.entry.target.kind)}</Tag>
            <span className="font-medium text-ink [overflow-wrap:anywhere]">{item.entry.title}</span>
            {!selectable && (
              <Tag data-restore-status-tag={item.status}>
                {t(`restore.status.${item.status}`)}
              </Tag>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-soft">
            <span className="font-mono tabular-nums">{item.entry.target.id}</span>
            <span className="tabular-nums">
              {formatLogTime(new Date(item.entry.at).toISOString(), i18n.language)}
            </span>
            {item.liveVersion && (
              <span>{t("detail.liveVersion", { version: item.liveVersion })}</span>
            )}
          </div>

          {!selectable && (
            <p className="m-0 text-muted">{t(`restore.statusHint.${item.status}`)}</p>
          )}

          {item.changes.length > 0 && (
            <div className="space-y-1 rounded-sm border border-rule bg-bg/80 p-2">
              {item.changes.map((change, index) => (
                <div key={`${change.label}-${index}`} className="space-y-0.5">
                  <div className="font-medium text-muted">{fieldLabel(t, change.label)}</div>
                  <div className="flex flex-wrap items-baseline gap-1.5 [overflow-wrap:anywhere]">
                    <span className="rounded-xs bg-diff-del/60 px-1 py-0.5 text-ink">
                      {formatDiffValue(change, "before", t, i18n.language)}
                    </span>
                    <span aria-hidden="true" className="text-soft">→</span>
                    <span className="rounded-xs bg-diff-add/60 px-1 py-0.5 text-ink">
                      {formatDiffValue(change, "after", t, i18n.language)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {affectedNames.length > 0 && (
            <p className="m-0 text-muted">
              {t("detail.affectedProjects", { projects: affectedNames.join(t("join")) })}
            </p>
          )}
        </div>
      </label>
      {liveOnly && (
        <Button type="button" variant="ghost" className="mt-1 gap-1.5 narrow:min-h-10"
          onClick={() => onOpenAutomation(item.entry)}>
          <Icon name="externalLink" className="size-3.5 flex-none" />
          {t("detail.openAutomation")}
        </Button>
      )}
    </li>
  );
}
