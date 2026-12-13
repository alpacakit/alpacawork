import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { checkItemHistory, deliverablePartPath, fileFormat } from "@alpacawork/contract";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { turnResources } from "@/data/turns";
import { formatClock, formatLogTime } from "@/domain/time";
import type { ChecklistViewerTarget } from "@/domain/viewer-target";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { AnnotatedDocument, AnnotatedImage, AnnotatedText, type MediaAnnotation } from "./AnnotatedMedia";
import { useDeliverableRead } from "./deliverable-data";
import { VerdictSquare } from "./DeliverableChecks";
import { deliverableTypeBadge, isProsePath } from "./DeliverablePartView";
import { useImageViewer, type SliderImage } from "./ImageSlider";
import { openDeliverableView } from "./stage-navigation";
import { CHECK_MARK, CHECK_TONE } from "./turns/Checklist";

type Verdict = z.infer<typeof checkItemHistory>["verdicts"][number];

function collectAreaAnnotations(verdict: Verdict, subjectDeliverable: string, tone: "ng" | "ok"): MediaAnnotation[] {
  const list: MediaAnnotation[] = [];
  for (const ev of verdict.evidence) {
    for (const part of ev.parts) {
      if (part.area_x != null && part.area_y != null && part.area_w != null && part.area_h != null) {
        if (!part.source_version || part.source_version.startsWith(`${subjectDeliverable}@`)) {
          list.push({
            id: `${ev.deliverable}@${ev.version}:${part.label}`,
            x: part.area_x,
            y: part.area_y,
            w: part.area_w,
            h: part.area_h,
            label: part.label,
            tone,
          });
        }
      }
    }
  }
  return list;
}

function findTextEvidence(verdict: Verdict): { url: string; label: string } | null {
  for (const ev of verdict.evidence) {
    for (const part of ev.parts) {
      if (part.kind !== "file" || !part.path) continue;
      const fmt = fileFormat(part.path);
      if (fmt?.kind === "image" || fmt?.kind === "video" || fmt?.kind === "audio") continue;
      return { url: deliverablePartPath(ev.deliverable, ev.version, part.label), label: part.label };
    }
  }
  return null;
}

function isImagePath(path: string | null | undefined) {
  return !!path && fileFormat(path)?.kind === "image";
}

function isTextPath(path: string | null | undefined) {
  if (!path) return false;
  const fmt = fileFormat(path);
  return fmt !== null && fmt.kind !== "image" && fmt.kind !== "video" && fmt.kind !== "audio";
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
}: {
  target: ChecklistViewerTarget & { item: string };
}) {
  const { t, i18n } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const images = useImageViewer();
  const narrow = useNarrow();

  const historyRead = useDeliverableRead(checkItemHistory, { task: target.task, check: target.item });
  const checklistRead = useQuery({
    ...turnResources.checklist(root, target.task, ""),
    enabled: !!root && !!target.task,
  });

  const verdicts = historyRead.data?.verdicts ?? [];
  const [selectedSeq, setSelectedSeq] = useState<number | undefined>(target.seq);
  const [historyOpen, setHistoryOpen] = useState<boolean>(!!target.seq);

  useEffect(() => {
    setSelectedSeq(target.seq);
    setHistoryOpen(!!target.seq);
  }, [target.task, target.item, target.seq]);

  const checklistItem = useMemo(() => {
    const groups = checklistRead.data?.checklist?.groups ?? [];
    for (const g of groups) {
      const found = g.items.find(it => it.id === target.item);
      if (found) return found;
    }
    return null;
  }, [checklistRead.data, target.item]);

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

  const slides: SliderImage[] = [];
  const pushSlide = (src: string, path: string, alt: string) => {
    if (slides.some(s => s.src === src)) return;
    slides.push({ id: src, path, alt, src });
  };
  if (activeEntry) {
    for (const s of activeEntry.verdict.subjects) {
      if (s.preview?.kind === "file" && isImagePath(s.preview.path)) {
        pushSlide(
          deliverablePartPath(s.deliverable, s.version, s.preview.label),
          s.preview.path!,
          `${s.name} · ${t("deliverable.version", { n: s.version })}`,
        );
      }
    }
    if (pairedComparison) {
      for (const s of [...pairedComparison.ng.subjects, ...pairedComparison.ok.subjects]) {
        if (s.preview?.kind === "file" && isImagePath(s.preview.path)) {
          pushSlide(
            deliverablePartPath(s.deliverable, s.version, s.preview.label),
            s.preview.path!,
            `${s.name} · ${t("deliverable.version", { n: s.version })}`,
          );
        }
      }
    }
  }
  const openImage = (from: HTMLElement, src: string) =>
    images.open(from, slides, Math.max(0, slides.findIndex(s => s.src === src)));

  const activeTextEvidence = activeEntry ? findTextEvidence(activeEntry.verdict) : null;
  const multipleDeliverablesInHistory = useMemo(() => {
    const ids = new Set<string>();
    for (const v of verdicts) {
      const s = v.subjects[0];
      if (s) ids.add(s.deliverable);
    }
    return ids.size > 1;
  }, [verdicts]);

  if (historyRead.isPending && !historyRead.data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-lit p-4">
        <RegionSkeleton shape="text" />
      </div>
    );
  }

  const primarySubject = activeEntry?.verdict.subjects[0] ?? null;
  const ngSubject = pairedComparison?.ng.subjects[0] ?? null;
  const okSubject = pairedComparison?.ok.subjects[0] ?? null;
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
    ? collectAreaAnnotations(pairedComparison.ng, ngSubject.deliverable, "ng")
    : activeEntry && primarySubject && activeEntry.verdict.kind === "ng"
      ? collectAreaAnnotations(activeEntry.verdict, primarySubject.deliverable, "ng")
      : [];

  const okMirrorAnnotations: MediaAnnotation[] = showSideBySideComparison && ngAnnotations.length > 0
    ? ngAnnotations.map(a => ({ ...a, id: `ok-${a.id}`, tone: "ok", label: t("deliverable.verdictOk") }))
    : [];

  const useDesktopSplit = !narrow;

  return (
    <div data-check-stage={`${target.task}/${target.item}`} className="flex min-h-0 flex-1 flex-col bg-lit text-ink">
      {/* Header: clean title + collapsible vertical history toggle, zero internal IDs */}
      <header className="flex-none border-b border-rule bg-lit px-4 py-2.5 narrow:px-3">
        <div className="flex min-h-9 items-center gap-2">
          <span className="flex shrink-0 items-center">
            {status === "ok" || status === "ng" ? (
              <VerdictSquare kind={status} />
            ) : (
              <Icon name={CHECK_MARK[status]} className={cn("size-4", CHECK_TONE[status])} />
            )}
          </span>
          <h2 className="m-0 min-w-0 flex-1 truncate text-base font-semibold leading-snug text-ink narrow:text-sm">
            {title}
          </h2>

          {verdicts.length > 1 && (
            <Button
              variant="quiet"
              data-check-history-toggle=""
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen(prev => !prev)}
              className={cn(
                "min-h-8 shrink-0 gap-1.5 border px-2.5 text-xs font-medium whitespace-nowrap narrow:min-h-11",
                historyOpen ? "border-ink bg-hover text-ink" : "border-rule text-soft hover:border-ink hover:text-ink",
              )}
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
            ? cn("grid overflow-hidden", showHistoryStrip ? "grid-cols-[minmax(12.5rem,14.5rem)_minmax(0,1fr)]" : "grid-cols-1")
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
                ? "h-full overflow-y-auto border-r border-rule"
                : "border-b border-rule pb-1",
            )}
          >
            <ol className="m-0 list-none p-0 py-1">
              {reversedVerdicts.map(({ verdict, round }) => {
                const isSelected = activeEntry?.verdict.seq === verdict.seq;
                const subj = verdict.subjects[0];
                const subjIsImg = subj?.preview?.kind === "file" && isImagePath(subj.preview.path);
                return (
                  <li key={verdict.seq}>
                    <button
                      type="button"
                      data-check-history-row={round}
                      aria-pressed={isSelected}
                      onClick={() => {
                        setSelectedSeq(verdict.seq);
                        if (narrow) setHistoryOpen(false);
                      }}
                      className={cn(
                        "flex min-h-11 w-full cursor-pointer items-center gap-2 border-l-2 px-2.5 py-1.5 text-left transition-colors hover:bg-hover",
                        isSelected ? "border-ink bg-hover" : "border-transparent",
                      )}
                    >
                      <span className="grid h-8 w-10 shrink-0 place-items-center overflow-hidden rounded-[3px] border border-rule bg-bg text-[10px] font-semibold text-muted">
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
                        </span>
                        <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted tabular-nums">
                          {subj && (
                            <span className="min-w-0 truncate">
                              {multipleDeliverablesInHistory ? `${subj.name} · ` : ""}
                              {t("deliverable.version", { n: subj.version })}
                            </span>
                          )}
                          <time className="ml-auto shrink-0">{formatClock(verdict.at)}</time>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </aside>
        )}

        <div className={cn("flex min-w-0 flex-col gap-3.5 p-4 narrow:p-3 narrow:pb-24", useDesktopSplit && "h-full overflow-y-auto")}>
          {isPastVerdict && activeEntry && latestEntry && (
            <div
              data-past-verdict-banner=""
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-lit-line bg-bg px-3 py-2 text-xs"
            >
              <span className="font-medium text-ink">
                {t("deliverable.viewingPastVerdict", {
                  n: activeEntry.round,
                  what: t(activeEntry.verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                })}
              </span>
              <Button
                variant="ref"
                className="min-h-8 px-1.5 text-xs narrow:min-h-11"
                onClick={() => setSelectedSeq(latestEntry.verdict.seq)}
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
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                  <VerdictSquare kind={activeEntry.verdict.kind} />
                  <span className={CHECK_TONE[activeEntry.verdict.kind]}>
                    {t("turns.checklist.timeline.nthResult", {
                      n: activeEntry.round,
                      what: t(activeEntry.verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                    })}
                  </span>
                </span>
                <time className="text-xs tabular-nums text-muted" dateTime={activeEntry.verdict.at}>
                  {formatLogTime(activeEntry.verdict.at, i18n.language)}
                </time>
                {pairedComparison && activeEntry.verdict.kind === "ok" && !isPastVerdict && (
                  <span
                    className={cn(
                      "rounded-xs border px-1.5 py-0.5 text-[11px] font-medium",
                      pairedComparison.addressed
                        ? "border-done/40 bg-done/10 text-done"
                        : "border-rule bg-bg text-muted",
                    )}
                  >
                    {t(pairedComparison.addressed ? "deliverable.addressedByNg" : "deliverable.nextChecked")}
                  </span>
                )}
                {primarySubject && (
                  <button
                    type="button"
                    data-open-inspected-deliverable=""
                    onClick={() => openDeliverableView(primarySubject.deliverable, { version: primarySubject.version })}
                    className="ml-auto inline-flex min-h-8 max-w-full cursor-pointer items-center gap-1 rounded-sm px-1.5 text-xs font-medium text-soft transition-colors hover:bg-hover hover:text-ink narrow:ml-0 narrow:min-h-11 narrow:w-full narrow:justify-between narrow:border narrow:border-rule narrow:px-2.5"
                  >
                    <span className="min-w-0 truncate">
                      {primarySubject.name} · {t("deliverable.version", { n: primarySubject.version })}
                    </span>
                    <Icon name="right" className="size-3.5 shrink-0 text-muted" />
                  </button>
                )}
              </div>

              {/* Reason callout */}
              {activeEntry.verdict.note && (
                <div
                  data-verdict-note={activeEntry.verdict.kind}
                  className={cn(
                    "rounded-r-md border-l-2 px-3 py-2 text-sm leading-relaxed text-ink",
                    activeEntry.verdict.kind === "ng"
                      ? "border-(--sent-back) bg-(--sent-back)/6"
                      : "border-done bg-done/6",
                  )}
                >
                  <p className="m-0 whitespace-pre-wrap wrap-anywhere">{activeEntry.verdict.note}</p>
                </div>
              )}

              {/* Visual / text inspection area */}
              {showSideBySideComparison && pairedComparison && ngSubject && okSubject ? (
                <div className="flex min-w-0 flex-col gap-2.5" data-ng-ok-compare="">
                  <div className={cn("grid gap-3", narrow ? "grid-cols-1" : "grid-cols-2")}>
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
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
                        compact={!narrow}
                        maxHeightClass={narrow ? "max-h-[26rem]" : "max-h-72"}
                        onZoom={el =>
                          openImage(
                            el,
                            deliverablePartPath(ngSubject.deliverable, ngSubject.version, ngSubject.preview!.label),
                          )
                        }
                      />
                      {pairedComparison.ng.note && (
                        <p className="m-0 rounded-r-sm border-l-2 border-(--sent-back) bg-(--sent-back)/6 px-2.5 py-1.5 text-xs leading-relaxed text-ink">
                          {pairedComparison.ng.note}
                        </p>
                      )}
                    </div>

                    <div className="flex min-w-0 flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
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
                        compact={!narrow}
                        maxHeightClass={narrow ? "max-h-[26rem]" : "max-h-72"}
                        onZoom={el =>
                          openImage(
                            el,
                            deliverablePartPath(okSubject.deliverable, okSubject.version, okSubject.preview!.label),
                          )
                        }
                      />
                    </div>
                  </div>
                </div>
              ) : primarySubject?.preview?.kind === "file" && isImagePath(primarySubject.preview.path) ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <AnnotatedImage
                    src={deliverablePartPath(primarySubject.deliverable, primarySubject.version, primarySubject.preview.label)}
                    alt={`${primarySubject.name} · ${t("deliverable.version", { n: primarySubject.version })}`}
                    annotations={ngAnnotations}
                    onZoom={el =>
                      openImage(
                        el,
                        deliverablePartPath(primarySubject.deliverable, primarySubject.version, primarySubject.preview!.label),
                      )
                    }
                  />
                </div>
              ) : primarySubject?.preview?.kind === "file" && isTextPath(primarySubject.preview.path) ? (
                isProsePath(primarySubject.preview.path) ? (
                  <AnnotatedDocument
                    url={deliverablePartPath(primarySubject.deliverable, primarySubject.version, primarySubject.preview.label)}
                    excerptUrl={activeTextEvidence?.url}
                    label={activeTextEvidence?.label}
                    tone={activeEntry.verdict.kind}
                  />
                ) : (
                  <AnnotatedText
                    url={deliverablePartPath(primarySubject.deliverable, primarySubject.version, primarySubject.preview.label)}
                    fileName={primarySubject.preview.path ?? primarySubject.preview.label}
                    excerptUrl={activeTextEvidence?.url}
                    label={activeTextEvidence?.label}
                    tone={activeEntry.verdict.kind}
                  />
                )
              ) : null}
            </>
          ) : (
            <p className="m-0 text-sm text-muted">{t("turns.checklist.status.unchecked")}</p>
          )}

          {/* Compact collapsible pass criteria & method */}
          {checklistItem && (
            <details className="border-t border-rule pt-2 text-xs text-soft">
              <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 font-medium text-muted hover:text-ink narrow:min-h-11">
                <Icon name="right" className="size-3.5" />
                <span>{t("turns.checklist.pass")}</span>
              </summary>
              <dl className="mt-2 mb-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                {checklistItem.pass.trim() !== checklistItem.text.trim() && (
                  <>
                    <dt className="text-muted">{t("turns.checklist.pass")}</dt>
                    <dd className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{checklistItem.pass}</dd>
                  </>
                )}
                {checklistItem.reason && (
                  <>
                    <dt className="text-muted">{t("turns.checklist.reasonLabel")}</dt>
                    <dd className="m-0 whitespace-pre-wrap wrap-anywhere text-ink">{checklistItem.reason}</dd>
                  </>
                )}
                <dt className="text-muted">{t("turns.checklist.howLabel")}</dt>
                <dd className="m-0 text-ink">{t(`turns.checklist.how.${checklistItem.how}`)}</dd>
              </dl>
            </details>
          )}
        </div>
      </div>

      {images.viewer}
    </div>
  );
}
