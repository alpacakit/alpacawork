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
  heading: (ref: string, name: string) => string;
  filesHeading: string;
  exportFolderPlaceholder: string;
  boundCommitsHeading: (n: number) => string;
  carriedHeading: string;
  carriedFrom: (n: number) => string;
  unrestorableHeading: string;
  basedOnInstruction: (ref: string) => string;
  reasonLine: string;
};

export type RestartPromptInput = {
  deliverableId: string;
  deliverableName: string;
  version: number;
  parts: readonly RestartPartInput[];
  labels: RestartPromptLabels;
};

/**
 * Pure builder for the "Restart from here" request prompt (Design Ch. 5).
 * Separates stored files (exported via CLI), commits bound at this version,
 * commits/PR links merely carried over from earlier versions, and parts whose
 * historical state cannot be restored, ending with the `--based-on` instruction
 * and a reason prompt for the user to complete.
 */
export function buildDeliverableRestartPrompt({
  deliverableId,
  deliverableName,
  version,
  parts,
  labels,
}: RestartPromptInput): string {
  const ref = `${deliverableId}@${version}`;
  const whole = parts.filter(part => part.role === "whole");
  const files = whole.filter(part => part.kind === "file");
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

  const sections: string[] = [labels.heading(ref, deliverableName)];

  if (files.length > 0) {
    const lines = [
      labels.filesHeading,
      `  alpacawork deliverable export ${ref} --to ${labels.exportFolderPlaceholder}`,
      ...files.map(part => `  - ${part.label}${part.path && part.path !== part.label ? ` (${part.path})` : ""}`),
    ];
    sections.push(lines.join("\n"));
  }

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

  sections.push(labels.basedOnInstruction(ref));
  sections.push(labels.reasonLine);
  return sections.join("\n\n");
}
