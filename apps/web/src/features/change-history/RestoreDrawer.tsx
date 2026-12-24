import type { HistoryEntry, HistoryRestoreInput, HistoryRestorePlan } from "@alpacawork/contract";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogCloseButton, DialogTitle, Drawer, DrawerContent } from "@/components/ui/dialog";
import { DisclosureBody, DisclosureRow } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { ChangeReasonField, changeReasonText } from "@/components/settings/ChangeReasonField";
import { errorText } from "@/data/client";
import { useWriteDisabled } from "@/data/queries";
import { formatLogTime } from "@/domain/time";
import { automationRunAddress } from "@/domain/viewer-target";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { FieldDiffList } from "./FieldDiffList";
import { useProjectNames, useRestoreApply, useRestorePlan } from "./data";
import {
  formatVersionNumber,
  historyEntryTitle,
  kindLabel,
  refsBesideTitle,
  restoreItemEffect,
  targetOpenIcon,
} from "./format";
import { isRestoreConflict, linesAcrossDays } from "./grouping";
import { GitRefName } from "./TimelineRow";

type PlanItem = HistoryRestorePlan["items"][number];

/** The drawer's sections share one heading and one list of rows parted by lines. */
const SECTION_HEAD = "m-0 text-xs font-semibold text-muted";
const SECTION_LIST = "m-0 list-none divide-y divide-line p-0";

export function RestoreDrawer({
  request,
  anchorEntry,
  onClose,
  onOpenView,
  shownAutomation,
  onRestored,
}: {
  request: HistoryRestoreInput | null;
  anchorEntry: HistoryEntry | null;
  onClose: () => void;
  onOpenView: (view: string) => void;
  /** The automation already open around the drawer. */
  shownAutomation?: string;
  onRestored: (restoredSeqs: number[]) => void;
}) {
  const { t, i18n } = useTranslation("changes");
  const open = request !== null;
  const planQuery = useRestorePlan(request);
  const apply = useRestoreApply();
  const writeDisabled = useWriteDisabled();
  const projectNames = useProjectNames();

  const [selectedSeqs, setSelectedSeqs] = useState<Set<number>>(() => new Set());
  const [minorOpen, setMinorOpen] = useState(false);
  const [conflictNotice, setConflictNotice] = useState(false);
  const [reason, setReason] = useState("");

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

  // Reset transient notices and the reason when opening or closing a request.
  useEffect(() => {
    setConflictNotice(false);
    setMinorOpen(false);
    setReason("");
    apply.reset();
  }, [request?.seq, request?.mode, open]);

  if (!open || !request) return null;

  const allItems = plan?.items ?? [];
  const foldMinor = request.mode === "point" && allItems.some((item) => !item.entry.minor);
  const visibleItems = foldMinor ? allItems.filter((item) => !item.entry.minor) : allItems;
  const minorItems = foldMinor ? allItems.filter((item) => item.entry.minor) : [];
  const selectableItems = allItems.filter((item) => item.status === "ready");
  const chosenItems = selectableItems.filter((item) => selectedSeqs.has(item.entry.seq));
  const selectedMinorCount = minorItems.filter(
    (item) => item.status === "ready" && selectedSeqs.has(item.entry.seq),
  ).length;
  const needsSelectionHint =
    request.mode === "point" && selectableItems.length > 0 && chosenItems.length === 0;
  const showReason = Boolean(plan) && selectableItems.length > 0 && !writeDisabled;

  const openAutomation = (entry: HistoryEntry) => {
    onClose();
    onOpenView(automationRunAddress(entry.target.id));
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
        reason: changeReasonText(reason),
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
        title: historyEntryTitle(anchorEntry, t, projectNames),
        time: formatLogTime(new Date(anchorEntry.at).toISOString(), i18n.language),
      })
    : null;

  const itemRow = (item: PlanItem) => (
    <RestoreItemRow
      key={item.entry.seq}
      item={item}
      checked={selectedSeqs.has(item.entry.seq)}
      onToggle={() => toggleItem(item.entry.seq)}
      projectNames={projectNames}
      onOpenAutomation={item.entry.target.id === shownAutomation ? undefined : openAutomation}
    />
  );

  return (
    <Drawer open onOpenChange={(next) => { if (!next && !apply.isPending) onClose(); }}>
      <DrawerContent side="end" data-change-restore-drawer>
        <header className="flex flex-none items-start justify-between gap-2 border-b border-line px-pane pt-4 pb-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <DialogTitle>{heading}</DialogTitle>
            {subtitle && (
              <p className="m-0 text-xs text-muted [overflow-wrap:anywhere]">{subtitle}</p>
            )}
          </div>
          <DialogCloseButton />
        </header>

        <DialogBody className="py-4">
          <div className="flex flex-col gap-3">
          {conflictNotice && (
            <Message
              data-change-restore-conflict
              tone="caution"
              size="band"
              title={t("restore.conflictTitle")}
              description={t("restore.conflictBody")}
            />
          )}

          {apply.isError && !conflictNotice && (
            <Message
              data-change-restore-error
              tone="error"
              size="band"
              title={t("restore.applyFailed")}
              description={errorText(apply.error)}
            />
          )}

          {writeDisabled && (
            <Message
              data-change-restore-readonly
              tone="info"
              size="band"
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
            <div className="flex flex-col gap-4">
              {plan.items.length === 0 ? (
                <Message
                  tone="empty"
                  title={t("restore.nothingTitle")}
                  description={t("restore.nothingBody")}
                />
              ) : (
                <section aria-label={t("restore.itemsHeading")}>
                  <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
                    <h3 className={SECTION_HEAD}>{t("restore.itemsHeading")}</h3>
                    <span className="text-xs text-soft tabular-nums">
                      {t("restore.selectableCount", { count: selectableItems.length })}
                    </span>
                  </div>

                  {needsSelectionHint && (
                    <p data-change-restore-select-hint className="m-0 pt-2 text-xs text-muted">
                      {t("restore.pointSelectHint")}
                    </p>
                  )}

                  {visibleItems.length > 0 && (
                    <ul className={SECTION_LIST}>{visibleItems.map(itemRow)}</ul>
                  )}

                  {minorItems.length > 0 && (
                    <div data-change-restore-minor className="border-t border-line first:border-t-0">
                      <DisclosureRow
                        open={minorOpen}
                        onClick={() => setMinorOpen((openState) => !openState)}
                        className="hang min-h-9 text-xs text-muted hover:bg-hover narrow:min-h-11"
                      >
                        <span>
                          {t("restore.minorToggle", {
                            count: minorItems.length,
                            selected: selectedMinorCount,
                          })}
                        </span>
                      </DisclosureRow>
                      <DisclosureBody open={minorOpen} release>
                        <ul className={cn(SECTION_LIST, "border-t border-line")}>{minorItems.map(itemRow)}</ul>
                      </DisclosureBody>
                    </div>
                  )}
                </section>
              )}

              {/* Git references are always displayed separately and excluded from app restore count */}
              {plan.git.length > 0 && (
                <section data-change-restore-git aria-label={t("restore.gitHeading")}>
                  <h3 className={cn(SECTION_HEAD, "border-b border-line pb-2")}>{t("restore.gitHeading")}</h3>
                  <p className="m-0 pt-2 text-xs text-muted">{t("restore.gitNote")}</p>
                  <ul className={SECTION_LIST}>
                    {linesAcrossDays(plan.git).map((line) => (
                      <li key={line.id} className="py-2 text-xs">
                        <span className="block text-sm font-medium text-ink [overflow-wrap:anywhere]">
                          {historyEntryTitle(line.entry, t, projectNames)}
                        </span>
                        {/* Each one is named: these are what the reader goes on to look up in Git. */}
                        <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-muted tabular-nums">
                          <span>{formatLogTime(new Date(line.at).toISOString(), i18n.language)}</span>
                          {refsBesideTitle(line).map((ref) => <span key={ref.seq}><GitRefName entry={ref} /></span>)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
          </div>
        </DialogBody>

        <footer className="flex flex-none flex-col gap-2 border-t border-line px-pane py-3">
          {showReason && (
            <ChangeReasonField id={`change-restore-reason-${request.seq}`} value={reason} onChange={setReason}
              disabled={apply.isPending} />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              data-change-restore-count
              aria-live="polite"
              className="text-xs font-medium text-muted tabular-nums"
            >
              {needsSelectionHint
                ? t("restore.noneSelectedSummary")
                : t("restore.selectedSummary", { count: chosenItems.length })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={apply.isPending}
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
                onClick={submitRestore}
              >
                {apply.isPending
                  ? t("restore.submitting")
                  : t("restore.submit", { count: chosenItems.length })}
              </Button>
            </div>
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
  onOpenAutomation?: (entry: HistoryEntry) => void;
}) {
  const { t, i18n } = useTranslation("changes");
  const selectable = item.status === "ready";
  const effect = restoreItemEffect(item);
  const liveOnly =
    item.status === "unsupported" &&
    item.entry.target.kind === "automation" &&
    item.changes.some((change) => change.label === "liveVersion");
  const blockedLiveRemoval =
    item.status === "unsupported" &&
    item.entry.target.kind === "automation" &&
    effect === "remove" &&
    Boolean(item.liveVersion);
  const affectedNames = (item.affectedProjects ?? []).map((id) => projectNames.get(id) ?? id);

  const effectTag =
    effect === "remove"
      ? t("restore.effect.removeTag")
      : effect === "clear-policy"
        ? t("restore.effect.clearPolicyTag")
        : effect === "recreate"
          ? t("restore.effect.recreateTag")
          : null;

  const effectDescription =
    effect === "remove"
      ? item.entry.target.kind === "automation"
        ? t("restore.effect.removeAutomation")
        : t("restore.effect.removeCheck")
      : effect === "clear-policy"
        ? t("restore.effect.clearPolicy")
        : effect === "recreate"
          ? t("restore.effect.recreate")
          : null;

  const unsupportedHint = liveOnly
    ? t("restore.statusHint.liveOnly")
    : blockedLiveRemoval
      ? t("restore.statusHint.removeLiveAutomation")
      : t(`restore.statusHint.${item.status}`);

  return (
    <li
      data-restore-item={item.entry.seq}
      data-restore-status={item.status}
      data-restore-effect={effect}
      className={cn("py-3 text-xs", !selectable && "text-muted")}
    >
      <div className="flex items-start gap-2">
        <label className={cn("lead h-5", selectable ? "cursor-pointer" : "cursor-default")}>
          <input
            type="checkbox"
            name="restore-entry"
            aria-label={historyEntryTitle(item.entry, t, projectNames)}
            checked={selectable && checked}
            disabled={!selectable}
            onChange={onToggle}
            className="size-4 accent-ink"
          />
        </label>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div
            onClick={selectable ? onToggle : undefined}
            className={cn("flex flex-col gap-1", selectable && "cursor-pointer")}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn("text-sm font-medium [overflow-wrap:anywhere]", selectable && "text-ink")}>
                {historyEntryTitle(item.entry, t, projectNames)}
              </span>
              {effectTag && <Tag data-restore-effect-tag={effect}>{effectTag}</Tag>}
              {!selectable && (
                <Tag data-restore-status-tag={item.status}>
                  {t(`restore.status.${item.status}`)}
                </Tag>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted">
              <span>{kindLabel(t, item.entry.target.kind)}</span>
              <span className="font-mono tabular-nums">{item.entry.target.id}</span>
              <span className="tabular-nums">
                {formatLogTime(new Date(item.entry.at).toISOString(), i18n.language)}
              </span>
              {item.liveVersion && (
                <span>
                  {t("detail.liveVersion", { version: formatVersionNumber(item.liveVersion, t) })}
                </span>
              )}
            </div>
          </div>

          {effectDescription && (
            <p data-restore-effect-note className={cn("m-0", selectable && "text-ink")}>
              {effectDescription}
            </p>
          )}

          {selectable && item.entry.target.kind === "automation" && item.liveVersion && effect !== "remove" && (
            <p data-restore-live-note className="m-0 text-muted">
              {t("restore.automationSavedOnlyNote", {
                version: formatVersionNumber(item.liveVersion, t),
              })}
            </p>
          )}

          {!selectable && (
            <p data-restore-status-hint className="m-0 text-muted">
              {unsupportedHint}
            </p>
          )}

          {item.changes.length > 0 && (
            <FieldDiffList changes={item.changes} variant="restore" />
          )}

          {affectedNames.length > 0 && (
            <p className="m-0 text-muted">
              {t("detail.affectedProjects", { projects: affectedNames.join(t("join")) })}
            </p>
          )}

          {(liveOnly || blockedLiveRemoval) && onOpenAutomation && (
            <Button
              type="button"
              variant="quiet"
              className="self-start"
              onClick={() => onOpenAutomation(item.entry)}
            >
              <Icon name={targetOpenIcon("automation")} className="size-3.5 flex-none" />
              {t("detail.openAutomation")}
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}
