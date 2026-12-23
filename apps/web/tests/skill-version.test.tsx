import { describe, expect, it } from "vitest";
import { SKILL_OFFERS, type SkillJob, type SkillName, type SkillStatus } from "@alpacawork/contract";
import { deriveSkillsSettingsView, skillVersionState } from "@/domain/skill-version";

const repo = { bundled: false, installed: true };

const OLD = "2026-11-02T00:00:00Z";
const NEW = "2026-11-20T00:00:00Z";

function makeStatuses(overrides: Partial<Record<SkillName, Partial<SkillStatus>>> = {}): SkillStatus[] {
  return SKILL_OFFERS.map(offer => ({
    name: offer.name,
    installed: true,
    available: offer.from.kind === "bundled" ? "yes" : "unknown",
    claudeLink: "ok",
    installedAt: offer.from.kind === "repo" ? OLD : null,
    ...overrides[offer.name],
  }));
}

function makeLatest(overrides: Partial<Record<SkillName, string | null>> = {}) {
  return SKILL_OFFERS.filter(offer => offer.from.kind === "repo").map(offer => ({
    name: offer.name,
    latestAt: offer.name in overrides ? (overrides[offer.name] ?? null) : NEW,
  }));
}

describe("skillVersionState", () => {
  it("offers an update only when GitHub has changed the skill since it was installed", () => {
    expect(skillVersionState({ ...repo, installedAt: OLD, latestAt: NEW }).kind).toBe("behind");
    expect(skillVersionState({ ...repo, installedAt: NEW, latestAt: NEW }).kind).toBe("current");
  });
  it("offers an update when the installed day is not known, but not when the latest could not be read", () => {
    expect(skillVersionState({ ...repo, installedAt: null, latestAt: NEW }).kind).toBe("behind");
    expect(skillVersionState({ ...repo, installedAt: null, latestAt: null }).kind).toBe("installed");
  });
  it("never offers an update for a skill that comes with alpacawork", () => {
    expect(skillVersionState({ bundled: true, installed: true, installedAt: null, latestAt: NEW }).kind).toBe("installed");
    expect(skillVersionState({ bundled: true, installed: false, installedAt: null, latestAt: null }).kind).toBe("absent");
  });
});

describe("deriveSkillsSettingsView", () => {
  it("includes only behind installed repository skills in bulk updates, excluding unknown-latest and bundled skills", () => {
    const statuses = makeStatuses({
      "agent-browser": { installed: true, installedAt: OLD },
      "agent-desktop": { installed: true, installedAt: OLD },
      "alpacawork-betterquality": { installed: true, installedAt: null },
      "alpacawork-modelpickoptimizer": { installed: false, installedAt: null },
    });
    const latest = makeLatest({ "agent-desktop": null });

    const view = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses,
      latest,
      job: null,
      sendingNames: null,
      busy: false,
    });

    expect(view.updatableNames).toEqual(["agent-browser"]);
    expect(view.bulk).toEqual({ kind: "available", count: 1, names: ["agent-browser"], disabled: false });
    expect(view.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "update", disabled: false });
    expect(view.rows.find(row => row.offer.name === "agent-desktop")?.action).toEqual({ kind: "done", label: "installed" });
    expect(view.rows.find(row => row.offer.name === "alpacawork-betterquality")?.action).toEqual({ kind: "done", label: "installed" });
    expect(view.rows.find(row => row.offer.name === "alpacawork-modelpickoptimizer")?.action).toEqual({ kind: "install", disabled: false });
  });

  it("groups each skill by what it needs: an update (failed and running ones too), installing, or nothing", () => {
    const groups = (statuses: SkillStatus[], latest = makeLatest(), job: SkillJob | null = null) => Object.fromEntries(
      deriveSkillsSettingsView({ offers: SKILL_OFFERS, statuses, latest, job, sendingNames: null, busy: !!job && !job.finished })
        .rows.map(row => [row.offer.name, row.group]));
    const statuses = makeStatuses({ "agent-desktop": { installedAt: NEW }, "alpacawork-betterreport": { installed: false } });
    expect(groups(statuses)).toMatchObject({ "agent-browser": "update", "agent-desktop": "installed",
      "alpacawork-betterreport": "install", "alpacawork-betterquality": "installed" });
    // Without the latest read, an update that failed or runs still stands with the updates.
    const unread = makeLatest({ "agent-browser": null, "agent-desktop": null });
    expect(groups(statuses, unread)).toMatchObject({ "agent-browser": "installed" });
    expect(groups(statuses, unread, { id: "j", finished: true, items: [{ name: "agent-browser", state: "failed", reason: "npm" }] }))
      .toMatchObject({ "agent-browser": "update" });
    expect(groups(statuses, unread, { id: "j", finished: false, items: [{ name: "agent-browser", state: "installing" }] }))
      .toMatchObject({ "agent-browser": "update" });
  });

  it("tracks sending and running bulk progress distinctly across done, installing, and waiting rows", () => {
    const statuses = makeStatuses();
    const sending = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses,
      latest: makeLatest(),
      job: null,
      sendingNames: ["agent-browser", "agent-desktop"],
      busy: true,
    });
    expect(sending.bulk).toMatchObject({ kind: "busy", done: 0, total: 2, progress: 0 });
    expect(sending.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "installing", mode: "update" });
    expect(sending.rows.find(row => row.offer.name === "agent-desktop")?.action).toEqual({ kind: "waiting" });

    const job: SkillJob = {
      id: "job-1",
      finished: false,
      items: [
        { name: "agent-browser", state: "done" },
        { name: "agent-desktop", state: "installing" },
      ],
    };
    const running = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses({ "agent-browser": { installed: true, installedAt: NEW } }),
      latest: makeLatest(),
      job,
      sendingNames: null,
      busy: true,
    });
    expect(running.bulk).toMatchObject({ kind: "busy", done: 1, total: 2, progress: 0.5 });
    expect(running.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "done", label: "upToDate" });
    expect(running.rows.find(row => row.offer.name === "agent-desktop")?.action).toEqual({ kind: "installing", mode: "update" });
  });

  it("keeps the bulk bar in disabled available state during a single-skill update when other updatable skills remain", () => {
    const job: SkillJob = {
      id: "job-single",
      finished: false,
      items: [{ name: "agent-browser", state: "installing" }],
    };
    const view = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses(),
      latest: makeLatest(),
      job,
      sendingNames: null,
      busy: true,
    });
    expect(view.bulk).toEqual({
      kind: "available",
      count: 2,
      names: ["agent-browser", "agent-desktop"],
      disabled: true,
    });
    expect(view.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "installing", mode: "update" });
    expect(view.rows.find(row => row.offer.name === "agent-desktop")?.action).toEqual({ kind: "update", disabled: true });
  });

  it("exposes partial failure counts and retry targets for failed repository skills while keeping uninstalled failures out of bulk retry", () => {
    const partialJob: SkillJob = {
      id: "job-partial",
      finished: true,
      items: [
        { name: "agent-browser", state: "done" },
        { name: "agent-desktop", state: "failed", reason: "timeout" },
      ],
    };
    const partial = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses({
        "agent-browser": { installedAt: NEW },
        "agent-desktop": { installedAt: null },
      }),
      latest: makeLatest(),
      job: partialJob,
      sendingNames: null,
      busy: false,
    });
    expect(partial.bulk).toEqual({
      kind: "failed",
      doneCount: 1,
      failedCount: 1,
      failedNames: ["agent-desktop"],
      disabled: false,
    });
    expect(partial.rows.find(row => row.offer.name === "agent-desktop")?.action).toEqual({ kind: "retry", mode: "update", disabled: false });
    expect(partial.rows.find(row => row.offer.name === "agent-desktop")?.incompleteUpdate).toBe(true);
    expect(partial.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "done", label: "upToDate" });
    expect(partial.rows.find(row => row.offer.name === "agent-browser")?.incompleteUpdate).toBe(false);

    // A failed install of an uninstalled skill must never appear as a bulk update failure.
    const installFailJob: SkillJob = {
      id: "job-install-fail",
      finished: true,
      items: [{ name: "agent-browser", state: "failed", reason: "npm" }],
    };
    const mixed = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses({
        "agent-browser": { installed: false, installedAt: null },
        "agent-desktop": { installedAt: OLD },
      }),
      latest: makeLatest(),
      job: installFailJob,
      sendingNames: null,
      failedRequestNames: ["agent-browser"],
      busy: false,
    });
    expect(mixed.bulk).toEqual({ kind: "available", count: 1, names: ["agent-desktop"], disabled: false });
    expect(mixed.requestFailedForUpdate).toBe(false);
    expect(mixed.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "retry", mode: "install", disabled: false });

    const updateRequestFail = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses(),
      latest: makeLatest(),
      job: null,
      sendingNames: null,
      failedRequestNames: ["agent-browser", "agent-desktop"],
      busy: false,
    });
    expect(updateRequestFail.requestFailedForUpdate).toBe(true);
  });
});
