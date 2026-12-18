import { canSelectSkill, type SKILL_OFFERS, type SkillJob, type SkillName, type SkillStatus } from "@alpacawork/contract";

/**
 * Where one offered skill stands on this PC, for its row in Settings. A skill that comes with alpacawork has no version
 * of its own (an update of alpacawork replaces it): it is installed or not. One fetched from GitHub is versioned by
 * the day its folder there last changed: the day recorded when it was installed, and the latest read from GitHub.
 * It is behind when the latest is later, or when the day it was installed from is not known; the latest not read
 * leaves an installed one as installed, never behind.
 */
export type SkillVersionState =
  | { kind: "absent" }
  | { kind: "installed" }
  | { kind: "current" }
  | { kind: "behind" };

export function skillVersionState(input: { bundled: boolean; installed: boolean; installedAt: string | null; latestAt: string | null }): SkillVersionState {
  if (!input.installed) return { kind: "absent" };
  if (input.bundled || input.latestAt === null) return { kind: "installed" };
  if (input.installedAt === null) return { kind: "behind" };
  return Date.parse(input.latestAt) > Date.parse(input.installedAt) ? { kind: "behind" } : { kind: "current" };
}

export type SkillOfferEntry = typeof SKILL_OFFERS[number];
export type SkillFailureReason = Extract<SkillJob["items"][number], { state: "failed" }>["reason"];
export type SkillRowFailure = { reason: SkillFailureReason; detail?: string };
export type SkillRowAction =
  | { kind: "installing"; mode: "install" | "update" }
  | { kind: "waiting" }
  | { kind: "retry"; mode: "install" | "update"; disabled: boolean }
  | { kind: "install"; disabled: boolean }
  | { kind: "update"; disabled: boolean }
  | { kind: "done"; label: "upToDate" | "installed" };

export type SkillRowView = {
  offer: SkillOfferEntry;
  status: SkillStatus;
  bundled: boolean;
  latestAt: string | null;
  version: SkillVersionState;
  selectable: boolean;
  /** True for an already-installed repository skill whose actions and errors speak about updating, not installing. */
  isUpdateContext: boolean;
  /** Single eligibility rule shared by each row's Update button and the bulk Update all action. */
  isUpdateTarget: boolean;
  failed: SkillRowFailure | null;
  /** True when an update of an installed repository skill failed after clearing its recorded date, so files may be incomplete. */
  incompleteUpdate: boolean;
  action: SkillRowAction;
};

export type SkillBulkRetryHint = "details" | "network" | "retry";

export type SkillBulkView =
  | { kind: "available"; count: number; names: SkillName[]; disabled: boolean }
  | { kind: "busy"; done: number; total: number; currentName: SkillName; progress: number }
  | { kind: "failed"; doneCount: number; failedCount: number; failedNames: SkillName[]; retryHint: SkillBulkRetryHint; disabled: boolean }
  | { kind: "current" };

export type SkillsSettingsView = {
  rows: SkillRowView[];
  updatableNames: SkillName[];
  bulk: SkillBulkView | null;
  requestFailedForUpdate: boolean;
};

/**
 * Derives every row's state and the bulk-update summary for the Settings skills screen from one place, so individual
 * updates and "Update all" always agree on which skills are updatable, running, queued, or retryable after a failure.
 * Uninstalled skills and skills bundled with alpacawork are never included in bulk updates or bulk retries.
 */
export function deriveSkillsSettingsView(input: {
  offers: readonly SkillOfferEntry[];
  statuses: readonly SkillStatus[];
  latest: readonly { name: SkillName; latestAt: string | null }[] | null;
  job: SkillJob | null;
  sendingNames: readonly SkillName[] | null;
  failedRequestNames?: readonly SkillName[] | null;
  busy: boolean;
}): SkillsSettingsView {
  const { offers, statuses, latest, job, sendingNames, failedRequestNames = null, busy } = input;
  const statusByName = new Map(statuses.map(each => [each.name, each]));
  const latestByName = new Map((latest ?? []).map(each => [each.name, each.latestAt]));
  const sending = sendingNames && sendingNames.length > 0 ? sendingNames : null;
  const activeJobItems = sending
    ? sending.map((name, index) => ({ name, state: index === 0 ? "installing" as const : "waiting" as const }))
    : job && !job.finished ? job.items : null;
  const jobItemByName = new Map((sending ? [] : job?.items ?? []).map(each => [each.name, each]));

  const rows: SkillRowView[] = offers.map(offer => {
    const status = statusByName.get(offer.name)!;
    const bundled = offer.from.kind === "bundled";
    const latestAt = bundled ? null : latestByName.get(offer.name) ?? null;
    const version = skillVersionState({ bundled, installed: status.installed, installedAt: status.installedAt, latestAt });
    const selectable = canSelectSkill(status);
    const isUpdateContext = status.installed && !bundled;
    const isUpdateTarget = version.kind === "behind" && selectable;

    const activeItem = busy ? activeJobItems?.find(each => each.name === offer.name) : undefined;
    const item = jobItemByName.get(offer.name);
    const failed: SkillRowFailure | null = !sending && item?.state === "failed"
      ? { reason: item.reason, ...(item.detail ? { detail: item.detail } : {}) }
      : null;
    const incompleteUpdate = failed !== null && isUpdateContext && status.installedAt === null;

    let action: SkillRowAction;
    if (activeItem?.state === "installing") {
      action = { kind: "installing", mode: isUpdateContext ? "update" : "install" };
    } else if (activeItem?.state === "waiting") {
      action = { kind: "waiting" };
    } else if (failed) {
      action = { kind: "retry", mode: isUpdateContext ? "update" : "install", disabled: busy || !selectable };
    } else if (version.kind === "absent") {
      action = { kind: "install", disabled: busy || !selectable };
    } else if (isUpdateTarget) {
      action = { kind: "update", disabled: busy };
    } else {
      action = { kind: "done", label: version.kind === "current" ? "upToDate" : "installed" };
    }

    return { offer, status, bundled, latestAt, version, selectable, isUpdateContext, isUpdateTarget, failed, incompleteUpdate, action };
  });

  const rowByName = new Map(rows.map(row => [row.offer.name, row]));
  const updatableNames = rows.filter(row => row.isUpdateTarget).map(row => row.offer.name);
  const installedRepoRows = rows.filter(row => row.isUpdateContext);
  const allInstalledCurrent = installedRepoRows.length > 0 && installedRepoRows.every(row => row.version.kind === "current");
  const requestFailedForUpdate = !!failedRequestNames
    && failedRequestNames.length > 0
    && failedRequestNames.every(name => rowByName.get(name)?.isUpdateContext);

  let bulk: SkillBulkView | null = null;
  if (busy && activeJobItems) {
    const activeUpdateItems = activeJobItems.filter(item => rowByName.get(item.name)?.isUpdateContext);
    const activeUpdateNames = new Set(activeUpdateItems.map(item => item.name));
    const coversBulk = activeUpdateItems.length > 0
      && (activeUpdateItems.length > 1 || updatableNames.every(name => activeUpdateNames.has(name)));
    if (coversBulk) {
      const total = activeUpdateItems.length;
      const done = activeUpdateItems.filter(item => item.state === "done" || item.state === "failed").length;
      const installingItem = activeUpdateItems.find(item => item.state === "installing");
      const waitingItem = activeUpdateItems.find(item => item.state === "waiting");
      const currentName = installingItem?.name ?? waitingItem?.name ?? activeUpdateItems[activeUpdateItems.length - 1]!.name;
      bulk = { kind: "busy", done, total, currentName, progress: done / total };
    } else if (updatableNames.length > 0) {
      bulk = { kind: "available", count: updatableNames.length, names: updatableNames, disabled: true };
    }
  } else if (!busy && job?.finished) {
    const jobUpdateItems = job.items.filter(item => rowByName.get(item.name)?.isUpdateContext);
    const failedItems = jobUpdateItems.filter(
      (item): item is Extract<SkillJob["items"][number], { state: "failed" }> =>
        item.state === "failed" && !!rowByName.get(item.name)?.selectable,
    );
    const failedNames = failedItems.map(item => item.name);
    const failedSet = new Set(failedNames);
    const showsBulkFailure = failedNames.length > 0
      && (jobUpdateItems.length > 1 || updatableNames.every(name => failedSet.has(name)));
    if (showsBulkFailure) {
      const doneCount = jobUpdateItems.filter(item => item.state === "done").length;
      const isNetwork = (reason: SkillFailureReason) => reason === "npm" || reason === "unreachable";
      const isSimpleRetry = (reason: SkillFailureReason) => reason === "timeout" || reason === "other";
      const retryHint: SkillBulkRetryHint = failedItems.every(item => isNetwork(item.reason))
        ? "network"
        : failedItems.every(item => isSimpleRetry(item.reason))
          ? "retry"
          : "details";
      bulk = { kind: "failed", doneCount, failedCount: failedNames.length, failedNames, retryHint, disabled: false };
    } else if (updatableNames.length > 0) {
      bulk = { kind: "available", count: updatableNames.length, names: updatableNames, disabled: false };
    } else if (allInstalledCurrent) {
      bulk = { kind: "current" };
    }
  } else if (updatableNames.length > 0) {
    bulk = { kind: "available", count: updatableNames.length, names: updatableNames, disabled: busy };
  } else if (!busy && allInstalledCurrent) {
    bulk = { kind: "current" };
  }

  return { rows, updatableNames, bulk, requestFailedForUpdate };
}
