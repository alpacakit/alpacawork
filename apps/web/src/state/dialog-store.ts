import { create } from "zustand";
import { projectIdSchema } from "@alpacawork/contract";
import { showApp } from "@/features/course/course-state";
import { forgetOrigin, givenLater, navigate } from "@/lib/history";
import type { ReaderCard } from "@/features/reader/next-question";
import { isNarrow } from "./narrow";

/**
 * The settings' tabs in the order shown: the app as a whole, what the AI works with, projects, notifications and
 * phone, then this PC and updates. The settings open on the first one unless the opening names another.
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
 * The page the settings are on: a tab of the app's, or a project's settings and Create project (`project` left out).
 * `request` counts openings, so asking for a tab of the open settings moves them there without remounting them.
 */
export type SettingsOpening = { kind: "settings"; tab?: SettingsTab; focus?: SettingsFocus; request: number } | ProjectDialogTarget;

/**
 * The one thing open over the page for a while: a modal dialog (diagnostics, the close confirmation of a run) or an
 * input drawn in the reader. Retained input data lives in draft-store, independently of this display state.
 */
export type OpenDialog =
  | { kind: "diagnostics" }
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
  /** The settings, from their opening until they are closed: what is typed in them stays while something else is in front. */
  settings: SettingsOpening | null;
  /** Whether the settings are what the URL names: their tab is in front on the desk, or their sheet is up on a phone. */
  settingsShown: boolean;
  /** Shows another tab of the settings, or of the project's settings, that are open. */
  showSettingsTab: (tab: SettingsTab) => void;
  showProjectTab: (tab: ProjectTab) => void;
  /** Shows the page of the settings the URL names; a page already open stays as it is. With none named, a phone's sheet closes and the desk's tab stays behind. */
  showSettingsAt: (address: string | null) => void;
  /** Holds the settings to what the desk has: open on `page` behind its other tabs if they are not open yet, or gone with their tab (null). */
  keepSettings: (page: string | null) => void;
  openRun: (target: RunFormTarget) => void;
  /** Opens the page of the settings an address names. */
  openSettingsPage: (address: string) => void;
  open: (kind: "settings" | "diagnostics", options?: { tab?: SettingsTab; focus?: SettingsFocus }) => void;
  /** Create project with no `project`; a project's settings with its ID, on the requested tab or at its policy. */
  openProject: (project?: string, at?: ProjectTab | ProjectDialogTarget["focus"]) => void;
  openInput: (input: Omit<OpenInput, "kind">) => void;
  /** Closes the open dialog or input. */
  close: () => void;
  /** Closes the settings, for `afterClose` where that is what they are closed for. They ask first about unsaved changes. A phone goes back over every step taken in them, so a later Back does not open them again. */
  closeSettings: (afterClose?: () => void) => void;
  /**
   * Leaves what is in front for another place in the app: a page of How to use, and the settings, for which that place
   * becomes a step of its own (Back shows them again where they were). They close on a phone and stay as a tab on the desk.
   */
  leaveSettings: (move: () => void) => void;
};

const NEW_PROJECT = "new";
const isTab = <T extends string>(tabs: readonly T[], value: string | undefined): value is T => tabs.some(tab => tab === value);

/**
 * The page of the settings an opening shows, as the URL's `settings` names it, or null for none: a tab of
 * the settings (`policy`), a project's settings (`P5`, `P5.models` on a tab but its first) or Create project (`new`).
 * What brings a part of the page into view (`focus`) belongs to the opening alone.
 */
export function settingsAddress(opening: SettingsOpening | null): string | null {
  if (!opening) return null;
  if (opening.kind === "settings") return opening.tab ?? SETTINGS_TABS[0];
  if (opening.project === undefined) return NEW_PROJECT;
  return opening.tab && opening.tab !== PROJECT_TABS[0] ? `${opening.project}.${opening.tab}` : opening.project;
}

/** The opening an address names, or null when it names no page of the settings. */
export function settingsAt(address: string | null): SettingsOpening | null {
  if (address === null) return null;
  if (isTab(SETTINGS_TABS, address)) return { kind: "settings", tab: address, request: 0 };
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

type Settings = Pick<DialogState, "settings" | "settingsShown">;
/** The page of the settings in front, as the URL names it. */
export const openSettingsAddress = ({ settings, settingsShown }: Settings = useDialogStore.getState()) =>
  settingsShown ? settingsAddress(settings) : null;
/** Whether the person has something in front of the page they were on: a dialog, an input or the settings. */
export const somethingOpened = ({ dialog, settingsShown }: Pick<DialogState, "dialog" | "settingsShown"> = useDialogStore.getState()) =>
  dialog !== null || settingsShown;

const CLOSED: Settings = { settings: null, settingsShown: false };
let openings = 0;
/** Each opening has its number, so asking for the page already open brings its part into view without remounting the settings. */
const opened = (next: SettingsOpening): Settings => ({ settings: { ...next, request: ++openings }, settingsShown: true });

type LeaveGuard = (leave: () => void, tab?: DraftTab) => void;
type SettingsKind = SettingsOpening["kind"];
const leaveGuards = new Map<SettingsKind, LeaveGuard>();

/** Moves out of a page of the settings consult its editor before leaving its draft. */
export function guardSettingsLeave(kind: SettingsKind, guard: LeaveGuard) {
  leaveGuards.set(kind, guard);
  return () => { if (leaveGuards.get(kind) === guard) leaveGuards.delete(kind); };
}

export const useDialogStore = create<DialogState>((set, get) => {
  const openPage = (next: SettingsOpening) => {
    showApp();
    const { settings } = get();
    // Asked for the page they are on, the settings come forward as they stand, with what is typed in them.
    if (settings && !next.focus && settingsAddress(settings) === settingsAddress(next)) navigate(() => set({ settingsShown: true, dialog: null }));
    else leaveSettingsDraft(() => navigate(() => set({ ...opened(next), dialog: null })), next);
  };

  return {
    ...CLOSED,
    dialog: null,
    showSettingsTab: (tab) => navigate(() => set(({ settings }) => settings?.kind === "settings" && settings.tab !== tab
      ? { settings: { ...settings, tab, focus: undefined } } : {})),
    showProjectTab: (tab) => navigate(() => set(({ settings }) => settings?.kind === "project" && settings.tab !== tab
      ? { settings: { ...settings, tab, focus: undefined } } : {})),
    showSettingsAt: (address) => set((state) => {
      const next = settingsAt(address);
      if (!next) return isNarrow() ? CLOSED : { settingsShown: false };
      return settingsAddress(state.settings) === address ? { settingsShown: true } : opened(next);
    }),
    keepSettings: (page) => set((state) => {
      if (page === null) return CLOSED;
      const next = state.settings ? null : settingsAt(page);
      return next ? { ...opened(next), settingsShown: false } : state;
    }),
    openRun: (target) => set({ dialog: { kind: "run", ...target } }),
    open: (kind, options) => {
      if (kind === "diagnostics") { set({ dialog: { kind } }); return; }
      const { settings } = get();
      // Asked for no tab, the settings come back on the one they are on.
      const tab = options?.tab ?? (settings?.kind === "settings" ? settings.tab : undefined) ?? SETTINGS_TABS[0];
      openPage({ kind, ...options, tab, request: 0 });
    },
    openSettingsPage: (address) => { const page = settingsAt(address); if (page) openPage(page); },
    openProject: (project, at) => openPage({ kind: "project", project, ...(at === "policy" ? { focus: at } : { tab: at }), request: 0 }),
    openInput: (input) => get().leaveSettings(() => navigate(() => set({ dialog: { kind: "input", ...input } }))),
    close: () => set({ dialog: null }),
    closeSettings: (afterClose) => leaveSettingsDraft(() => {
      if (afterClose) forgetOrigin();
      if (get().settings) navigate(() => set(CLOSED), { write: isNarrow() ? { closes: "settings" } : "close" });
      afterClose?.();
    }),
    leaveSettings: (move) => {
      showApp();
      if (!get().settingsShown) { move(); return; }
      // Left first and written with the move's own step, which reads the settings from the URL it leaves.
      const leave = (left: Partial<Settings>) => { set(left); move(); navigate(() => {}); };
      if (isNarrow()) leaveSettingsDraft(() => leave(CLOSED));
      else leave({ settingsShown: false });
    },
  };
});

/** Runs `leave` once the open settings let their draft go. `next`: the page of the settings it goes to. */
export function leaveSettingsDraft(leave: () => void, next?: SettingsOpening) {
  const { settings } = useDialogStore.getState();
  const guard = settings && leaveGuards.get(settings.kind);
  // A tab is named only for a move inside the app's settings: any other leaves every draft of this page.
  if (guard) guard(givenLater(leave), next?.kind === "settings" && settings.kind === "settings" ? next.tab : undefined);
  else leave();
}

/**
 * Opens the settings: at `tab`, or left out, on the page they are on or else the first one; `focus` brings that part into view.
 */
export const openSettings = (tab?: SettingsTab, focus?: SettingsFocus) =>
  useDialogStore.getState().open("settings", tab ? { tab, ...focus ? { focus } : {} } : undefined);

export const SETTINGS_TITLE = { settings: "settings.title", project: "project.settingsTitle", create: "project.title" } as const;
export type SettingsSurface = keyof typeof SETTINGS_TITLE;

/** Whose settings an opening shows, which names them. */
export function settingsSurfaceKind(opening: SettingsOpening | null): SettingsSurface | null {
  if (opening?.kind === "project") return opening.project === undefined ? "create" : "project";
  return opening?.kind ?? null;
}
