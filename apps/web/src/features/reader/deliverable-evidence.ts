import { deliverablePartPath, fileFormat } from "@alpacawork/contract";
import type { deliverableChecks } from "@alpacawork/contract";
import type { z } from "zod";
import type { MediaAnnotation } from "./AnnotatedMedia";
import type { TextHighlight } from "./DeliverablePartView";

export type EvidencePartRef = {
  label: string;
  kind: string;
  path?: string | null;
  source_version?: string | null;
  source_label?: string | null;
  area_x?: number | null;
  area_y?: number | null;
  area_w?: number | null;
  area_h?: number | null;
};

export type EvidenceVersionRef = {
  deliverable: string;
  version: number;
  parts: readonly EvidencePartRef[];
};

export type VerdictWithEvidence = {
  item?: string;
  evidence: readonly EvidenceVersionRef[];
};

/**
 * Single authoritative extractor for visual area annotations (area_x/y/w/h)
 * belonging to a subject deliverable, shared by DeliverableStage and CheckStage.
 */
export function collectAreaAnnotations(
  verdicts: readonly VerdictWithEvidence[],
  subjectDeliverable: string,
  tone: "ng" | "ok",
  subjectVersion?: number,
  targetPartLabel?: string,
): MediaAnnotation[] {
  const out: MediaAnnotation[] = [];
  const exactVersionKey = subjectVersion != null ? `${subjectDeliverable}@${subjectVersion}` : null;
  const deliverablePrefix = `${subjectDeliverable}@`;

  for (const verdict of verdicts) {
    for (const ev of verdict.evidence) {
      for (const part of ev.parts) {
        if (
          part.area_x == null ||
          part.area_y == null ||
          part.area_w == null ||
          part.area_h == null
        ) {
          continue;
        }
        const matchesSubject =
          !part.source_version ||
          (exactVersionKey !== null
            ? part.source_version === exactVersionKey
            : part.source_version.startsWith(deliverablePrefix));
        if (!matchesSubject) continue;
        // Coordinates were measured on one specific whole part; never project them onto a different part.
        if (targetPartLabel && part.source_label && part.source_label !== targetPartLabel) continue;

        const baseId = `${ev.deliverable}@${ev.version}:${part.label}`;
        out.push({
          id: verdict.item ? `${verdict.item}:${baseId}` : baseId,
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
  return out;
}

/**
 * Single authoritative extractor for the first non-media text evidence excerpt
 * attached to one or more verdicts, shared by DeliverableStage and CheckStage.
 */
export function findTextEvidence(
  verdicts: readonly VerdictWithEvidence[],
  tone: "ng" | "ok",
): TextHighlight | null {
  for (const verdict of verdicts) {
    for (const ev of verdict.evidence) {
      for (const part of ev.parts) {
        if (part.kind !== "file" || !part.path) continue;
        const fmt = fileFormat(part.path);
        if (fmt?.kind === "image" || fmt?.kind === "video" || fmt?.kind === "audio") continue;
        return {
          excerptUrl: deliverablePartPath(ev.deliverable, ev.version, part.label),
          label: part.label,
          tone,
        };
      }
    }
  }
  return null;
}

export function finalVerdictKind(v: { role?: unknown; kind?: unknown; final?: unknown }): "ok" | "ng" | null {
  if (v.role !== "subject" || v.final !== true) return null;
  return v.kind === "ok" || v.kind === "ng" ? v.kind : null;
}

export function hasActiveNg(
  verdicts: readonly { role?: unknown; kind?: unknown; final?: unknown; inEffect?: unknown }[],
): boolean {
  return verdicts.some(v => finalVerdictKind(v) === "ng" && v.inEffect === true);
}

/**
 * Each checklist item has one final result per subject deliverable version. The red band and area marks use only
 * results that still decide the item's current state; the previous side of a comparison shows every final NG result
 * for that version. Evidence versions carry no results.
 */
export function versionEvidence(
  checks: z.infer<typeof deliverableChecks> | undefined,
  id: string,
  version?: number,
  scope: "active" | "final" = "active",
) {
  const ngVerdicts = version && checks ? checks.items.flatMap(({ task, item, text, path, verdicts }) =>
    verdicts.filter(v => v.version === version && v.kind === "ng" && v.final &&
      (scope === "final" || v.inEffect)).map(v => ({ task, item, text, path, ...v })),
  ) : [];
  const annotationsForLabel = (partLabel: string): MediaAnnotation[] =>
    collectAreaAnnotations(ngVerdicts, id, "ng", version, partLabel);
  return {
    ngVerdicts,
    annotationsForLabel,
    textHighlight: findTextEvidence(ngVerdicts, "ng"),
  };
}
