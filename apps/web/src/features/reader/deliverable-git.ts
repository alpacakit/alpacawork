import type { deliverableStoredPart } from "@alpacawork/contract";
import type { DeliverableDiffView } from "@/domain/viewer-target";

export type StoredPart = ReturnType<typeof deliverableStoredPart.parse>;
type GitReference = { kind: DeliverableDiffView["gitKind"]; ref: string; url?: string };

function pullRequest(ref: string, label: string): GitReference {
  const result: GitReference = { kind: "pr", ref: label };
  try {
    const url = new URL(ref);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return result;
    const githubPull = url.hostname === "github.com"
      ? /^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)(?:\/|$)/.exec(url.pathname)
      : null;
    if (githubPull) {
      return { kind: "pr", ref: `#${githubPull[3]}`, url: `https://github.com${githubPull[0].replace(/\/$/, "").toLowerCase()}` };
    }
    return { ...result, url: url.origin + url.pathname };
  } catch {
    return result;
  }
}

export function gitReference(part: StoredPart | undefined): GitReference | undefined {
  if (part?.kind === "commit" && part.ref) return { kind: "commit", ref: part.ref.slice(0, 7) };
  // A file with a reference holds that pull request's diff.
  if ((part?.kind === "pr" || part?.kind === "file") && part.ref) return pullRequest(part.ref, part.label);
}
