export type RestartPartInput = {
  label: string;
  role: "whole" | "change";
  kind: "file" | "url" | "pr" | "commit";
  path?: string | null;
  ref?: string | null;
  repo?: string | null;
  bound_version?: number;
};

export type RestartPromptLabels = {
  heading: (name: string, version: number) => string;
  boundCommitsHeading: (n: number) => string;
  carriedHeading: string;
  carriedFrom: (n: number) => string;
  unrestorableHeading: string;
  reasonLine: string;
};

export type RestartPromptInput = {
  deliverableName: string;
  version: number;
  parts: readonly RestartPartInput[];
  labels: RestartPromptLabels;
};

/**
 * Pure builder for the "Restart from here" request prompt.
 * Writes plain user-facing prose (deliverable name and version, no internal IDs
 * or CLI commands), listing non-file parts only when commits, carried-over links,
 * or unrestorable references exist, and ending with a reason prompt.
 */
export function buildDeliverableRestartPrompt({
  deliverableName,
  version,
  parts,
  labels,
}: RestartPromptInput): string {
  const whole = parts.filter(part => part.role === "whole");
  const boundCommits: RestartPartInput[] = [];
  const carried: RestartPartInput[] = [];
  const unrestorable: RestartPartInput[] = [];

  for (const part of whole) {
    if (part.kind === "file") continue;
    const isCarried = typeof part.bound_version === "number" && part.bound_version < version;
    if (part.kind === "commit") {
      if (isCarried) carried.push(part);
      else boundCommits.push(part);
    } else if (part.kind === "pr" && isCarried) {
      carried.push(part);
    } else {
      unrestorable.push(part);
    }
  }

  const sections: string[] = [labels.heading(deliverableName, version)];

  if (boundCommits.length > 0) {
    const lines = [
      labels.boundCommitsHeading(version),
      ...boundCommits.map(part => `  - ${part.label}: ${part.ref ?? ""}${part.repo ? ` (${part.repo})` : ""}`),
    ];
    sections.push(lines.join("\n"));
  }

  if (carried.length > 0) {
    const lines = [
      labels.carriedHeading,
      ...carried.map(part => {
        const origin = typeof part.bound_version === "number" ? ` [${labels.carriedFrom(part.bound_version)}]` : "";
        const repo = part.kind === "commit" && part.repo ? ` (${part.repo})` : "";
        return `  - ${part.label}: ${part.ref ?? ""}${repo}${origin}`;
      }),
    ];
    sections.push(lines.join("\n"));
  }

  if (unrestorable.length > 0) {
    const lines = [
      labels.unrestorableHeading,
      ...unrestorable.map(part => {
        const origin = typeof part.bound_version === "number" && part.bound_version < version
          ? ` [${labels.carriedFrom(part.bound_version)}]` : "";
        return `  - ${part.label}: ${part.ref ?? ""}${origin}`;
      }),
    ];
    sections.push(lines.join("\n"));
  }

  sections.push(labels.reasonLine);
  return sections.join("\n\n");
}
