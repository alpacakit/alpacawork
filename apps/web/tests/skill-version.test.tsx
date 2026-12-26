import { describe, expect, it } from "vitest";
import { SKILL_OFFERS, type SkillJob, type SkillName, type SkillStatus } from "@alpacawork/contract";
import { asksToReplace, deriveSkillsSettingsView, skillState } from "@/domain/skill-version";

const OLD = "2026-11-02T00:00:00Z";
const NEW = "2026-11-20T00:00:00Z";
const offer = (name: SkillName) => SKILL_OFFERS.find(each => each.name === name)!;

function status(name: SkillName, over: Partial<SkillStatus> = {}): SkillStatus {
  const repo = offer(name).from.kind === "repo";
  return { name, installed: true, available: repo ? "unknown" : "yes", claudeLink: "ok", installedAt: repo ? OLD : null, updatesWithApp: !repo, ...over };
}
type Input = Parameters<typeof deriveSkillsSettingsView>[0];
function view(over: Partial<Record<SkillName, Partial<SkillStatus>>> = {}, input: Partial<Omit<Input, "latest">> & { latest?: Partial<Record<SkillName, string | null>> } = {}) {
  const { latest = {}, ...rest } = input;
  const derived = deriveSkillsSettingsView({
    offers: SKILL_OFFERS, statuses: SKILL_OFFERS.map(each => status(each.name, over[each.name])),
    latest: SKILL_OFFERS.filter(each => each.from.kind === "repo").map(each => ({ name: each.name, latestAt: each.name in latest ? latest[each.name]! : NEW })),
    job: null, sending: null, busy: false, ...rest,
  });
  return { ...derived, row: (name: SkillName) => derived.rows.find(row => row.offer.name === name)! };
}
const job = (finished: boolean, ...items: SkillJob["items"]): SkillJob => ({ id: "job", press: "update", finished, items });

describe("skillState", () => {
  const cases: [string, SkillName, Partial<SkillStatus>, string | null, string][] = [
    ["another item in the way, installed or not", "agent-browser", { installed: false, claudeLink: "conflict" }, NEW, "conflict"],
    ["not installed, whatever its link", "agent-browser", { installed: false, claudeLink: "missing" }, NEW, "absent"],
    ["not linked goes before being behind", "agent-browser", { claudeLink: "missing" }, NEW, "unlinked"],
    ["the latest not read goes before no recorded day", "agent-browser", { installedAt: null }, null, "unread"],
    ["no recorded day is not behind", "agent-browser", { installedAt: null }, NEW, "undated"],
    ["changed since installed", "agent-browser", {}, NEW, "behind"],
    ["the latest", "agent-browser", { installedAt: NEW }, NEW, "current"],
    ["no Claude Code on this PC", "agent-browser", { claudeLink: "none", installedAt: NEW }, NEW, "current"],
    ["bundled and placed by hand", "alpacawork-betterquality", { updatesWithApp: false }, null, "apart"],
    ["bundled and recorded", "alpacawork-betterquality", {}, null, "withApp"],
  ];
  it.each(cases)("%s", (_, name, over, latestAt, expected) => expect(skillState(status(name, over), offer(name), latestAt)).toBe(expected));
});

describe("deriveSkillsSettingsView", () => {
  it("updates together only what is known to be behind; one of unknown age stays installed with its own press", () => {
    const { bulk, row } = view({ "agent-desktop": { installedAt: null }, "alpacawork-modelpickoptimizer": { updatesWithApp: false }, "alpacawork-betterreport": { installed: false } });
    expect(bulk).toEqual({ kind: "available", count: 1, names: ["agent-browser"], disabled: false });
    expect(row("agent-browser")).toMatchObject({ group: "update", press: "update", action: { kind: "press" } });
    expect(row("agent-desktop")).toMatchObject({ group: "installed", press: "update", action: { kind: "press" } });
    expect(row("alpacawork-modelpickoptimizer")).toMatchObject({ group: "installed", press: "takeOver", action: { kind: "press" } });
    expect(row("alpacawork-betterquality")).toMatchObject({ group: "installed", action: { kind: "none" } });
    expect(row("alpacawork-betterreport")).toMatchObject({ group: "install", press: "install", action: { kind: "press" } });
  });

  it("asks before a press that replaces files whose install is not recorded, but not to try a stopped update again", () => {
    const unrecorded = { "agent-desktop": { installedAt: null }, "alpacawork-modelpickoptimizer": { updatesWithApp: false }, "alpacawork-betterquality": { claudeLink: "missing" } } as const;
    const { rows } = view(unrecorded);
    expect(rows.filter(asksToReplace).map(row => row.offer.name)).toEqual(["agent-desktop", "alpacawork-modelpickoptimizer"]);
    const stopped = view(unrecorded, { job: job(true, { name: "agent-desktop", state: "failed", reason: "timeout" }) });
    expect(asksToReplace(stopped.row("agent-desktop"))).toBe(false);
  });

  it("offers no press while another item is in the way, and does not repeat it as a failure", () => {
    const { row } = view({ "agent-browser": { installed: false, claudeLink: "conflict" } },
      { job: job(true, { name: "agent-browser", state: "failed", reason: "link_conflict" }) });
    expect(row("agent-browser")).toMatchObject({ group: "install", state: "conflict", failed: null, action: { kind: "none" } });
  });

  it("keeps a running or failed update with the updates though its recorded day is cleared", () => {
    const cleared = { "agent-browser": { installedAt: null }, "agent-desktop": { installedAt: NEW } };
    expect(view(cleared, { busy: true, job: job(false, { name: "agent-browser", state: "installing" }) }).row("agent-browser"))
      .toMatchObject({ group: "update", press: "update", action: { kind: "running" } });
    expect(view(cleared, { latest: { "agent-browser": null }, job: job(true, { name: "agent-browser", state: "failed", reason: "npm" }) }).row("agent-browser"))
      .toMatchObject({ group: "update", incompleteUpdate: true, action: { kind: "retry", disabled: false } });
  });

  it("leaves a row in the group it was pressed in until the screen is opened again", () => {
    const done = { "agent-browser": { installedAt: NEW } }, finished = job(true, { name: "agent-browser", state: "done" });
    expect(view(done, { job: finished, kept: new Map([["agent-browser", "update"]]) }).row("agent-browser")).toMatchObject({ group: "update", state: "current" });
    expect(view(done, { job: finished }).row("agent-browser").group).toBe("installed");
    // One of unknown age stays where it was while it runs, and is not told as an update of the whole group.
    const undated = view({ "agent-browser": { installedAt: null }, "agent-desktop": { installedAt: NEW } },
      { busy: true, job: job(false, { name: "agent-browser", state: "installing" }), kept: new Map([["agent-browser", "installed"]]) });
    expect(undated.row("agent-browser").group).toBe("installed");
    expect(undated.bulk).toBeNull();
  });

  it("follows an update of several from asking to its partial failure", () => {
    const sending = view({}, { sending: { press: "update", names: ["agent-browser", "agent-desktop"] }, busy: true });
    expect(sending.bulk).toEqual({ kind: "busy", done: 0, total: 2, progress: 0 });
    expect(sending.row("agent-desktop").action).toEqual({ kind: "waiting" });
    const kept = new Map([["agent-browser", "update"], ["agent-desktop", "update"]] as const);
    const running = view({ "agent-browser": { installedAt: NEW } }, { busy: true, kept,
      job: job(false, { name: "agent-browser", state: "done" }, { name: "agent-desktop", state: "installing" }) });
    expect(running.bulk).toEqual({ kind: "busy", done: 1, total: 2, progress: 0.5 });
    const failed = view({ "agent-browser": { installedAt: NEW }, "agent-desktop": { installedAt: null } }, { kept,
      job: job(true, { name: "agent-browser", state: "done" }, { name: "agent-desktop", state: "failed", reason: "timeout" }) });
    expect(failed.bulk).toEqual({ kind: "failed", doneCount: 1, failedCount: 1, failedNames: ["agent-desktop"] });
  });

  it("keeps offering the others while one updates, and leaves a failed install out of the updates", () => {
    expect(view({}, { busy: true, job: job(false, { name: "agent-browser", state: "installing" }) }).bulk)
      .toMatchObject({ kind: "available", disabled: true });
    const mixed = view({ "agent-browser": { installed: false } }, { job: { ...job(true, { name: "agent-browser", state: "failed", reason: "npm" }), press: "install" } });
    expect(mixed.bulk).toMatchObject({ kind: "available", names: ["agent-desktop"] });
    expect(mixed.row("agent-browser")).toMatchObject({ group: "install", press: "install", action: { kind: "retry" } });
  });

  it("tells a running or failed press by what was pressed, not by the state it left halfway", () => {
    const placed = { "agent-browser": { claudeLink: "missing" as const, installedAt: null } };
    expect(view(placed, { busy: true, job: { ...job(false, { name: "agent-browser", state: "installing" }), press: "install" } }).row("agent-browser"))
      .toMatchObject({ state: "unlinked", press: "install", action: { kind: "running" } });
    expect(view(placed, { job: { ...job(true, { name: "agent-browser", state: "failed", reason: "npm" }), press: "install" } }).row("agent-browser"))
      .toMatchObject({ state: "unlinked", press: "install", incompleteUpdate: false, action: { kind: "retry" } });
  });
});
