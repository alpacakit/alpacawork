import { useTranslation } from "react-i18next";
import type { z } from "zod";
import {
  deliverableChecks,
  deliverablePartPath,
  fileFormat,
  type deliverableCheckEvidence,
  type deliverableCheckVerdict,
} from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { formatLogTime } from "@/domain/time";
import { cn } from "@/lib/utils";
import { useDeliverableRead } from "./deliverable-data";
import { useImageViewer, type SliderImage } from "./ImageSlider";

type Verdict = z.infer<typeof deliverableCheckVerdict>;
type EvidenceVersion = z.infer<typeof deliverableCheckEvidence>;

type VerdictEntry =
  | { kind: "pair"; ng: Verdict; ok: Verdict | null; addressed: boolean }
  | { kind: "ok"; ok: Verdict };

/** Filled rounded square verdict mark, distinct from circular report marks. */
export function VerdictSquare({ kind }: { kind: "ok" | "ng" }) {
  return (
    <span
      aria-hidden
      data-verdict-square={kind}
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-[3px] text-lit",
        kind === "ok" ? "bg-done" : "bg-(--sent-back)",
      )}
    >
      <svg
        viewBox="0 0 12 12"
        className="size-2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={kind === "ok" ? "M2.5 6.25 5 8.5l4.5-5" : "M3 3l6 6M9 3 3 9"} />
      </svg>
    </span>
  );
}

function pairVerdicts(verdicts: readonly Verdict[]): VerdictEntry[] {
  const entries: VerdictEntry[] = [];
  let pendingNg: Verdict | null = null;
  for (const verdict of verdicts) {
    if (verdict.kind === "ng") {
      if (pendingNg) entries.push({ kind: "pair", ng: pendingNg, ok: null, addressed: false });
      pendingNg = verdict;
    } else if (pendingNg) {
      entries.push({
        kind: "pair",
        ng: pendingNg,
        ok: verdict,
        addressed: pendingNg.addressedBy.includes(verdict.version),
      });
      pendingNg = null;
    } else {
      entries.push({ kind: "ok", ok: verdict });
    }
  }
  if (pendingNg) entries.push({ kind: "pair", ng: pendingNg, ok: null, addressed: false });
  return entries;
}

function EvidenceStrip({
  evidence,
  openImage,
}: {
  evidence: readonly EvidenceVersion[];
  openImage: (from: HTMLElement, url: string) => void;
}) {
  const { t } = useTranslation("reader");
  const items = evidence.flatMap(ev => ev.parts.map(part => ({ ev, part })));
  if (!items.length) return null;
  return (
    <div className="mt-2 border-t border-rule pt-2">
      <div className="mb-1.5 text-xs font-medium text-soft">{t("deliverable.evidence")}</div>
      <div className="flex flex-wrap gap-2">
        {items.map(({ ev, part }) => {
          const url = deliverablePartPath(ev.deliverable, ev.version, part.label);
          const isImage = part.kind === "file" && !!part.path && fileFormat(part.path)?.kind === "image";
          if (isImage) {
            return (
              <button
                key={`${ev.deliverable}@${ev.version}:${part.label}`}
                type="button"
                onClick={event => openImage(event.currentTarget, url)}
                className="group flex flex-col items-start gap-1 rounded-sm border border-rule bg-bg p-1.5 text-left hover:border-ink"
              >
                <img
                  src={url}
                  alt={part.label}
                  className="max-h-20 max-w-44 rounded-[2px] object-contain"
                />
                <span className="max-w-48 truncate text-xs text-muted group-hover:text-ink">
                  {part.label}
                  {part.source_label ? ` (${part.source_label})` : ""}
                </span>
              </button>
            );
          }
          return (
            <a
              key={`${ev.deliverable}@${ev.version}:${part.label}`}
              href={url}
              target="_blank"
              rel="noreferrer"
              className="inline-link flex min-h-9 items-center gap-1 rounded-sm border border-rule px-2 py-1 text-xs"
            >
              <Icon name="file" className="size-3.5" />
              <span>{part.label}</span>
            </a>
          );
        })}
      </div>
    </div>
  );
}

function VerdictCard({
  deliverableId,
  verdict,
  relation,
  onOpenVersion,
  openImage,
}: {
  deliverableId: string;
  verdict: Verdict;
  relation?: "addressed" | "next";
  onOpenVersion: (n: number) => void;
  openImage: (from: HTMLElement, url: string) => void;
}) {
  const { t, i18n } = useTranslation("reader");
  const preview = verdict.preview;
  const previewUrl = preview?.kind === "file" ? deliverablePartPath(deliverableId, verdict.version, preview.label) : null;
  const previewIsImage = preview?.kind === "file" && !!preview.path && fileFormat(preview.path)?.kind === "image";

  return (
    <article
      data-check-verdict={verdict.kind}
      data-verdict-relation={relation}
      className={cn(
        "flex min-w-0 flex-col rounded-md border p-2.5",
        verdict.kind === "ng" ? "border-(--sent-back)/40 bg-bg/40" : "border-done/40 bg-bg/40",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
          <VerdictSquare kind={verdict.kind} />
          <span className={verdict.kind === "ok" ? "text-done" : "text-(--sent-back)"}>
            {t(verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg")}
          </span>
        </span>
        <Button
          variant="ref"
          className="min-h-8 min-w-8 px-1.5 text-sm font-semibold narrow:min-h-11"
          onClick={() => onOpenVersion(verdict.version)}
        >
          {t("deliverable.version", { n: verdict.version })}
        </Button>
        {relation && (
          <span
            data-causal-badge={relation}
            className={cn(
              "rounded-sm border px-1.5 py-0.5 text-xs font-medium",
              relation === "addressed"
                ? "border-done/40 bg-done/10 text-done"
                : "border-rule bg-well text-soft",
            )}
          >
            {t(relation === "addressed" ? "deliverable.addressedByNg" : "deliverable.nextChecked")}
          </span>
        )}
        <time className="ml-auto text-xs tabular-nums text-muted" dateTime={verdict.at}>
          {formatLogTime(verdict.at, i18n.language)}
        </time>
      </div>

      {verdict.note && (
        <p className="mt-1.5 mb-0 whitespace-pre-wrap wrap-anywhere text-sm text-ink">{verdict.note}</p>
      )}

      {preview && previewUrl && previewIsImage && (
        <button
          type="button"
          className="mt-2 block w-full cursor-zoom-in overflow-hidden rounded-sm border border-rule bg-lit p-1"
          onClick={event => openImage(event.currentTarget, previewUrl)}
        >
          <img
            src={previewUrl}
            alt={`${preview.label} · ${t("deliverable.version", { n: verdict.version })}`}
            className="mx-auto block max-h-40 max-w-full object-contain"
          />
        </button>
      )}

      {preview && (!previewUrl || !previewIsImage) && (
        <div className="mt-2 rounded-sm border border-rule bg-lit px-2 py-1.5 text-xs text-muted">
          {preview.label}: {preview.path ?? preview.ref ?? ""}
        </div>
      )}

      <EvidenceStrip evidence={verdict.evidence} openImage={openImage} />
    </article>
  );
}

export function DeliverableChecks({
  id,
  onSelectVersion,
}: {
  id: string;
  onSelectVersion: (n: number) => void;
}) {
  const { t } = useTranslation("reader");
  const images = useImageViewer();
  const read = useDeliverableRead(deliverableChecks, { id, checks: "true" });

  if (read.isPending) return <div className="py-4 text-sm text-muted">…</div>;
  if (read.error) return <div className="py-4 text-sm text-error">{read.error.message}</div>;
  const items = read.data?.items ?? [];
  if (!items.length) {
    return <div className="py-4 text-sm text-muted">{t("deliverable.checksEmpty")}</div>;
  }

  const slides: SliderImage[] = [];
  const seenUrls = new Set<string>();
  const pushSlide = (url: string, path: string, alt: string) => {
    if (seenUrls.has(url)) return;
    seenUrls.add(url);
    slides.push({ id: url, path, alt, src: url });
  };
  for (const item of items) {
    for (const verdict of item.verdicts) {
      if (verdict.preview?.kind === "file" && verdict.preview.path && fileFormat(verdict.preview.path)?.kind === "image") {
        pushSlide(
          deliverablePartPath(id, verdict.version, verdict.preview.label),
          verdict.preview.path,
          `${verdict.preview.label} · ${t("deliverable.version", { n: verdict.version })}`,
        );
      }
      for (const ev of verdict.evidence) {
        for (const part of ev.parts) {
          if (part.kind === "file" && part.path && fileFormat(part.path)?.kind === "image") {
            pushSlide(
              deliverablePartPath(ev.deliverable, ev.version, part.label),
              part.path,
              `${part.label} (${t("deliverable.evidence")})`,
            );
          }
        }
      }
    }
  }
  const openImage = (from: HTMLElement, url: string) =>
    images.open(from, slides, Math.max(0, slides.findIndex(slide => slide.src === url)));

  return (
    <div data-deliverable-checks={id} className="my-2.5 flex flex-col gap-4">
      {items.map(group => {
        const entries = pairVerdicts(group.verdicts);
        const latest = group.verdicts.at(-1);
        return (
          <section key={`${group.task}:${group.item}`} className="flex flex-col gap-2.5 border-b border-rule pb-4 last:border-b-0">
            <header className="flex flex-wrap items-center gap-2">
              {latest && <VerdictSquare kind={latest.kind} />}
              <span className="font-mono text-xs text-muted">{group.item}</span>
              <h4 className="m-0 min-w-0 flex-1 text-sm font-semibold text-ink">{group.text}</h4>
            </header>
            <div className="flex flex-col gap-3">
              {entries.map(entry => {
                if (entry.kind === "ok") {
                  return (
                    <div key={entry.ok.seq} className="grid grid-cols-1">
                      <VerdictCard
                        deliverableId={id}
                        verdict={entry.ok}
                        onOpenVersion={onSelectVersion}
                        openImage={openImage}
                      />
                    </div>
                  );
                }
                return (
                  <div
                    key={`${entry.ng.seq}-${entry.ok?.seq ?? "pending"}`}
                    className="grid grid-cols-2 gap-3 narrow:grid-cols-1"
                  >
                    <VerdictCard
                      deliverableId={id}
                      verdict={entry.ng}
                      onOpenVersion={onSelectVersion}
                      openImage={openImage}
                    />
                    {entry.ok ? (
                      <VerdictCard
                        deliverableId={id}
                        verdict={entry.ok}
                        relation={entry.addressed ? "addressed" : "next"}
                        onOpenVersion={onSelectVersion}
                        openImage={openImage}
                      />
                    ) : (
                      <div className="flex items-center justify-center rounded-md border border-dashed border-rule p-4 text-sm text-muted">
                        {t("deliverable.awaitingOk")}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      {images.viewer}
    </div>
  );
}
