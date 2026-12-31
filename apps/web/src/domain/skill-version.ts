import { canSelectSkill, type SKILL_OFFERS, type SkillJob, type SkillInstallRequest, type SkillName, type SkillPress, type SkillStatus } from "@alpacawork/contract";

export type SkillOfferEntry = typeof SKILL_OFFERS[number];

/**
 * Where one offered skill stands on this PC. The first that fits, in this order, is the one it is in:
 * - `conflict`: something else has its name in Claude Code's skills folder, so it cannot be linked there
 * - `absent`: not installed
 * - `unlinked`: installed, but Claude Code cannot see it
 *
 * then `current`, it is the latest: nothing is left to do. Short of that, for one fetched from GitHub, whose version is
 * the day its folder there last changed:
 * - `unread`: the latest day could not be read
 * - `undated`: which day was installed is not recorded
 * - `behind`: the latest is later than the installed one
 *
 * or, for one that comes with alpacawork, whose latest is the one the running alpacawork carries:
 * - `apart`: placed by hand, so an update of alpacawork does not reach it
 * - `differs`: an update of alpacawork replaces it, but its files are not the ones carried now (edited, or left behind)
 */
export type SkillState = "conflict" | "absent" | "unlinked" | "unread" | "undated" | "behind" | "current" | "apart" | "differs";

export function skillState(status: SkillStatus, offer: SkillOfferEntry, latestAt: string | null): SkillState {
  if (status.claudeLink === "conflict") return "conflict";
  if (!status.installed) return "absent";
  if (status.claudeLink === "missing") return "unlinked";
  if (offer.from.kind === "bundled") return !status.updatesWithApp ? "apart" : status.asBundled ? "current" : "differs";
  if (latestAt === null) return "unread";
  if (status.installedAt === null) return "undated";
  return Date.parse(latestAt) > Date.parse(status.installedAt) ? "behind" : "current";
}

/** Installed where the agents on this PC read it. */
export const isUsable = (state: SkillState): boolean => state !== "conflict" && state !== "absent" && state !== "unlinked";

/** The one press each state offers. */
const PRESS: Record<SkillState, SkillPress | null> = {
  conflict: null, absent: "install", unlinked: "connect", unread: null, undated: "update", behind: "update", current: null,
  apart: "takeOver", differs: "takeOver",
};

/**
 * The press that replaces or deletes files which may be the person's own, so it asks first: a take-over, a removal tried
 * again, or an update of files whose install is not recorded. One that stopped halfway was asked about, or was replacing
 * recorded files.
 */
export const asksToReplace = (row: SkillRowView): row is SkillRowView & { press: "takeOver" | "update" | "remove" } =>
  row.press === "takeOver" || row.press === "remove" || row.press === "update" && row.state === "undated" && !row.incompleteUpdate;

export type SkillRowAction =
  | { kind: "none" }
  | { kind: "running" }
  | { kind: "waiting" }
  /** Nothing to do here before what is outside this screen is looked at again. */
  | { kind: "recheck"; disabled: boolean }
  | { kind: "retry" | "press"; disabled: boolean };

export type SkillRowView = {
  offer: SkillOfferEntry;
  status: SkillStatus;
  latestAt: string | null;
  state: SkillState;
  /** What the row's press does, or what was pressed while that runs or after it failed; null when there is nothing to press. */
  press: SkillPress | null;
  failed: SkillStatus["failed"];
  /** An update that failed after clearing the recorded day, so some files may be the new ones and some the old. */
  incompleteUpdate: boolean;
  action: SkillRowAction;
};

/** Updating several at once: offered, running, or tried again for those that failed. One alone is its row's own press. */
export type SkillBulkView =
  | { kind: "available" | "failed"; names: SkillName[]; disabled: boolean }
  | { kind: "busy"; done: number; total: number };

/** The skills by who makes them, each in the order they are offered: a row keeps its place whatever happens to it. */
export type SkillsSettingsView = { own: SkillRowView[]; thirdParty: SkillRowView[]; bulk: SkillBulkView | null };

/**
 * Every row and the bulk update of the Settings skills screen, from one place, so a row and "Update all" agree on what
 * can be updated, runs, waits or failed. How the last press on a skill went says more than the state it left behind (a
 * failed update clears the recorded day). `checking`: the latest versions are being read; before the first answer
 * (`checked`), none is missing yet.
 */
export function deriveSkillsSettingsView(input: {
  offers: readonly SkillOfferEntry[];
  statuses: readonly SkillStatus[];
  latest: readonly { name: SkillName; latestAt: string | null }[] | null;
  job: SkillJob | null;
  sending: SkillInstallRequest | null;
  busy: boolean;
  checking: boolean;
  checked: boolean;
}): SkillsSettingsView {
  const { offers, statuses, latest, sending, busy, checking, checked } = input;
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
    const last = lastFailure(status, item, asked), failed = state === "conflict" && last?.reason === "link_conflict" ? null : last;
    const active = running && (item?.state === "installing" || item?.state === "waiting") ? item.state : null;
    const press = active ? asked : failed?.press ?? PRESS[state];
    const action: SkillRowAction = active ? { kind: active === "installing" ? "running" : "waiting" }
      : failed ? { kind: "retry", disabled: busy || failed.press !== "remove" && !canSelectSkill(status) }
      : press ? { kind: "press", disabled: busy || !canSelectSkill(status) }
      : state === "conflict" || state === "unread" && (checked || !checking) ? { kind: "recheck", disabled: checking }
      : { kind: "none" };
    return { offer, status, latestAt, state, press, failed,
      incompleteUpdate: failed?.press === "update" && status.installedAt === null, action };
  });

  return { own: rows.filter(row => row.offer.from.kind === "bundled"), thirdParty: rows.filter(row => row.offer.from.kind === "repo"),
    bulk: bulkUpdate(rows, asked === "update" ? items : [], running, busy) };
}

/** A job followed here has the newest word on a skill it is through with, also when the server lost it by starting again. */
function lastFailure(status: SkillStatus, item: SkillJob["items"][number] | undefined, press: SkillPress | null): SkillStatus["failed"] {
  if (item?.state === "done") return null;
  if (item?.state !== "failed" || !press) return status.failed;
  return { press, reason: item.reason, ...(item.detail ? { detail: item.detail } : {}) };
}

/** Only the skills known to be behind are updated together; one of unknown age is the person's own press. */
function bulkUpdate(rows: readonly SkillRowView[], updates: SkillJob["items"], running: boolean, busy: boolean): SkillBulkView | null {
  if (running && updates.length > 1)
    return { kind: "busy", done: updates.filter(item => item.state === "done" || item.state === "failed").length, total: updates.length };
  const failed = rows.filter(row => row.failed?.press === "update").map(row => row.offer.name);
  if (failed.length > 1) return { kind: "failed", names: failed, disabled: busy };
  const behind = rows.filter(row => row.state === "behind").map(row => row.offer.name);
  return behind.length > 1 ? { kind: "available", names: behind, disabled: busy } : null;
}
