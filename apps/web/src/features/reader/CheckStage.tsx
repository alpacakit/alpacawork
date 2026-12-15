import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { checkItemHistory, deliverablePartPath, fileFormat, type TaskChecklistView } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Caret, DisclosureSummary } from "@/components/ui/caret";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { Tag } from "@/components/ui/tag";
import { useWorkspaceInfo } from "@/data/queries";
import { turnResources } from "@/data/turns";
import { formatClock, formatLogTime } from "@/domain/time";
import type { ChecklistViewerTarget } from "@/domain/viewer-target";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { openDeliverableFromCheck } from "../inbox/state";
import { AnnotatedDocument, AnnotatedImage, AnnotatedText, type MediaAnnotation } from "./AnnotatedMedia";
import { useDeliverableRead } from "./deliverable-data";
import { collectAreaAnnotations, findTextEvidence } from "./deliverable-evidence";
import { DeliverablePartView, deliverableTypeBadge, isProsePath } from "./DeliverablePartView";
import { COLUMN } from "./reading-column";
import { CHECK_MARK, CHECK_TONE } from "./turns/Checklist";
import { VerdictSquare } from "./VerdictSquare";

type ChecklistItem = TaskChecklistView["groups"][number]["items"][number];

function isImagePath(path: string | null | undefined) {
  return !!path && fileFormat(path)?.kind === "image";
}

function isTextPath(path: string | null | undefined) {
  if (!path) return false;
  const fmt = fileFormat(path);
  return fmt !== null && fmt.kind !== "image" && fmt.kind !== "video" && fmt.kind !== "audio";
}

function subjectKey(subject: { deliverable: string; version: number }) {
  return `${subject.deliverable}@${subject.version}`;
}

type EvidenceItem = {
  deliverable: string;
  version: number;
  name: string;
  parts: readonly { label: string; role: "whole" | "change"; kind: "file" | "url" | "pr" | "commit"; path: string | null; ref: string | null }[];
};

function primaryEvidencePart(ev: EvidenceItem) {
  const whole = ev.parts.filter(part => part.role === "whole");
  const pool = whole.length > 0 ? whole : ev.parts;
  return pool.find(part => part.kind === "file" && isImagePath(part.path)) ?? pool[0] ?? null;
}

function partBadge(part: { kind: string; path: string | null } | null | undefined) {
  if (!part) return deliverableTypeBadge(null);
  if (part.kind !== "file") return part.kind.toUpperCase();
  return deliverableTypeBadge(part.path);
}

/**
 * Center-tab check detail stage:
 * - Uses the same collapsible vertical history rail/inline pattern as deliverable version history
 *   (collapsed on initial open so desktop NG-vs-OK image comparisons use the full center width).
 * - Shows latest OK side-by-side against its preceding NG; shows past verdicts solo and large.
 * - Renders prose/Markdown checks as clean annotated documents without developer diff chrome.
 * - Opens inspected deliverables directly in a center tab (zero modals).
 */
export function CheckStage({
  target,
  checklistItem: propChecklistItem,
}: {
  target: ChecklistViewerTarget & { item: string };
  checklistItem?: ChecklistItem | null;
}) {
  const { t, i18n } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const narrow = useNarrow();

  const historyRead = useDeliverableRead(checkItemHistory, { task: target.task, check: target.item });
  const checklistRead = useQuery({
    ...turnResources.checklist(root, target.task, ""),
    enabled: propChecklistItem === undefined && !!root && !!target.task,
  });

  const verdicts = historyRead.data?.verdicts ?? [];
  const [selectedSeq, setSelectedSeq] = useState<number | undefined>(target.seq);
  const [selectedSubjectKey, setSelectedSubjectKey] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState<boolean>(!!target.seq);
  const [expandedSide, setExpandedSide] = useState<"ng" | "ok" | null>(null);

  useEffect(() => {
    setSelectedSeq(target.seq);
    setSelectedSubjectKey(null);
    setHistoryOpen(!!target.seq);
    setExpandedSide(null);
  }, [target.task, target.item, target.seq]);

  const checklistItem = useMemo(() => {
    if (propChecklistItem !== undefined) return propChecklistItem;
    const groups = checklistRead.data?.checklist?.groups ?? [];
    for (const g of groups) {
      const found = g.items.find(it => it.id === target.item);
      if (found) return found;
    }
    return null;
  }, [propChecklistItem, checklistRead.data, target.item]);

  const reversedVerdicts = useMemo(
    () => verdicts.map((v, idx) => ({ verdict: v, round: idx + 1 })).reverse(),
    [verdicts],
  );

  const activeEntry =
    reversedVerdicts.find(entry => entry.verdict.seq === selectedSeq) ?? reversedVerdicts[0] ?? null;
  const latestEntry = reversedVerdicts[0] ?? null;
  const isPastVerdict = !!activeEntry && !!latestEntry && activeEntry.verdict.seq !== latestEntry.verdict.seq;

  const pairedComparison = useMemo(() => {
    if (!activeEntry) return null;
    const idx = verdicts.findIndex(v => v.seq === activeEntry.verdict.seq);
    if (idx < 0) return null;
    const current = verdicts[idx]!;
    if (current.kind === "ng") {
      const immediateOk = verdicts[idx + 1]?.kind === "ok" ? verdicts[idx + 1]! : null;
      const addressedOk = verdicts
        .slice(idx + 1)
        .find(
          v =>
            v.kind === "ok" &&
            current.addressedBy.some(a => v.subjects.some(s => s.deliverable === a.deliverable && s.version === a.version)),
        ) ?? null;
      const nextOk = addressedOk ?? immediateOk;
      if (!nextOk) return null;
      return { ng: current, ngRound: idx + 1, ok: nextOk, okRound: verdicts.indexOf(nextOk) + 1, addressed: !!addressedOk };
    }
    for (let i = idx - 1; i >= 0; i--) {
      if (verdicts[i]!.kind === "ng") {
        const prevNg = verdicts[i]!;
        const addressed = prevNg.addressedBy.some(
          a => current.subjects.some(s => s.deliverable === a.deliverable && s.version === a.version),
        );
        return { ng: prevNg, ngRound: i + 1, ok: current, okRound: idx + 1, addressed };
      }
      if (verdicts[i]!.kind === "ok") break;
    }
    return null;
  }, [activeEntry, verdicts]);

  const title = historyRead.data?.text || checklistItem?.text || target.item;
  const status = checklistItem?.status ?? (latestEntry?.verdict.kind ?? "unchecked");
  const showHistoryStrip = verdicts.length > 1 && historyOpen;

  const multipleDeliverablesInHistory = useMemo(() => {
    const ids = new Set<string>();
    for (const v of verdicts) {
      for (const s of v.subjects) ids.add(s.deliverable);
    }
    return ids.size > 1;
  }, [verdicts]);

  if (historyRead.isPending && !historyRead.data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-lit p-(--inbox-sp-4)">
        <RegionSkeleton shape="text" />
      </div>
    );
  }

  if (historyRead.error && !historyRead.data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-lit p-(--inbox-sp-4)">
        <ReadFailure error={historyRead.error} retry={() => historyRead.refetch()} size="region" />
      </div>
    );
  }

  const subjects = activeEntry?.verdict.subjects ?? [];
  const evidences = activeEntry?.verdict.evidence ?? [];
  const hasMultipleSubjects = subjects.length > 1;
  const activeSubject = subjects.find(s => subjectKey(s) === selectedSubjectKey) ?? subjects[0] ?? null;
  const activeTextEvidence =
    activeEntry && activeSubject
      ? findTextEvidence([activeEntry.verdict], activeEntry.verdict.kind, activeSubject.deliverable, activeSubject.version)
      : null;

  const okSubject = activeSubject;
  const ngSubject =
    okSubject && pairedComparison
      ? (pairedComparison.ng.subjects.find(s => s.deliverable === okSubject.deliverable) ?? null)
      : (pairedComparison?.ng.subjects[0] ?? null);
  const showSideBySideComparison =
    !isPastVerdict &&
    activeEntry?.verdict.kind === "ok" &&
    !!pairedComparison &&
    !!ngSubject &&
    !!okSubject &&
    ngSubject.deliverable === okSubject.deliverable &&
    ngSubject.preview?.kind === "file" &&
    okSubject.preview?.kind === "file" &&
    isImagePath(ngSubject.preview.path) &&
    isImagePath(okSubject.preview.path);

  const ngAnnotations = showSideBySideComparison && pairedComparison && ngSubject
    ? collectAreaAnnotations([pairedComparison.ng], ngSubject.deliverable, "ng", ngSubject.version)
    : activeEntry && activeSubject && activeEntry.verdict.kind === "ng"
      ? collectAreaAnnotations([activeEntry.verdict], activeSubject.deliverable, "ng", activeSubject.version)
      : [];

  const okMirrorAnnotations: MediaAnnotation[] = showSideBySideComparison && ngAnnotations.length > 0
    ? ngAnnotations.map(a => ({ ...a, id: `ok-${a.id}`, tone: "ok", label: t("deliverable.verdictOk") }))
    : [];

  const useDesktopSplit = !narrow;
  const wide = showSideBySideComparison;

  return (
    <div data-check-stage={`${target.task}/${target.item}`} className="flex min-h-0 flex-1 flex-col bg-lit text-ink">
      {/* Header stays full pane width (reading-column.ts) so the history toggle never shifts horizontally. */}
      <header className="flex-none border-b border-line bg-lit px-(--inbox-pad-read) py-2.5 narrow:px-(--inbox-sp-3)">
        <div className="flex min-h-9 items-center gap-(--inbox-sp-2)">
          <span className="flex shrink-0 items-center">
            {status === "ok" || status === "ng" ? (
              <VerdictSquare kind={status} />
            ) : (
              <Icon name={CHECK_MARK[status]} className={cn("size-4", CHECK_TONE[status])} />
            )}
          </span>
          <h2 className="m-0 min-w-0 flex-1 truncate text-base font-semibold text-ink narrow:text-sm">
            {title}
          </h2>

          {verdicts.length > 1 && (
            <Button
              variant="quiet"
              data-stage-toggle=""
              data-check-history-toggle=""
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen(prev => !prev)}
              className="min-h-(--inbox-ctrl-h) shrink-0 gap-1.5 px-2.5 whitespace-nowrap"
            >
              <Icon name="history" className="size-3.5" />
              <span>{t("entries.history")}</span>
              <span className="tabular-nums text-muted">{verdicts.length}</span>
            </Button>
          )}
        </div>
      </header>

      {/* Content area: desktop split rail + detail, mobile inline history + detail (same grammar as VersionJournal) */}
      <div
        className={cn(
          "min-h-0 flex-1",
          useDesktopSplit
            ? cn("grid overflow-hidden", showHistoryStrip ? "grid-cols-[minmax(12rem,13.5rem)_minmax(0,1fr)]" : "grid-cols-1")
            : "overflow-y-auto",
        )}
      >
        {showHistoryStrip && (
          <aside
            aria-label={t("entries.history")}
            data-check-history-rail=""
            className={cn(
              "flex min-w-0 flex-col bg-lit",
              useDesktopSplit
                ? "h-full overflow-y-auto border-r border-line"
                : "border-b border-line pb-(--inbox-sp-1)",
            )}
          >
            <ol className="m-0 list-none space-y-(--inbox-sp-0) p-(--inbox-sp-2)">
              {reversedVerdicts.map(({ verdict, round }) => {
                const isSelected = activeEntry?.verdict.seq === verdict.seq;
                const subj = verdict.subjects[0];
                const subjIsImg = subj?.preview?.kind === "file" && isImagePath(subj.preview.path);
                return (
                  <li key={verdict.seq}>
                    <button
                      type="button"
                      data-stage-rail-row=""
                      data-check-history-row={round}
                      aria-pressed={isSelected}
                      onClick={() => {
                        setSelectedSeq(verdict.seq);
                        setSelectedSubjectKey(null);
                        setExpandedSide(null);
                        if (narrow) setHistoryOpen(false);
                      }}
                      className="flex min-h-11 w-full cursor-pointer items-center gap-(--inbox-sp-2) px-(--inbox-sp-2) py-1.5 text-left"
                    >
                      <span className="grid h-8 w-10 shrink-0 place-items-center overflow-hidden rounded-(--inbox-r-sm) border border-line bg-(--inbox-fill) text-micro font-semibold text-muted">
                        {subj && subjIsImg ? (
                          <img
                            alt=""
                            className="size-full object-cover"
                            src={deliverablePartPath(subj.deliverable, subj.version, subj.preview!.label)}
                          />
                        ) : (
                          <span>{deliverableTypeBadge(subj?.preview?.path)}</span>
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-xs">
                          <VerdictSquare kind={verdict.kind} />
                          <strong className={cn("font-semibold tabular-nums", CHECK_TONE[verdict.kind])}>
                            {t("turns.checklist.timeline.nthResult", {
                              n: round,
                              what: t(verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                            })}
                          </strong>
                          {!subj && (
                            <time className="ml-auto shrink-0 tabular-nums text-soft">{formatClock(verdict.at)}</time>
                          )}
                        </span>
                        {subj && (
                          <span className="mt-0.5 flex items-center gap-1.5 text-xs tabular-nums text-muted">
                            <span className="min-w-0 truncate">
                              {multipleDeliverablesInHistory ? `${subj.name} · ` : ""}
                              {t("deliverable.version", { n: subj.version })}
                            </span>
                            {verdict.subjects.length > 1 && (
                              <span className="shrink-0 text-soft">+{verdict.subjects.length - 1}</span>
                            )}
                            <time className="ml-auto shrink-0 text-soft">{formatClock(verdict.at)}</time>
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </aside>
        )}

        <div className={cn("@container/check-detail min-w-0 px-(--inbox-pad-read) py-(--inbox-sp-4) narrow:p-(--inbox-sp-3)", useDesktopSplit && "h-full overflow-y-auto")}>
          <div data-reading-column={wide ? "wide" : ""} className={cn("flex min-w-0 flex-col gap-(--inbox-sp-4)", !wide && COLUMN.body)}>
          {isPastVerdict && activeEntry && latestEntry && (
            <div
              data-past-verdict-banner=""
              className="flex flex-wrap items-center justify-between gap-(--inbox-sp-2) rounded-(--inbox-r-md) border border-lit-line bg-(--inbox-fill) px-(--inbox-sp-3) py-(--inbox-sp-2) text-xs"
            >
              <span className="font-medium text-ink">
                {t("deliverable.viewingPastVerdict", {
                  n: activeEntry.round,
                  what: t(activeEntry.verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                })}
              </span>
              <Button
                variant="ref"
                className="min-h-(--inbox-ctrl-h) px-1.5 text-xs narrow:min-h-11"
                onClick={() => {
                  setSelectedSeq(latestEntry.verdict.seq);
                  setSelectedSubjectKey(null);
                  setExpandedSide(null);
                }}
              >
                {t("deliverable.latestVerdict", {
                  n: latestEntry.round,
                  what: t(latestEntry.verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                })}
              </Button>
            </div>
          )}

          {activeEntry ? (
            <>
              {/* Active verdict header + clean deliverable link without internal IDs */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold">
                  <VerdictSquare kind={activeEntry.verdict.kind} />
                  <span className={CHECK_TONE[activeEntry.verdict.kind]}>
                    {t("turns.checklist.timeline.nthResult", {
                      n: activeEntry.round,
                      what: t(activeEntry.verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                    })}
                  </span>
                </span>
                <time className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted" dateTime={activeEntry.verdict.at}>
                  {formatLogTime(activeEntry.verdict.at, i18n.language)}
                </time>
                {pairedComparison && activeEntry.verdict.kind === "ok" && !isPastVerdict && (
                  <Tag
                    className={cn(
                      "whitespace-nowrap",
                      pairedComparison.addressed && "border-verdict-ok-line bg-verdict-ok-wash text-done",
                    )}
                  >
                    {t(pairedComparison.addressed ? "deliverable.addressedByNg" : "deliverable.nextChecked")}
                  </Tag>
                )}
                {!hasMultipleSubjects && activeSubject && (
                  <Button
                    variant="quiet"
                    data-open-inspected-deliverable=""
                    onClick={() => openDeliverableFromCheck(target.task, activeSubject.deliverable, target.item ?? "", { version: activeSubject.version })}
                    className="ml-auto min-h-(--inbox-ctrl-h) max-w-full gap-1 px-2 text-xs font-medium text-muted hover:text-ink @max-[30rem]/check-detail:ml-0 @max-[30rem]/check-detail:w-full @max-[30rem]/check-detail:justify-between @max-[30rem]/check-detail:border @max-[30rem]/check-detail:border-line @max-[30rem]/check-detail:px-2.5 narrow:ml-0 narrow:min-h-11 narrow:w-full narrow:justify-between narrow:border narrow:border-line narrow:px-2.5"
                  >
                    <span className="min-w-0 truncate">
                      {activeSubject.name} · {t("deliverable.version", { n: activeSubject.version })}
                    </span>
                    <Icon name="right" className="size-3.5 shrink-0 text-muted" />
                  </Button>
                )}
              </div>

              {/* Reason callout */}
              {activeEntry.verdict.note && (
                <div
                  data-verdict-note={activeEntry.verdict.kind}
                  className={cn(
                    "rounded-r-(--inbox-r-md) border-l-2 px-(--inbox-sp-3) py-(--inbox-sp-2) text-sm text-ink",
                    activeEntry.verdict.kind === "ng"
                      ? "border-(--sent-back) bg-verdict-ng-wash"
                      : "border-done bg-verdict-ok-wash",
                  )}
                >
                  <p className="m-0 whitespace-pre-wrap wrap-anywhere">{activeEntry.verdict.note}</p>
                </div>
              )}

              {/* Multi-version subject switcher (only shown when a verdict inspected 2+ deliverable versions) */}
              {hasMultipleSubjects && activeSubject && (
                <div data-verdict-subjects="" className="flex min-w-0 flex-col gap-(--inbox-sp-1)">
                  <div className="flex items-center justify-between gap-(--inbox-sp-2)">
                    <span className="text-xs font-medium text-muted">
                      {t("deliverable.inspectedVersion")}
                    </span>
                    <Button
                      variant="quiet"
                      data-open-inspected-deliverable=""
                      aria-label={`${t("deliverable.open")}: ${activeSubject.name} · ${t("deliverable.version", { n: activeSubject.version })}`}
                      onClick={() => openDeliverableFromCheck(target.task, activeSubject.deliverable, target.item ?? "", { version: activeSubject.version })}
                      className="min-h-(--inbox-ctrl-h) shrink-0 gap-1 px-2 text-xs font-medium text-muted hover:text-ink narrow:min-h-11"
                    >
                      <span>{t("deliverable.open")}</span>
                      <Icon name="right" className="size-3.5 shrink-0 text-muted" />
                    </Button>
                  </div>
                  <div
                    data-stage-parts=""
                    role="group"
                    aria-label={t("deliverable.inspectedVersion")}
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {subjects.map(subj => {
                      const key = subjectKey(subj);
                      const isSelected = key === subjectKey(activeSubject);
                      return (
                        <Button
                          key={key}
                          variant="quiet"
                          data-stage-toggle=""
                          data-verdict-subject={key}
                          aria-pressed={isSelected}
                          onClick={() => {
                            setSelectedSubjectKey(key);
                            setExpandedSide(null);
                          }}
                          className="min-h-(--inbox-ctrl-h) max-w-full gap-1 px-2.5 text-xs"
                        >
                          <span className="min-w-0 truncate">
                            {subj.name} · {t("deliverable.version", { n: subj.version })}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Visual / text inspection area */}
              {showSideBySideComparison && pairedComparison && ngSubject && okSubject ? (
                <div className="flex min-w-0 flex-col gap-(--inbox-sp-2)" data-ng-ok-compare="">
                  <div className={cn("grid gap-(--inbox-sp-3)", narrow ? "grid-cols-1" : "grid-cols-2 @max-[30rem]/check-detail:grid-cols-1")}>
                    <div className={cn("flex min-w-0 flex-col gap-1.5", expandedSide === "ng" && "col-span-full")}>
                      <div className="flex items-center justify-between gap-(--inbox-sp-2) text-xs">
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold text-(--sent-back)">
                          <VerdictSquare kind="ng" />
                          <span>{t("deliverable.verdictNg")}</span>
                        </span>
                        <span className="whitespace-nowrap tabular-nums text-muted">
                          {t("deliverable.version", { n: ngSubject.version })}
                        </span>
                      </div>
                      <AnnotatedImage
                        src={deliverablePartPath(ngSubject.deliverable, ngSubject.version, ngSubject.preview!.label)}
                        alt={`${ngSubject.name} · ${t("deliverable.version", { n: ngSubject.version })}`}
                        annotations={ngAnnotations}
                        compact={!narrow && !showHistoryStrip}
                        expanded={expandedSide === "ng"}
                        onExpandedChange={next => setExpandedSide(next ? "ng" : null)}
                        maxHeightClass={narrow || showHistoryStrip ? "max-h-[24rem]" : "max-h-72"}
                      />
                      {pairedComparison.ng.note && (
                        <p className="m-0 rounded-r-(--inbox-r-sm) border-l-2 border-(--sent-back) bg-verdict-ng-wash px-2.5 py-1.5 text-xs text-ink">
                          {pairedComparison.ng.note}
                        </p>
                      )}
                    </div>

                    <div className={cn("flex min-w-0 flex-col gap-1.5", expandedSide === "ok" && "col-span-full")}>
                      <div className="flex items-center justify-between gap-(--inbox-sp-2) text-xs">
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold text-done">
                          <VerdictSquare kind="ok" />
                          <span>{t("deliverable.verdictOk")}</span>
                        </span>
                        <span className="whitespace-nowrap tabular-nums text-muted">
                          {t("deliverable.version", { n: okSubject.version })}
                        </span>
                      </div>
                      <AnnotatedImage
                        src={deliverablePartPath(okSubject.deliverable, okSubject.version, okSubject.preview!.label)}
                        alt={`${okSubject.name} · ${t("deliverable.version", { n: okSubject.version })}`}
                        annotations={okMirrorAnnotations}
                        compact={!narrow && !showHistoryStrip}
                        expanded={expandedSide === "ok"}
                        onExpandedChange={next => setExpandedSide(next ? "ok" : null)}
                        maxHeightClass={narrow || showHistoryStrip ? "max-h-[24rem]" : "max-h-72"}
                      />
                    </div>
                  </div>
                </div>
              ) : activeSubject?.preview?.kind === "file" && isImagePath(activeSubject.preview.path) ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <AnnotatedImage
                    src={deliverablePartPath(activeSubject.deliverable, activeSubject.version, activeSubject.preview.label)}
                    alt={`${activeSubject.name} · ${t("deliverable.version", { n: activeSubject.version })}`}
                    annotations={ngAnnotations}
                  />
                </div>
              ) : activeSubject?.preview?.kind === "file" && isTextPath(activeSubject.preview.path) ? (
                isProsePath(activeSubject.preview.path) ? (
                  <AnnotatedDocument
                    url={deliverablePartPath(activeSubject.deliverable, activeSubject.version, activeSubject.preview.label)}
                    excerptUrl={activeTextEvidence?.excerptUrl}
                    label={activeTextEvidence?.label}
                    tone={activeEntry.verdict.kind}
                  />
                ) : (
                  <AnnotatedText
                    url={deliverablePartPath(activeSubject.deliverable, activeSubject.version, activeSubject.preview.label)}
                    fileName={activeSubject.preview.path ?? activeSubject.preview.label}
                    excerptUrl={activeTextEvidence?.excerptUrl}
                    label={activeTextEvidence?.label}
                    tone={activeEntry.verdict.kind}
                  />
                )
              ) : activeSubject?.preview ? (
                <DeliverablePartView
                  id={activeSubject.deliverable}
                  version={activeSubject.version}
                  part={{ ...activeSubject.preview, role: "whole" }}
                  full={false}
                  title={activeSubject.name}
                />
              ) : null}

              {/* Check evidence deliverables (separate from inspected versions; click opens in center tab without modals) */}
              {evidences.length > 0 && (
                <section
                  aria-label={t("deliverable.evidence")}
                  data-verdict-evidence=""
                  className="flex min-w-0 flex-col gap-(--inbox-sp-2) border-t border-line pt-(--inbox-sp-3)"
                >
                  <div className="flex items-center gap-(--inbox-sp-2) text-xs font-medium text-muted">
                    <span>{t("deliverable.evidence")}</span>
                    {evidences.length > 1 && <span className="tabular-nums">{evidences.length}</span>}
                  </div>
                  <ul className="m-0 flex list-none flex-col gap-(--inbox-sp-2) p-0">
                    {evidences.map(ev => {
                      const preview = primaryEvidencePart(ev);
                      const previewIsImg = preview?.kind === "file" && isImagePath(preview.path);
                      return (
                        <li key={subjectKey(ev)}>
                          <button
                            type="button"
                            data-open-evidence-deliverable={subjectKey(ev)}
                            onClick={() => openDeliverableFromCheck(target.task, ev.deliverable, target.item ?? "", { version: ev.version })}
                            className="group flex min-h-11 w-full cursor-pointer items-center gap-(--inbox-sp-2) rounded-(--inbox-r-md) border border-line bg-lit px-(--inbox-sp-3) py-(--inbox-sp-2) text-left transition-colors duration-(--inbox-dur) ease-(--inbox-ease-out) hover:border-lit-line hover:bg-hover"
                          >
                            <span className="grid h-8 w-10 shrink-0 place-items-center overflow-hidden rounded-(--inbox-r-sm) border border-line bg-(--inbox-fill) text-micro font-semibold text-muted">
                              {preview && previewIsImg ? (
                                <img
                                  alt=""
                                  className="size-full object-cover"
                                  src={deliverablePartPath(ev.deliverable, ev.version, preview.label)}
                                />
                              ) : (
                                <span className="font-mono">{partBadge(preview)}</span>
                              )}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium text-ink">{ev.name}</span>
                              <span className="block truncate text-xs tabular-nums text-muted">
                                {t("deliverable.version", { n: ev.version })}
                              </span>
                            </span>
                            <Icon name="right" className="size-3.5 shrink-0 text-muted group-hover:text-ink" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </>
          ) : (
            <Message tone="empty" size="line" title={t("turns.checklist.status.unchecked")} />
          )}

          {/* Compact collapsible pass criteria & method */}
          {checklistItem && (
            <details className="group border-t border-line pt-(--inbox-sp-2) text-xs text-soft">
              <DisclosureSummary className="min-h-9 gap-1.5 font-medium text-muted hover:text-ink narrow:min-h-11">
                <Caret className="transition-transform duration-(--inbox-dur) ease-(--inbox-ease-out) group-open:rotate-90" />
                <span>{t("turns.checklist.pass")}</span>
              </DisclosureSummary>
              <SummaryGrid className="my-2 gap-x-(--inbox-sp-3) gap-y-1.5 [&>dt]:text-xs">
                {checklistItem.pass.trim() !== checklistItem.text.trim() && (
                  <>
                    <dt>{t("turns.checklist.pass")}</dt>
                    <dd className="whitespace-pre-wrap wrap-anywhere text-ink">{checklistItem.pass}</dd>
                  </>
                )}
                {checklistItem.reason && (
                  <>
                    <dt>{t("turns.checklist.reasonLabel")}</dt>
                    <dd className="whitespace-pre-wrap wrap-anywhere text-ink">{checklistItem.reason}</dd>
                  </>
                )}
                <dt>{t("turns.checklist.howLabel")}</dt>
                <dd className="text-ink">{t(`turns.checklist.how.${checklistItem.how}`)}</dd>
              </SummaryGrid>
            </details>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}
