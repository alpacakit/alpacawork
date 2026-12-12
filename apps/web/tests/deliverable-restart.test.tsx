import { describe, expect, it } from "vitest";
import { buildDeliverableRestartPrompt, type RestartPromptLabels } from "@/features/reader/deliverable-restart";

const LABELS: RestartPromptLabels = {
  heading: (ref, name) => `Please restart from ${ref} (${name}).`,
  filesHeading: "Stored files (extract into an empty folder):",
  exportFolderPlaceholder: "<empty-dir>",
  boundCommitsHeading: n => `Commits bound at version ${n}:`,
  carriedHeading: "Commits and links carried over from earlier versions (may not have produced this version's files or images):",
  carriedFrom: n => `carried over from version ${n}`,
  unrestorableHeading: "Parts with no stored file or commit (cannot restore their state from that time):",
  basedOnInstruction: ref => `When adding the new version after restarting, pass --based-on ${ref}.`,
  reasonLine: "Reason for restarting: ",
};

describe("buildDeliverableRestartPrompt", () => {
  it("separates stored files, bound commits, carried-over commits/PRs, and unrestorable URLs", () => {
    const prompt = buildDeliverableRestartPrompt({
      deliverableId: "D12",
      deliverableName: "Settings screen",
      version: 3,
      parts: [
        { label: "390px", role: "whole", kind: "file", path: "shots/settings-390.png", bound_version: 3 },
        { label: "1280px", role: "whole", kind: "file", path: "shots/settings-1280.png", bound_version: 2 },
        { label: "crop-save", role: "change", kind: "file", path: "shots/crop-save.png", bound_version: 3 },
        { label: "commit", role: "whole", kind: "commit", ref: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", repo: "https://github.com/alpacakit/alpacawork", bound_version: 3 },
        { label: "base-commit", role: "whole", kind: "commit", ref: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", repo: "https://github.com/alpacakit/alpacawork", bound_version: 1 },
        { label: "pr", role: "whole", kind: "pr", ref: "https://github.com/alpacakit/alpacawork/pull/88", bound_version: 2 },
        { label: "preview", role: "whole", kind: "url", ref: "https://preview.example.com/settings", bound_version: 1 },
      ],
      labels: LABELS,
    });

    expect(prompt).toContain("Please restart from D12@3 (Settings screen).");
    expect(prompt).toContain("alpacawork deliverable export D12@3 --to <empty-dir>");
    expect(prompt).toContain("- 390px (shots/settings-390.png)");
    expect(prompt).toContain("- 1280px (shots/settings-1280.png)");
    expect(prompt).not.toContain("crop-save");

    expect(prompt).toContain("Commits bound at version 3:");
    expect(prompt).toContain("- commit: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa (https://github.com/alpacakit/alpacawork)");

    expect(prompt).toContain("Commits and links carried over from earlier versions");
    expect(prompt).toContain("- base-commit: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb (https://github.com/alpacakit/alpacawork) [carried over from version 1]");
    expect(prompt).toContain("- pr: https://github.com/alpacakit/alpacawork/pull/88 [carried over from version 2]");

    expect(prompt).toContain("Parts with no stored file or commit");
    expect(prompt).toContain("- preview: https://preview.example.com/settings [carried over from version 1]");

    expect(prompt).toContain("--based-on D12@3");
    expect(prompt.endsWith("Reason for restarting: ")).toBe(true);
  });

  it("omits empty sections when only files exist", () => {
    const prompt = buildDeliverableRestartPrompt({
      deliverableId: "D4",
      deliverableName: "Report",
      version: 2,
      parts: [
        { label: "report.md", role: "whole", kind: "file", path: "report.md", bound_version: 2 },
      ],
      labels: LABELS,
    });

    expect(prompt).toContain("alpacawork deliverable export D4@2 --to <empty-dir>");
    expect(prompt).toContain("- report.md");
    expect(prompt).not.toContain("Commits bound at");
    expect(prompt).not.toContain("carried over from earlier versions");
    expect(prompt).not.toContain("Parts with no stored file or commit");
    expect(prompt).toContain("--based-on D4@2");
  });
});
