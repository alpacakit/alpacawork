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

/** Single rule deciding whether an evidence part bound to `source_version` applies to the inspected deliverable/version. */
function matchesSubjectVersion(
  sourceVersion: string | null | undefined,
  subjectDeliverable?: string,
  subjectVersion?: number,
): boolean {
  if (!sourceVersion || !subjectDeliverable) return true;
  if (subjectVersion != null) return sourceVersion === `${subjectDeliverable}@${subjectVersion}`;
  return sourceVersion.startsWith(`${subjectDeliverable}@`);
}

/**
 * Single authoritative extractor for visual area annotations (area_x/y/w/h)
 * belonging to a subject deliverable, shared by DeliverableStage and CheckStage.
 */
export function collectAreaAnnotations(
  verdicts: readonly VerdictWithEvidence[],
  subjectDeliverable: string,
  tone: "ng" | "ok",
  subjectVersion?: number,
): MediaAnnotation[] {
  const out: MediaAnnotation[] = [];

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
        if (!matchesSubjectVersion(part.source_version, subjectDeliverable, subjectVersion)) continue;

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
  subjectDeliverable?: string,
  subjectVersion?: number,
): TextHighlight | null {
  for (const verdict of verdicts) {
    for (const ev of verdict.evidence) {
      for (const part of ev.parts) {
        if (part.kind !== "file" || !part.path) continue;
        if (!matchesSubjectVersion(part.source_version, subjectDeliverable, subjectVersion)) continue;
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

/** A verdict belongs to the version that was checked, even after a newer version passes. */
export function versionEvidence(checks: z.infer<typeof deliverableChecks> | undefined, id: string, version?: number) {
  const ngVerdicts = version && checks ? checks.items.flatMap(({ task, item, text, verdicts }) =>
    verdicts.filter(v => v.version === version && v.kind === "ng").map(v => ({ task, item, text, ...v })),
  ) : [];
  return {
    ngVerdicts,
    imageAnnotations: collectAreaAnnotations(ngVerdicts, id, "ng", version),
    textHighlight: findTextEvidence(ngVerdicts, "ng", id, version),
  };
}
