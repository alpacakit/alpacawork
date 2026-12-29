import { fileKind, isAbsolutePath, TASK_ID_PATTERN, type CheckListScope } from "@alpacawork/contract";

/**
 * What the viewer reads, as the URL's `view` names it:
 * - `<Task or Project ID>/<path>`: a file of that Task's or project's folder (relative) or code location (absolute).
 * - `checklist:<Task ID>[/<C#>[@<seq>]]`: a checklist item (optionally focused on one verdict sequence).
 * - `turns:<Task ID>[?turn=<key>]`: the turn list, optionally focused on a turn.
 * - `changes:<Task ID>[?group=<number>&chSeq=<number>]`: the change history beside a task, or one group of it, on the change
 *   that is open.
 * - `automations:<Task ID>`: the automations beside a task.
 * - `automation-calendar:<Task ID>`: the automations' calendar beside a task.
 * - `check-catalog:<Task or Project ID>[/<K#>][?path=<folder>&scope=global|project]`: the registered checks available to the named scope.
 * - `deliverable:<D#>[@<ver>][?mode=whole|change|compare&history=1&part=<label>]`: a deliverable entity version.
 * - `deliverable-html:<D#>@<ver>?part=<label>`: one version’s interactive HTML part.
 * - `deliverable-diff:<D#>@<ver>?kind=pr|commit&part=<label>`: one version’s Git diff.
 * - `automation:<A#>[/runs/<run>][/<run>][?pane=<pane>|changes=1]`: an automation on what its runs came to or another pane; over its
 *   results the runs that share a row with `runs`, one run, and what the tasks that run created changed (`changes`).
 * - `change-list[?<filters>]`: the change history, narrowed as the filters say (`change-history/place.ts` reads them).
 */
export type FileViewerTarget = { kind: "file"; owner: string; path: string; where: "task" | "code"; reads: "diff" | "file" };
export type DeliverableMode = "whole" | "change" | "compare";
/** How one deliverable is opened: which version, which of its parts, and whether it is compared (and against which version) or shown with its history. */
export type DeliverableView = { version?: number; mode?: DeliverableMode; against?: number; history?: boolean; info?: boolean; part?: string };
export type DeliverableViewerTarget = { kind: "deliverable"; id: string } & DeliverableView;
/** The view alone, out of a target or a tab that carries it among other fields. */
export const deliverableViewOf = ({ version, mode, against, history, info, part }: DeliverableView): DeliverableView => ({ version, mode, against, history, info, part });
export type DeliverablePartAddress = { deliverableId: string; version: number; part: string };
export type DeliverableHtmlViewerTarget = { kind: "deliverable-html" } & DeliverablePartAddress;
export type DeliverableDiffView = DeliverablePartAddress & { gitKind: "pr" | "commit" };
export type DeliverableDiffViewerTarget = { kind: "deliverable-diff" } & DeliverableDiffView;
export type ChecklistViewerTarget = {
  kind: "checklist";
  task: string;
  item?: string;
  seq?: number;
};
/** What of an automation is shown: what its runs came to (`log`), what it does (`about`), the changes to it (`changes`), its program (`code`), the files it keeps (`files`). */
export const automationPanes = ["log", "about", "changes", "files", "code"] as const;
export type AutomationPane = typeof automationPanes[number];
/**
 * How one automation is opened. Over its results (`log`) stand the runs that share the row of run `runs`, by their
 * times, over them one run (`run`), and over that what the tasks it created changed (`runChanges`). `change`: the one
 * opened in the place of a list of changes, its settings' or a run's.
 */
export type AutomationView = { pane: AutomationPane; runs?: number; run?: number; runChanges?: true; change?: number };
/** The view as a target or a tab carries it among other fields: its results unless a pane is named. */
export type AutomationViewFields = Partial<AutomationView>;
export const automationViewOf = ({ pane = "log", runs, run, runChanges, change }: AutomationViewFields): AutomationView =>
  ({ pane, ...runs !== undefined && { runs }, ...run !== undefined && { run }, ...runChanges && { runChanges }, ...change !== undefined && { change } });
export type AutomationViewerTarget = { kind: "automation"; automationId: string } & AutomationViewFields;
export type CheckCatalogView = { check?: string; path?: string; scope?: CheckListScope };
type CheckCatalogTarget = { kind: "check-catalog"; task: string } & CheckCatalogView;
export type TurnsViewerTarget = { kind: "turns"; task: string; turnKey?: string };
export type AppContentKind = "changes" | "automations" | "automation-calendar";
export type AppContentViewerTarget = { kind: AppContentKind; task: string; group?: number; seq?: number };
type ChangeListViewerTarget = { kind: "change-list"; query: string };
export type ViewerTarget = ChangeListViewerTarget | AppContentViewerTarget | CheckCatalogTarget | FileViewerTarget | ChecklistViewerTarget | DeliverableViewerTarget | DeliverableDiffViewerTarget | DeliverableHtmlViewerTarget | AutomationViewerTarget | TurnsViewerTarget;
const filePattern = new RegExp('^(' + TASK_ID_PATTERN + ')/(.+)$');
const checkCatalogPattern = new RegExp('^check-catalog:(' + TASK_ID_PATTERN + ')(?:/(K\\d+))?(?:\\?(\\S+))?$');

export function viewerTarget(value: string): ViewerTarget | null {
  const changes = /^change-list(?:\?(\S*))?$/.exec(value);
  if (changes) return { kind: "change-list", query: changes[1] ?? "" };
  const automation = /^automation:(A[1-9][0-9]{0,8})(?:\/runs\/([1-9]\d*))?(?:\/([1-9]\d*))?(?:\?(\S+))?$/.exec(value);
  if (automation) {
    const target: AutomationViewerTarget = { kind: "automation", automationId: automation[1]! };
    const params = new URLSearchParams(automation[4]);
    const pane = automationPanes.find(each => each !== "log" && each === params.get("pane"));
    const change = params.get("automationChange");
    if (change && /^[1-9]\d{0,14}$/.test(change) && (pane === "changes" || params.get("changes") === "1")) target.change = Number(change);
    if (pane) return { ...target, pane };
    if (automation[2]) target.runs = Number(automation[2]);
    if (automation[3]) target.run = Number(automation[3]);
    if (target.run !== undefined && params.get("changes") === "1") target.runChanges = true;
    return target;
  }
  const deliverable = /^deliverable:(D[1-9]\d*)(?:@([1-9]\d*))?(?:\?(\S+))?$/.exec(value);
  if (deliverable) {
    const target: DeliverableViewerTarget = { kind: "deliverable", id: deliverable[1]! };
    if (deliverable[2]) target.version = Number(deliverable[2]);
    if (deliverable[3]) {
      const params = new URLSearchParams(deliverable[3]);
      const mode = params.get("mode");
      if (mode === "whole" || mode === "change" || mode === "compare") target.mode = mode;
      const againstRaw = params.get("against");
      if (againstRaw && /^[1-9]\d*$/.test(againstRaw)) target.against = Number(againstRaw);
      if (params.get("history") === "1") target.history = true;
      if (params.get("info") === "1") target.info = true;
      const part = params.get("part");
      if (part) target.part = part;
    }
    return target;
  }
  const partView = /^(deliverable-diff|deliverable-html):(D[1-9]\d*)@([1-9]\d*)\?(\S+)$/.exec(value);
  if (partView) {
    const version = Number(partView[3]);
    const params = new URLSearchParams(partView[4]);
    const part = params.get("part");
    if (!Number.isSafeInteger(version) || !part) return null;
    const address = { deliverableId: partView[2]!, version, part };
    if (partView[1] === "deliverable-html") return { kind: "deliverable-html", ...address };
    const gitKind = params.get("kind");
    return gitKind === "pr" || gitKind === "commit" ? { kind: "deliverable-diff", ...address, gitKind } : null;
  }
  const checklist = /^checklist:(T\d+)(?:\/(C\d+)(?:@([1-9]\d*))?)?$/.exec(value);
  if (checklist) {
    const target: ChecklistViewerTarget = { kind: "checklist", task: checklist[1]! };
    if (checklist[2]) target.item = checklist[2];
    if (checklist[3]) target.seq = Number(checklist[3]);
    return target;
  }
  const catalog = checkCatalogPattern.exec(value);
  if (catalog) {
    const params = new URLSearchParams(catalog[3]);
    const scope = params.get("scope");
    return { kind: "check-catalog", task: catalog[1]!, check: catalog[2], path: params.get("path") || undefined,
      scope: scope === "global" || scope === "project" ? scope : undefined };
  }
  const turns = /^turns:(T\d+)(?:\?(\S+))?$/.exec(value);
  if (turns) {
    const turnKey = new URLSearchParams(turns[2]).get("turn");
    return { kind: "turns", task: turns[1]!, ...(turnKey && { turnKey }) };
  }
  const history = /^changes:(T\d+)\?(\S+)$/.exec(value);
  if (history) {
    const params = new URLSearchParams(history[2]);
    const number = (name: string) => /^[1-9]\d{0,14}$/.test(params.get(name) ?? "") ? Number(params.get(name)) : undefined;
    const group = number("group"), seq = number("chSeq");
    return params.has("group") && !group ? null : { kind: "changes", task: history[1]!, ...(group && { group }), ...(seq && { seq }) };
  }
  const app = /^(changes|automations|automation-calendar):(T\d+)$/.exec(value);
  if (app) return { kind: app[1] as AppContentKind, task: app[2]! };
  const at = filePattern.exec(value);
  if (!at || at[2]!.includes("\0")) return null;
  const path = at[2]!, where = isAbsolutePath(path) ? "code" : "task";
  if (where === "task" && path.split("/").some(part => part === ".." || part === "")) return null;
  return { kind: "file", owner: at[1]!, path, where, reads: fileKind(path) === "diff" ? "diff" : "file" };
}

export const viewerAddress = (owner: string, path: string) => `${owner}/${path}`;

export function automationAddress(automationId: string, view: AutomationViewFields = {}): string {
  const { pane, runs, run, runChanges, change } = automationViewOf(view), opened = change === undefined ? "" : `&automationChange=${change}`;
  if (pane !== "log") return `automation:${automationId}?pane=${pane}${opened}`;
  return `automation:${automationId}${runs === undefined ? "" : `/runs/${runs}`}${run === undefined ? "" : `/${run}`}${runChanges ? `?changes=1${opened}` : ""}`;
}

export function checklistAddress(task: string, item?: string, seq?: number): string {
  if (!item) return `checklist:${task}`;
  return seq ? `checklist:${task}/${item}@${seq}` : `checklist:${task}/${item}`;
}

export function turnsAddress(task: string, turnKey?: string): string {
  const base = `turns:${task}`;
  return turnKey ? `${base}?${new URLSearchParams({ turn: turnKey })}` : base;
}

export const automationsAddress = (task: string): string => `automations:${task}`;
export const automationCalendarAddress = (task: string): string => `automation-calendar:${task}`;

/** The change history beside a task, or one group of it, on the change that is open. */
export function changesAddress(task: string, { group, seq }: { group?: number; seq?: number } = {}): string {
  const query = String(new URLSearchParams({ ...(group && { group: String(group) }), ...(seq && { chSeq: String(seq) }) }));
  return query ? `changes:${task}?${query}` : `changes:${task}`;
}

export function checkCatalogAddress(task: string, { check, path, scope }: CheckCatalogView = {}): string {
  const params = new URLSearchParams();
  if (path) params.set("path", path);
  if (scope) params.set("scope", scope);
  const query = params.toString();
  return `check-catalog:${task}${check ? "/" + check : ""}${query ? "?" + query : ""}`;
}

export function deliverableHtmlAddress({ deliverableId, version, part }: DeliverablePartAddress): string {
  return `deliverable-html:${deliverableId}@${version}?${new URLSearchParams({ part })}`;
}

export function deliverableDiffAddress({ deliverableId, version, part, gitKind }: DeliverableDiffView): string {
  return `deliverable-diff:${deliverableId}@${version}?${new URLSearchParams({ kind: gitKind, part })}`;
}

export function deliverableAddress(id: string, options?: DeliverableView): string {
  const base = options?.version ? `deliverable:${id}@${options.version}` : `deliverable:${id}`;
  const params = new URLSearchParams();
  if (options?.mode) params.set("mode", options.mode);
  if (options?.against) params.set("against", String(options.against));
  if (options?.history) params.set("history", "1");
  if (options?.info) params.set("info", "1");
  if (options?.part) params.set("part", options.part);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

/**
 * What copying the path of a file read whole in the viewer gives: a Task's file by its Task (`T151/samples/a.yml`, as a
 * reference to it reads anywhere), a code location's file by its absolute path; null for a diff, whose pages copy the
 * paths they change.
 */
export const viewerCopy = (target: FileViewerTarget): string | null =>
  target.reads === "diff" ? null : target.where === "task" ? viewerAddress(target.owner, target.path) : target.path;
