import { describe, expect, it } from "vitest";
import { buildDeliverableRestartPrompt, type RestartPromptLabels } from "@/features/reader/deliverable-restart";

const LABELS: RestartPromptLabels = {
  heading: (name, n) => `Please restart from version ${n} of "${name}".`,
  boundCommitsHeading: n => `Commits bound at version ${n}:`,
  carriedHeading: "Commits and links carried over from earlier versions (may not have produced this version's files or images):",
  carriedFrom: n => `carried over from version ${n}`,
  unrestorableHeading: "Parts with no stored file or commit (cannot restore their state from that time):",
  reasonLine: "Reason for restarting: ",
};

describe("buildDeliverableRestartPrompt", () => {
  it("uses human-readable prose without CLI commands or file paths, keeping non-file part notes", () => {
    const prompt = buildDeliverableRestartPrompt({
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

    expect(prompt).toContain('Please restart from version 3 of "Settings screen".');
    expect(prompt).not.toContain("alpacawork deliverable export");
    expect(prompt).not.toContain("--based-on");
    expect(prompt).not.toContain("shots/settings-390.png");
    expect(prompt).not.toContain("crop-save");

    expect(prompt).toContain("Commits bound at version 3:");
    expect(prompt).toContain("- commit: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa (https://github.com/alpacakit/alpacawork)");

    expect(prompt).toContain("Commits and links carried over from earlier versions");
    expect(prompt).toContain("- base-commit: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb (https://github.com/alpacakit/alpacawork) [carried over from version 1]");
    expect(prompt).toContain("- pr: https://github.com/alpacakit/alpacawork/pull/88 [carried over from version 2]");

    expect(prompt).toContain("Parts with no stored file or commit");
    expect(prompt).toContain("- preview: https://preview.example.com/settings [carried over from version 1]");

    expect(prompt.endsWith("Reason for restarting: ")).toBe(true);
  });

  it("writes only the heading and reason line when only stored files exist", () => {
    const prompt = buildDeliverableRestartPrompt({
      deliverableName: "Report",
      version: 2,
      parts: [
        { label: "screen", role: "whole", kind: "file", path: "screen.png", bound_version: 2 },
      ],
      labels: LABELS,
    });

    expect(prompt).toBe('Please restart from version 2 of "Report".\n\nReason for restarting: ');
    expect(prompt).not.toContain("alpacawork deliverable export");
    expect(prompt).not.toContain("--based-on");
    expect(prompt).not.toContain("screen.png");
  });
});
