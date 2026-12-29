import { describe, expect, it } from "vitest";
import { SKILL_OFFERS, type SkillJob, type SkillName, type SkillStatus } from "@alpacawork/contract";
import { asksToReplace, deriveSkillsSettingsView, skillState } from "@/domain/skill-version";

const OLD = "2026-11-02T00:00:00Z";
const NEW = "2026-11-20T00:00:00Z";
const offer = (name: SkillName) => SKILL_OFFERS.find(each => each.name === name)!;

function status(name: SkillName, over: Partial<SkillStatus> = {}): SkillStatus {
  const repo = offer(name).from.kind === "repo";
  return { name, installed: true, available: repo ? "unknown" : "yes", claudeLink: "ok", installedAt: repo ? OLD : null, updatesWithApp: !repo, asBundled: !repo, failed: null, ...over };
}
type Input = Parameters<typeof deriveSkillsSettingsView>[0];
function view(over: Partial<Record<SkillName, Partial<SkillStatus>>> = {}, input: Partial<Omit<Input, "latest">> & { latest?: Partial<Record<SkillName, string | null>> } = {}) {
  const { latest = {}, ...rest } = input;
  const derived = deriveSkillsSettingsView({
    offers: SKILL_OFFERS, statuses: SKILL_OFFERS.map(each => status(each.name, over[each.name])),
    latest: SKILL_OFFERS.filter(each => each.from.kind === "repo").map(each => ({ name: each.name, latestAt: each.name in latest ? latest[each.name]! : NEW })),
    job: null, sending: null, busy: false, checking: false, checked: true, ...rest,
  });
  const rows = [...derived.own, ...derived.thirdParty];
  return { ...derived, rows, row: (name: SkillName) => rows.find(row => row.offer.name === name)! };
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
    ["bundled and recorded, with the files alpacawork carries", "alpacawork-betterquality", {}, null, "current"],
    ["bundled and recorded, with other files", "alpacawork-betterquality", { asBundled: false }, null, "differs"],
  ];
  it.each(cases)("%s", (_, name, over, latestAt, expected) => expect(skillState(status(name, over), offer(name), latestAt)).toBe(expected));
});

describe("deriveSkillsSettingsView", () => {
  it("updates together only what is known to be behind; one alone, or of unknown age, has its own press", () => {
    expect(view().bulk).toEqual({ kind: "available", names: ["agent-browser", "agent-desktop"], disabled: false });
    const { bulk, row } = view({ "agent-desktop": { installedAt: null }, "alpacawork-modelpickoptimizer": { updatesWithApp: false }, "alpacawork-betterreport": { installed: false } });
    expect(bulk).toBeNull();
    expect(row("agent-browser")).toMatchObject({ press: "update", action: { kind: "press" } });
    expect(row("agent-desktop")).toMatchObject({ press: "update", action: { kind: "press" } });
    expect(row("alpacawork-modelpickoptimizer")).toMatchObject({ press: "takeOver", action: { kind: "press" } });
    expect(row("alpacawork-betterquality")).toMatchObject({ action: { kind: "none" } });
    expect(view({ "alpacawork-betterquality": { asBundled: false } }).row("alpacawork-betterquality")).toMatchObject({ state: "differs", press: "takeOver", action: { kind: "press" } });
    expect(row("alpacawork-betterreport")).toMatchObject({ press: "install", action: { kind: "press" } });
  });

  it("asks before a press that replaces files whose install is not recorded, but not to try a stopped update again", () => {
    const unrecorded = { "agent-desktop": { installedAt: null }, "alpacawork-modelpickoptimizer": { updatesWithApp: false }, "alpacawork-betterquality": { claudeLink: "missing" } } as const;
    const { rows } = view(unrecorded);
    expect(rows.filter(asksToReplace).map(row => row.offer.name)).toEqual(["alpacawork-modelpickoptimizer", "agent-desktop"]);
    const stopped = view(unrecorded, { job: job(true, { name: "agent-desktop", state: "failed", reason: "timeout" }) });
    expect(asksToReplace(stopped.row("agent-desktop"))).toBe(false);
  });

  it("keeps every skill in its place by its maker, whatever state it is in", () => {
    const places = (over: Parameters<typeof view>[0], input?: Parameters<typeof view>[1]) => {
      const { own, thirdParty } = view(over, input);
      return [own, thirdParty].map(rows => rows.map(row => row.offer.name));
    };
    const expected = [["alpacawork-betterreport", "alpacawork-betterdecision", "alpacawork-betterquality", "alpacawork-modelpickoptimizer"], ["agent-browser", "agent-desktop"]];
    expect(places({})).toEqual(expected);
    expect(places({ "alpacawork-betterquality": { installed: false }, "agent-browser": { installed: false }, "agent-desktop": { installedAt: null } },
      { job: job(true, { name: "agent-desktop", state: "failed", reason: "npm" }) })).toEqual(expected);
  });

  it("offers to look again where the latest could not be read, but not while it is being read", () => {
    const unread = { latest: { "agent-browser": null } };
    expect(view({}, unread).row("agent-browser").action).toEqual({ kind: "recheck", disabled: false });
    // Read once already: its press stays, out while it looks, instead of passing for a skill that is in.
    expect(view({}, { ...unread, checking: true }).row("agent-browser").action).toEqual({ kind: "recheck", disabled: true });
    const none = { latest: { "agent-browser": null, "agent-desktop": null }, checking: true };
    expect(view({}, { ...none, checked: false }).thirdParty.map(row => row.action)).toEqual([{ kind: "none" }, { kind: "none" }]);
  });

  it("offers only to look again while another item is in the way, and does not repeat it as a failure", () => {
    const { row } = view({ "agent-browser": { installed: false, claudeLink: "conflict" } },
      { job: job(true, { name: "agent-browser", state: "failed", reason: "link_conflict" }) });
    expect(row("agent-browser")).toMatchObject({ state: "conflict", failed: null, action: { kind: "recheck", disabled: false } });
  });

  it("tells a running or failed update as one though its recorded day is cleared", () => {
    const cleared = { "agent-browser": { installedAt: null }, "agent-desktop": { installedAt: NEW } };
    expect(view(cleared, { busy: true, job: job(false, { name: "agent-browser", state: "installing" }) }).row("agent-browser"))
      .toMatchObject({ press: "update", action: { kind: "running" } });
    expect(view(cleared, { latest: { "agent-browser": null }, job: job(true, { name: "agent-browser", state: "failed", reason: "npm" }) }).row("agent-browser"))
      .toMatchObject({ incompleteUpdate: true, action: { kind: "retry", disabled: false } });
  });

  it("follows an update of several from asking to its failures", () => {
    const both = ["agent-browser", "agent-desktop"] as const, cleared = { "agent-browser": { installedAt: null }, "agent-desktop": { installedAt: null } };
    const sending = view({}, { sending: { press: "update", names: [...both] }, busy: true });
    expect(sending.bulk).toEqual({ kind: "busy", done: 0, total: 2 });
    expect(sending.row("agent-desktop").action).toEqual({ kind: "waiting" });
    expect(view({ "agent-browser": { installedAt: NEW } }, { busy: true,
      job: job(false, { name: "agent-browser", state: "done" }, { name: "agent-desktop", state: "installing" }) }).bulk).toEqual({ kind: "busy", done: 1, total: 2 });
    expect(view(cleared, { job: job(true, ...both.map(name => ({ name, state: "failed" as const, reason: "timeout" as const }))) }).bulk)
      .toEqual({ kind: "failed", names: [...both], disabled: false });
    // One whose folder is taken is not tried again before that is moved, from the heading no more than from its row.
    expect(view({ "agent-browser": { claudeLink: "conflict" }, "agent-desktop": { claudeLink: "conflict" } },
      { job: job(true, ...both.map(name => ({ name, state: "failed" as const, reason: "link_conflict" as const }))) }).bulk).toBeNull();
    // One that failed is tried again from its row.
    expect(view({ "agent-browser": { installedAt: NEW }, "agent-desktop": { installedAt: null } },
      { job: job(true, { name: "agent-browser", state: "done" }, { name: "agent-desktop", state: "failed", reason: "timeout" }) }).bulk).toBeNull();
  });

  it("leaves installs, and one skill's own update, out of the update of several", () => {
    expect(view({}, { busy: true, job: job(false, { name: "agent-browser", state: "installing" }) }).bulk).toMatchObject({ kind: "available", disabled: true });
    const failedInstalls = { ...job(true, { name: "agent-browser", state: "failed", reason: "npm" }, { name: "agent-desktop", state: "failed", reason: "npm" }), press: "install" as const };
    const { bulk, row } = view({ "agent-browser": { installed: false }, "agent-desktop": { installed: false } }, { job: failedInstalls });
    expect(bulk).toBeNull();
    expect(row("agent-browser")).toMatchObject({ press: "install", action: { kind: "retry" } });
  });

  it("keeps a failure on its row, and with the others to try again, while a press on another skill runs and after", () => {
    const failed = { press: "update", reason: "npm" } as const, cleared = { installedAt: null, failed };
    const over = { "agent-browser": cleared, "agent-desktop": cleared };
    for (const input of [
      { busy: true, sending: { press: "install" as const, names: ["alpacawork-betterquality" as const] } },
      { busy: true, job: { ...job(false, { name: "alpacawork-betterquality", state: "installing" }), press: "install" as const } },
      { job: { ...job(true, { name: "alpacawork-betterquality", state: "done" }), press: "install" as const } },
    ]) {
      const { bulk, row } = view(over, input);
      expect(row("agent-browser")).toMatchObject({ press: "update", failed, incompleteUpdate: true, action: { kind: "retry", disabled: !!input.busy } });
      expect(bulk).toMatchObject({ kind: "failed", names: ["agent-browser", "agent-desktop"] });
    }
    expect(view(over, { job: job(true, { name: "agent-browser", state: "done" }) }).row("agent-browser").failed).toBeNull();
  });

  it("tells a running or failed press by what was pressed, not by the state it left halfway", () => {
    const placed = { "agent-browser": { claudeLink: "missing" as const, installedAt: null } };
    expect(view(placed, { busy: true, job: { ...job(false, { name: "agent-browser", state: "installing" }), press: "install" } }).row("agent-browser"))
      .toMatchObject({ state: "unlinked", press: "install", action: { kind: "running" } });
    expect(view(placed, { job: { ...job(true, { name: "agent-browser", state: "failed", reason: "npm" }), press: "install" } }).row("agent-browser"))
      .toMatchObject({ state: "unlinked", press: "install", incompleteUpdate: false, action: { kind: "retry" } });
  });
});
