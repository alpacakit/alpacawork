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
  it("includes only behind installed repository skills in bulk updates, excluding absent, current, unknown-latest, and bundled skills", () => {
    const statuses = makeStatuses({
      askmeclearly: { installed: true, installedAt: OLD },
      doyourjob: { installed: true, installedAt: NEW },
      "agent-browser": { installed: false, installedAt: null },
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

    expect(view.updatableNames).toEqual(["askmeclearly"]);
    expect(view.bulk).toEqual({ kind: "available", count: 1, names: ["askmeclearly"], disabled: false });
    expect(view.rows.find(row => row.offer.name === "askmeclearly")?.action).toEqual({ kind: "update", disabled: false });
    expect(view.rows.find(row => row.offer.name === "doyourjob")?.action).toEqual({ kind: "done", label: "upToDate" });
    expect(view.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "install", disabled: false });
    expect(view.rows.find(row => row.offer.name === "agent-desktop")?.action).toEqual({ kind: "done", label: "installed" });
    expect(view.rows.find(row => row.offer.name === "alpacawork-betterquality")?.action).toEqual({ kind: "done", label: "installed" });
  });

  it("shows the current summary when all installed repository skills are up to date, and hides the bar when none are installed or latest is unknown", () => {
    const statuses = makeStatuses({
      askmeclearly: { installed: true, installedAt: NEW },
      doyourjob: { installed: true, installedAt: NEW },
      "agent-browser": { installed: false, installedAt: null },
      "agent-desktop": { installed: false, installedAt: null },
    });
    const allCurrent = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses,
      latest: makeLatest(),
      job: null,
      sendingNames: null,
      busy: false,
    });
    expect(allCurrent.updatableNames).toEqual([]);
    expect(allCurrent.bulk).toEqual({ kind: "current" });

    const unknownLatest = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses,
      latest: makeLatest({ doyourjob: null }),
      job: null,
      sendingNames: null,
      busy: false,
    });
    expect(unknownLatest.bulk).toBeNull();

    const noneInstalled = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses({
        askmeclearly: { installed: false, installedAt: null },
        doyourjob: { installed: false, installedAt: null },
        "agent-browser": { installed: false, installedAt: null },
        "agent-desktop": { installed: false, installedAt: null },
      }),
      latest: makeLatest(),
      job: null,
      sendingNames: null,
      busy: false,
    });
    expect(noneInstalled.bulk).toBeNull();
  });

  it("tracks sending and running bulk progress distinctly across done, installing, and waiting rows", () => {
    const statuses = makeStatuses();
    const sending = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses,
      latest: makeLatest(),
      job: null,
      sendingNames: ["askmeclearly", "doyourjob", "agent-browser"],
      busy: true,
    });
    expect(sending.bulk).toMatchObject({ kind: "busy", done: 0, total: 3, currentName: "askmeclearly", progress: 0 });
    expect(sending.rows.find(row => row.offer.name === "askmeclearly")?.action).toEqual({ kind: "installing", mode: "update" });
    expect(sending.rows.find(row => row.offer.name === "doyourjob")?.action).toEqual({ kind: "waiting" });
    expect(sending.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "waiting" });

    const job: SkillJob = {
      id: "job-1",
      finished: false,
      items: [
        { name: "askmeclearly", state: "done" },
        { name: "doyourjob", state: "installing" },
        { name: "agent-browser", state: "waiting" },
        { name: "agent-desktop", state: "waiting" },
      ],
    };
    const running = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses({ askmeclearly: { installed: true, installedAt: NEW } }),
      latest: makeLatest(),
      job,
      sendingNames: null,
      busy: true,
    });
    expect(running.bulk).toMatchObject({ kind: "busy", done: 1, total: 4, currentName: "doyourjob", progress: 0.25 });
    expect(running.rows.find(row => row.offer.name === "askmeclearly")?.action).toEqual({ kind: "done", label: "upToDate" });
    expect(running.rows.find(row => row.offer.name === "doyourjob")?.action).toEqual({ kind: "installing", mode: "update" });
    expect(running.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "waiting" });
  });

  it("keeps the bulk bar in disabled available state during a single-skill update when other updatable skills remain", () => {
    const job: SkillJob = {
      id: "job-single",
      finished: false,
      items: [{ name: "askmeclearly", state: "installing" }],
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
      count: 4,
      names: ["askmeclearly", "doyourjob", "agent-browser", "agent-desktop"],
      disabled: true,
    });
    expect(view.rows.find(row => row.offer.name === "askmeclearly")?.action).toEqual({ kind: "installing", mode: "update" });
    expect(view.rows.find(row => row.offer.name === "doyourjob")?.action).toEqual({ kind: "update", disabled: true });
  });

  it("exposes partial failure counts and retry targets for failed repository skills while keeping uninstalled failures out of bulk retry", () => {
    const partialJob: SkillJob = {
      id: "job-partial",
      finished: true,
      items: [
        { name: "askmeclearly", state: "done" },
        { name: "doyourjob", state: "failed", reason: "unreachable" },
        { name: "agent-browser", state: "done" },
        { name: "agent-desktop", state: "failed", reason: "timeout" },
      ],
    };
    const partial = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses({
        askmeclearly: { installedAt: NEW },
        doyourjob: { installedAt: null },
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
      doneCount: 2,
      failedCount: 2,
      failedNames: ["doyourjob", "agent-desktop"],
      retryHint: "details",
      disabled: false,
    });
    expect(partial.rows.find(row => row.offer.name === "doyourjob")?.action).toEqual({ kind: "retry", mode: "update", disabled: false });
    expect(partial.rows.find(row => row.offer.name === "doyourjob")?.incompleteUpdate).toBe(true);
    expect(partial.rows.find(row => row.offer.name === "askmeclearly")?.action).toEqual({ kind: "done", label: "upToDate" });
    expect(partial.rows.find(row => row.offer.name === "askmeclearly")?.incompleteUpdate).toBe(false);

    const allNetworkFail = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses({ doyourjob: { installedAt: null }, "agent-desktop": { installedAt: null } }),
      latest: makeLatest(),
      job: {
        id: "job-net",
        finished: true,
        items: [
          { name: "doyourjob", state: "failed", reason: "unreachable" },
          { name: "agent-desktop", state: "failed", reason: "npm" },
        ],
      },
      sendingNames: null,
      busy: false,
    });
    expect(allNetworkFail.bulk).toMatchObject({ kind: "failed", retryHint: "network" });

    // A failed install of an uninstalled skill must never appear as a bulk update failure.
    const installFailJob: SkillJob = {
      id: "job-install-fail",
      finished: true,
      items: [{ name: "agent-browser", state: "failed", reason: "npm" }],
    };
    const mixed = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses({
        askmeclearly: { installedAt: OLD },
        doyourjob: { installedAt: NEW },
        "agent-browser": { installed: false, installedAt: null },
        "agent-desktop": { installedAt: NEW },
      }),
      latest: makeLatest(),
      job: installFailJob,
      sendingNames: null,
      failedRequestNames: ["agent-browser"],
      busy: false,
    });
    expect(mixed.bulk).toEqual({ kind: "available", count: 1, names: ["askmeclearly"], disabled: false });
    expect(mixed.requestFailedForUpdate).toBe(false);
    expect(mixed.rows.find(row => row.offer.name === "agent-browser")?.action).toEqual({ kind: "retry", mode: "install", disabled: false });

    const updateRequestFail = deriveSkillsSettingsView({
      offers: SKILL_OFFERS,
      statuses: makeStatuses(),
      latest: makeLatest(),
      job: null,
      sendingNames: null,
      failedRequestNames: ["askmeclearly", "doyourjob"],
      busy: false,
    });
    expect(updateRequestFail.requestFailedForUpdate).toBe(true);
  });
});
