import { canSelectSkill, type SKILL_OFFERS, type SkillJob, type SkillInstallRequest, type SkillName, type SkillPress, type SkillStatus } from "@alpacawork/contract";

export type SkillOfferEntry = typeof SKILL_OFFERS[number];

/**
 * Where one offered skill stands on this PC. The first that fits, in this order, is the one it is in:
 * - `conflict`: something else has its name in Claude Code's skills folder, so it cannot be linked there
 * - `absent`: not installed
 * - `unlinked`: installed, but Claude Code cannot see it
 *
 * then, for one fetched from GitHub, whose version is the day its folder there last changed:
 * - `unread`: the latest day could not be read
 * - `undated`: which day was installed is not recorded
 * - `behind`: the latest is later than the installed one
 * - `current`: it is the latest
 *
 * or, for one that comes with alpacawork:
 * - `apart`: placed by hand, so an update of alpacawork does not reach it
 * - `withApp`: an update of alpacawork replaces it
 */
export type SkillState = "conflict" | "absent" | "unlinked" | "unread" | "undated" | "behind" | "current" | "apart" | "withApp";

export function skillState(status: SkillStatus, offer: SkillOfferEntry, latestAt: string | null): SkillState {
  if (status.claudeLink === "conflict") return "conflict";
  if (!status.installed) return "absent";
  if (status.claudeLink === "missing") return "unlinked";
  if (offer.from.kind === "bundled") return status.updatesWithApp ? "withApp" : "apart";
  if (latestAt === null) return "unread";
  if (status.installedAt === null) return "undated";
  return Date.parse(latestAt) > Date.parse(status.installedAt) ? "behind" : "current";
}

/** Installed where the agents on this PC read it. */
export const isUsable = (state: SkillState): boolean => state !== "conflict" && state !== "absent" && state !== "unlinked";

/** The one press each state offers. */
const PRESS: Record<SkillState, SkillPress | null> = {
  conflict: null, absent: "install", unlinked: "connect", unread: null, undated: "update", behind: "update", current: null,
  apart: "takeOver", withApp: null,
};

/**
 * The press that replaces files which may be the person's own, so it asks first: a take-over, or an update of files whose
 * install is not recorded. One that stopped halfway was asked about, or was replacing recorded files.
 */
export const asksToReplace = (row: SkillRowView): row is SkillRowView & { press: "takeOver" | "update" } =>
  row.press === "takeOver" || row.press === "update" && row.state === "undated" && !row.incompleteUpdate;

export type SkillFailureReason = Extract<SkillJob["items"][number], { state: "failed" }>["reason"];
export type SkillRowFailure = { reason: SkillFailureReason; detail?: string };
export type SkillRowAction =
  | { kind: "none" }
  | { kind: "running" }
  | { kind: "waiting" }
  | { kind: "retry" | "press"; disabled: boolean };

/** What a person comes to a skill for: to bring it up to date, to install it, or to see that it is there. */
export type SkillGroup = "update" | "install" | "installed";

export type SkillRowView = {
  group: SkillGroup;
  offer: SkillOfferEntry;
  status: SkillStatus;
  latestAt: string | null;
  state: SkillState;
  /** What the row's press does, or what was pressed while that runs or after it failed; null when there is nothing to press. */
  press: SkillPress | null;
  failed: SkillRowFailure | null;
  /** An update that failed after clearing the recorded day, so some files may be the new ones and some the old. */
  incompleteUpdate: boolean;
  action: SkillRowAction;
};

export type SkillBulkView =
  | { kind: "available"; count: number; names: SkillName[]; disabled: boolean }
  | { kind: "busy"; done: number; total: number; progress: number }
  | { kind: "failed"; doneCount: number; failedCount: number; failedNames: SkillName[] };

export type SkillsSettingsView = { rows: SkillRowView[]; bulk: SkillBulkView | null };

/**
 * Every row and the bulk update of the Settings skills screen, from one place, so a row and "Update all" agree on what
 * can be updated, runs, waits or failed. A job goes first: what it did last says more than the state it left behind (a
 * failed update clears the recorded day). `kept` holds the rows pressed since the screen opened in the group they
 * were pressed in, so finishing one does not move the rows under the next press.
 */
export function deriveSkillsSettingsView(input: {
  offers: readonly SkillOfferEntry[];
  statuses: readonly SkillStatus[];
  latest: readonly { name: SkillName; latestAt: string | null }[] | null;
  job: SkillJob | null;
  sending: SkillInstallRequest | null;
  busy: boolean;
  kept?: ReadonlyMap<SkillName, SkillGroup>;
}): SkillsSettingsView {
  const { offers, statuses, latest, sending, busy, kept } = input;
  const statusByName = new Map(statuses.map(each => [each.name, each]));
  const latestByName = new Map((latest ?? []).map(each => [each.name, each.latestAt]));
  // Asked but not answered yet reads as the job it is about to be; the job before it no longer speaks.
  const asked = sending?.press ?? input.job?.press ?? null;
  const items: SkillJob["items"] = sending
    ? sending.names.map((name, index) => ({ name, state: index === 0 ? "installing" as const : "waiting" as const }))
    : input.job?.items ?? [];
  const running = busy && items.length > 0 && (sending !== null || !input.job?.finished);

  const rows = offers.map((offer): SkillRowView => {
    const status = statusByName.get(offer.name)!, item = items.find(each => each.name === offer.name);
    const latestAt = latestByName.get(offer.name) ?? null;
    const state = skillState(status, offer, latestAt);
    // Refused because of the item still in the way: the state says so.
    const failed: SkillRowFailure | null = item?.state === "failed" && !(state === "conflict" && item.reason === "link_conflict")
      ? { reason: item.reason, ...(item.detail ? { detail: item.detail } : {}) } : null;
    const active = running && (item?.state === "installing" || item?.state === "waiting") ? item.state : null;
    const press = active || failed ? asked : PRESS[state];
    const action: SkillRowAction = active ? { kind: active === "installing" ? "running" : "waiting" }
      : failed ? { kind: "retry", disabled: busy || !canSelectSkill(status) }
      : press ? { kind: "press", disabled: busy || !canSelectSkill(status) }
      : { kind: "none" };
    const group: SkillGroup = !status.installed ? "install"
      : kept?.get(offer.name) ?? (state === "behind" || press === "update" && (active || failed) ? "update" : "installed");
    return { group, offer, status, latestAt, state, press, failed,
      incompleteUpdate: failed !== null && press === "update" && status.installedAt === null, action };
  });

  return { rows, bulk: bulkUpdate(rows, items, running, busy) };
}

/** Only the skills known to be behind are updated together; one of unknown age is the person's own press. */
function bulkUpdate(rows: readonly SkillRowView[], items: SkillJob["items"], running: boolean, busy: boolean): SkillBulkView | null {
  const updates = new Map(rows.filter(row => row.group === "update").map(row => [row.offer.name, row]));
  const behind = [...updates.values()].filter(row => row.state === "behind").map(row => row.offer.name);
  const asked = items.filter(item => updates.has(item.name));
  /** Whether the job is about the group as a whole: several of it, or all there is left in it. */
  const covers = (names: readonly SkillName[]) => names.length > 0 && (asked.length > 1 || behind.every(name => names.includes(name)));
  if (running) {
    if (covers(asked.map(item => item.name))) {
      const done = asked.filter(item => item.state === "done" || item.state === "failed").length;
      return { kind: "busy", done, total: asked.length, progress: done / asked.length };
    }
  } else if (!busy) {
    const failedNames = asked.filter(item => updates.get(item.name)!.failed).map(item => item.name);
    if (covers(failedNames))
      return { kind: "failed", doneCount: asked.filter(item => item.state === "done").length, failedCount: failedNames.length, failedNames };
  }
  return behind.length > 0 ? { kind: "available", count: behind.length, names: behind, disabled: busy } : null;
}
