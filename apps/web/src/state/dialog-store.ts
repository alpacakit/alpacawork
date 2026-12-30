import { create } from "zustand";
import { projectIdSchema } from "@alpacawork/contract";
import { showApp } from "@/features/course/course-state";
import { guardPersonMove, navigate } from "@/lib/history";
import type { ReaderCard } from "@/features/reader/next-question";

/**
 * The settings' tabs in the order shown: the app as a whole, what the AI works with, projects, notifications and
 * phone, then this PC and updates. The settings open on the first one until another has been picked.
 * Resources can be opened from its banner and its push, Projects from the archive notices.
 */
export const SETTINGS_TABS = ["general", "ai", "models", "skills", "snippets", "checks", "policy", "projects", "notifications", "apps", "host", "update"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
/** The tabs of one project's settings. Basic, Notifications and Behavior are one draft; Models saves on its own. */
export const PROJECT_TABS = ["basic", "models", "notifications", "behavior"] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];
/** A tab of the dialog that is open, as a draft names the tabs it spans. */
export type DraftTab = SettingsTab | ProjectTab;
/**
 * A part of the settings an opening brings into view and focuses: Notifications, or the tasks' AI or the input's AI
 * (AI).
 */
export type SettingsFocus = "notifications" | "tasksAi" | "coordinatorAi";

/** A missing project creates one. `focus` names the part of its settings the opening brings into view. */
export type ProjectDialogTarget = { kind: "project"; project?: string; tab?: ProjectTab; focus?: "policy"; request: number };

/**
 * The one thing open at a time: the settings (settingsSurfaceKind), a modal
 * dialog (diagnostics, the close confirmation of a run) or an input drawn in
 * the reader. Retained input data lives in draft-store, independently of this display state.
 */
export type OpenDialog =
  /** `request` counts openings, so asking for a tab while the dialog is open moves it there without remounting it. */
  | { kind: "settings"; tab?: SettingsTab; focus?: SettingsFocus; request?: number }
  | { kind: "diagnostics" }
  /** A project's settings, or Create project (`project` left out). */
  | ProjectDialogTarget
  | ({ kind: "run" } & RunFormTarget)
  | OpenInput;

/**
 * An input that is not a modal: the state popover, a section inside the reader, for the task the reader shows. It is
 * still "the one open input": opening another closes it, as with dialogs.
 */
export type InputForm = "report" | "responsible" | "move";
export type OpenInput = { kind: "input"; form: InputForm; taskId: string;
  /** The state form's: the reader's card it was opened on (none where the reader did not show its task). */
  answerCard?: ReaderCard | null };

/** The confirmation for closing a run review. */
export type RunFormTarget = { runId: string };

type DialogState = {
  dialog: OpenDialog | null;
  /**
   * The settings a modal dialog was opened from, as they showed then. Back (`back`) brings them back; closing (×, Esc, a
   * click outside, a phone's Back) closes both. A move between two pages of the settings keeps nothing here: each is a
   * step of the browser's history (`settingsAddress`).
   */
  behind: OpenDialog | null;
  /** The tab the settings were last on; the gear opens there. */
  settingsTab: SettingsTab;
  /** Shows another tab of the settings, or of the project's settings, that are open. */
  showSettingsTab: (tab: SettingsTab) => void;
  showProjectTab: (tab: ProjectTab) => void;
  /** Shows the page of the settings the URL names, or none; what already shows it stays as it is. */
  showSettingsAt: (address: string | null) => void;
  openRun: (target: RunFormTarget) => void;
  open: (kind: "settings" | "diagnostics", options?: { tab?: SettingsTab; focus?: SettingsFocus }) => void;
  /** Create project with no `project`; a project's settings with its ID, on the requested tab or at its policy. */
  openProject: (project?: string, at?: ProjectTab | ProjectDialogTarget["focus"]) => void;
  openInput: (input: Omit<OpenInput, "kind">) => void;
  /** Back to the settings a modal dialog was opened from; with none behind, closes it. */
  back: () => void;
  /** Closes the open dialog. Settings go back over every step taken in them, so a later Back does not open them again. */
  close: (afterClose?: () => void) => void;
  /**
   * Leaves what lies over the app for another place in it: a page of How to use, and the settings, for which that place
   * becomes a step of its own (Back opens them again where they were).
   */
  leaveSettings: (move: () => void) => void;
};

const NEW_PROJECT = "new";
const isTab = <T extends string>(tabs: readonly T[], value: string | undefined): value is T => tabs.some(tab => tab === value);

/**
 * The page of the settings an opening shows, as the URL's `settings` names it, or null for any other dialog: a tab of
 * the settings (`policy`), a project's settings (`P5`, `P5.models` on a tab but its first) or Create project (`new`).
 * What brings a part of the page into view (`focus`) belongs to the opening alone.
 */
export function settingsAddress(dialog: OpenDialog | null): string | null {
  if (dialog?.kind === "settings") return dialog.tab ?? SETTINGS_TABS[0];
  if (dialog?.kind !== "project") return null;
  if (dialog.project === undefined) return NEW_PROJECT;
  return dialog.tab && dialog.tab !== PROJECT_TABS[0] ? `${dialog.project}.${dialog.tab}` : dialog.project;
}

type SettingsOpening = Extract<OpenDialog, { kind: "settings" | "project" }>;
/** The opening an address names, or null when it names no page of the settings. */
export function settingsAt(address: string | null): SettingsOpening | null {
  if (address === null) return null;
  if (isTab(SETTINGS_TABS, address)) return { kind: "settings", tab: address };
  if (address === NEW_PROJECT) return { kind: "project", request: 0 };
  const [project, tab, ...rest] = address.split(".");
  if (rest.length || !projectIdSchema.safeParse(project).success || tab !== undefined && !isTab(PROJECT_TABS, tab)) return null;
  return { kind: "project", project, ...tab && { tab }, request: 0 };
}

/** Whether the settings opened, closed or moved to another page: a change of tab stays on the page. */
export function settingsMoved(before: string | null, after: string | null): boolean {
  const page = (address: string | null) => {
    const opening = settingsAt(address);
    return opening?.kind === "project" ? opening.project ?? NEW_PROJECT : opening?.kind;
  };
  return page(before) !== page(after);
}

/** The settings that are open, also under a modal dialog opened from them. */
export const openSettingsAddress = ({ dialog, behind }: Pick<DialogState, "dialog" | "behind"> = useDialogStore.getState()) =>
  settingsAddress(dialog) ?? settingsAddress(behind);

type Shown = Pick<DialogState, "dialog" | "behind">;
const CLOSED: Shown = { dialog: null, behind: null };
let openings = 0;
/** Each opening has its number, so asking for the page already open brings its part into view without remounting the settings. */
const opened = (next: SettingsOpening): Shown => ({ dialog: { ...next, request: ++openings }, behind: null });
/** Whether `b` is still the opening `a` was, on whichever tab. */
export const sameOpening = (a: OpenDialog | null, b: OpenDialog | null) =>
  a === b || !!settingsSurfaceKind(a) && !!settingsSurfaceKind(b) && (a as SettingsOpening).request === (b as SettingsOpening).request;
/** A modal dialog keeps the settings it was opened from behind it. */
const over = ({ dialog, behind }: Shown, next: OpenDialog): Shown =>
  ({ dialog: next, behind: settingsSurfaceKind(dialog) ? dialog : dialog?.kind === "input" ? null : behind });

type LeaveGuard = (leave: () => void, tab?: DraftTab) => void;
type DialogKind = OpenDialog["kind"];
const leaveGuards = new Map<DialogKind, LeaveGuard>();

/** Dialog transitions consult the active editor before leaving its draft. */
export function guardDialogLeave(kind: DialogKind, guard: LeaveGuard) {
  leaveGuards.set(kind, guard);
  return () => { if (leaveGuards.get(kind) === guard) leaveGuards.delete(kind); };
}

export const useDialogStore = create<DialogState>((set, get) => {
  const openPage = (next: SettingsOpening) => {
    showApp();
    leaveDialog(() => navigate(() => set(opened(next))), next);
  };
  const openModal = (next: OpenDialog) => leaveDialog(() => set(state => over(state, next)));

  return {
    ...CLOSED,
    settingsTab: SETTINGS_TABS[0],
    showSettingsTab: (tab) => navigate(() => set(({ dialog }) => ({ settingsTab: tab,
      ...dialog?.kind === "settings" && dialog.tab !== tab ? { dialog: { ...dialog, tab, focus: undefined } } : {} }))),
    showProjectTab: (tab) => navigate(() => set(({ dialog }) => dialog?.kind === "project" && dialog.tab !== tab
      ? { dialog: { ...dialog, tab, focus: undefined } } : {})),
    showSettingsAt: (address) => set((state) => {
      if (openSettingsAddress(state) === address) return state;
      const next = settingsAt(address);
      return next ? { ...opened(next), ...next.kind === "settings" && { settingsTab: next.tab } } : CLOSED;
    }),
    openRun: (target) => openModal({ kind: "run", ...target }),
    open: (kind, options) => kind === "settings"
      ? openPage({ kind, ...options, tab: options?.tab ?? get().settingsTab })
      : openModal({ kind }),
    openProject: (project, at) => openPage({ kind: "project", project, ...(at === "policy" ? { focus: at } : { tab: at }), request: 0 }),
    openInput: (input) => leaveDialog(() => navigate(() => set({ dialog: { kind: "input", ...input }, behind: null }))),
    back: () => leaveDialog(() => set(({ behind }) => ({ dialog: behind, behind: null }))),
    close: (afterClose) => leaveDialog(() => {
      if (openSettingsAddress(get()) === null) set(CLOSED);
      else navigate(() => set(CLOSED), { write: { closes: "settings" } });
      afterClose?.();
    }),
    leaveSettings: (move) => {
      showApp();
      if (openSettingsAddress(get()) === null) { move(); return; }
      // Closed first and written with the move's own step, which reads the settings from the URL it leaves.
      leaveDialog(() => { set(CLOSED); move(); navigate(() => {}); });
    },
  };
});

/** Runs `leave` once the open dialog's editor lets its draft go. `next`: the page of the settings it goes to. */
export function leaveDialog(leave: () => void, next?: SettingsOpening) {
  const { dialog } = useDialogStore.getState();
  const guard = dialog && leaveGuards.get(dialog.kind);
  // A tab is named only for a move inside the open settings: another dialog leaves every draft of this one.
  if (guard) guard(leave, next?.kind === "settings" && dialog.kind === "settings" ? next.tab : undefined);
  else leave();
}

// Back and Forward leave a page of How to use, and a draft, as every other move does.
guardPersonMove((move) => {
  showApp();
  if (new URLSearchParams(location.search).get("settings") === openSettingsAddress()) move();
  else leaveDialog(move);
});

/**
 * Opens the settings: at `tab`, or left out, at the tab they were last on; `focus` brings that part into view.
 */
export const openSettings = (tab?: SettingsTab, focus?: SettingsFocus) =>
  useDialogStore.getState().open("settings", tab ? { tab, ...focus ? { focus } : {} } : undefined);

/** A modal dialog's Back: back to the settings it was opened from, or none when nothing is behind it. */
export const useDialogBack = (): (() => void) | undefined => {
  const behind = useDialogStore((state) => state.behind !== null);
  const back = useDialogStore((state) => state.back);
  return behind ? back : undefined;
};

export const SETTINGS_TITLE = { settings: "settings.title", project: "project.settingsTitle", create: "project.title" } as const;
export type SettingsSurface = keyof typeof SETTINGS_TITLE;

/** The openings drawn as a face of the page: the right-hand column on a wide screen, the sheet on a phone. */
export function settingsSurfaceKind(dialog: OpenDialog | null): SettingsSurface | null {
  if (dialog?.kind === "settings") return "settings";
  if (dialog?.kind === "project") return dialog.project === undefined ? "create" : "project";
  return null;
}
