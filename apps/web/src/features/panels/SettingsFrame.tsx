import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode, type RefObject } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { BackButton } from "@/components/ui/back-button";
import { SheetScrollRoom } from "@/components/ui/bottom-sheet";
import { OpenedPlace, useOpeningState } from "@/components/ui/opened-place";
import { HEAD_ROW } from "@/components/ui/reading";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { FrameButton } from "@/features/reader/ReaderHeader";
import { COLUMN } from "@/features/reader/reading-column";
import { SHEET_SURFACE, StandingGrip, TaskSheet, useSheetControl } from "@/features/reader/TaskSheet";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { giveFocusBackLater, openerChain, rememberOpener } from "@/lib/focus-return";
import { focusOpeningForm, useOpeningFocus } from "@/lib/opening-focus";
import { ScrollEdgeBox } from "@/lib/scroll-edge";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { PROJECT_TABS, SETTINGS_TABS, SETTINGS_TITLE, settingsAddress, settingsAt, useDialogStore, type DraftTab, type SettingsOpening, type SettingsSurface } from "@/state/dialog-store";
import { backInSettings, settingsBehind, subscribeStep } from "@/state/history-step";
import { useNarrow } from "@/state/view-store";
import { SettingsExamples } from "./SettingsExamples";
import { useSettingsGuidance } from "./settings-guidance";

/** The column a page is read in, for the page and for what stands in its place until it is read. */
const PAGE_COLUMN = cn(COLUMN.body, "py-6 narrow:py-5");

/** One opening of the face: what was opened, where the face's head stands, and where each page was read (`read`). */
const Surface = createContext<{ label: string; opening: SettingsOpening | null; head: HTMLElement | null; read: Map<string, number> }>({
  label: "", opening: null, head: null, read: new Map(),
});
/** What the page is opened at. Pages take it from here, not from the store, which is at the next one while they are kept. */
export const useSettingsOpening = () => useContext(Surface).opening;

/** Settings goes on from tab to tab as one opening; each opening of a project, or of Create project, is one of its own. */
const openingId = (opening: SettingsOpening | null) => opening?.kind === "project" ? `${opening.project ?? ""}:${opening.request}` : "settings";
/** The opening as the tab on screen shows it (`page`), which may still be the one before the picked one. */
function openingOn(opening: SettingsOpening | null, page: DraftTab | undefined): SettingsOpening | null {
  if (!page || !opening) return opening;
  const picked = opening.tab ?? (opening.kind === "settings" ? SETTINGS_TABS : PROJECT_TABS)[0];
  // The part the opening goes to is in the picked tab.
  return page === picked ? opening : { ...opening, tab: page, focus: undefined } as SettingsOpening;
}

/**
 * The settings, a project's settings and Create project: what their tab on the desk holds or, on a phone, a sheet.
 * It is one element at every width: only the sheet around it is on or off, so a draft stays when the width changes.
 */
export function SettingsFrame({ kind, children }: { kind: SettingsSurface; children: ReactNode }) {
  const { t } = useTranslation("panels");
  const opening = useDialogStore(state => state.settings);
  const front = useDialogStore(state => state.settingsShown);
  // A project's settings are named by the project, so its page says whose they are however far it is scrolled.
  const project = useWorkspaceInfo(info => opening?.kind === "project" ? info.projects.find(({ id }) => id === opening.project)?.title : undefined);
  // The one on screen: the one before stays until the opened one is read (OpenedPlace).
  const [shown, setShown] = useState(kind);
  const [head, setHead] = useState<HTMLElement | null>(null);
  const narrow = useNarrow();
  const root = useRef<HTMLElement>(null);
  useFace(root, front, narrow);
  const close = useDialogStore(state => state.closeSettings);
  // Where each page was read, for as long as the settings stay open.
  const [read] = useState(() => new Map<string, number>());
  const [whole, setWhole] = useState(true);
  const leave = () => { close(); return useDialogStore.getState().settings === null; };
  // The sheet covers what opened it, so it takes the focus: itself, or the form's first field where something is made.
  useOpeningFocus(shown, () => narrow ? () => {
    if (shown === "create") return { complete: focusOpeningForm(root.current?.querySelector("form") ?? null), focus: () => {} };
    root.current?.focus({ preventScroll: true });
    return { complete: true, focus: () => {} };
  } : null);
  return <TaskSheet on={narrow && front} whole={whole} onWhole={setWhole} onClose={leave} rising>
    <section ref={root} tabIndex={narrow ? -1 : undefined} aria-label={t(SETTINGS_TITLE[shown])} data-settings-column
      className={narrow ? cn(SHEET_SURFACE, "outline-none pb-(--coordinator-foot) [:root[data-keyboard-up]_&:focus-within]:pb-0")
        : "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"}>
      <StandingGrip />
      <div ref={setHead} className="contents" />
      {/* The first page comes whole as well: drawn as each of its reads arrives, it would move under the reader. */}
      <OpenedPlace id={openingId(opening)} within="settings" onShown={() => setShown(kind)}
        waiting={<div className={PAGE_COLUMN}><RegionSkeleton shape="settingRows" /></div>}>
        <Surface value={{ label: project ?? t(SETTINGS_TITLE[kind]), opening, head, read }}>{children}</Surface>
      </OpenedPlace>
    </section>
  </TaskSheet>;
}

/** The opener is held for the lifetime of the face, including moves between the pages inside it. */
function useFace(root: RefObject<HTMLElement | null>, front: boolean, sheet: boolean) {
  const [opener] = useState(() => openerChain(document.activeElement));
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    rememberOpener(node, opener);
    return () => {
      const doc = node.ownerDocument;
      if (node.contains(doc.activeElement) || doc.activeElement === doc.body) giveFocusBackLater(opener);
    };
  }, [root, opener]);
  useEscapeLayer(front, ESCAPE_LAYER.face, event => {
    // Escape inside an editor leaves the editor and keeps the face open; the next one goes back, or closes the tab as
    // it does any other. An editor outside the face (the coordinator's input) keeps its own.
    const editor = event.target instanceof Element ? event.target.closest<HTMLElement>("input:not([type=button]), textarea, [contenteditable=true], [role=searchbox]") : null;
    if (editor) {
      if (root.current?.contains(editor)) editor.blur();
      return true;
    }
    if (!sheet && !settingsBehind()) return false;
    backInSettings();
    return true;
  });
}

/**
 * The face's head: the way back and `children`, the tabs. A phone's sheet, which has no tab of the desk to say so, also
 * has its name and its close there, in the row that moves it.
 * It stands over the place the pages are kept in, so it is the opened page's from the press on, and its close and tabs work
 * while the page before is still on screen under it.
 */
export function SettingsBar({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  const close = useDialogStore(state => state.closeSettings);
  const behind = settingsAt(useSyncExternalStore(subscribeStep, settingsBehind));
  const { label, head } = useContext(Surface);
  const left = useOpeningState() === "left";
  const sheet = useSheetControl();
  const backButton = behind && <BackButton data-dialog-back onClick={backInSettings}
    label={behind.kind === "settings" ? t("panels:settings.title") : t("dialog.back")} />;
  if (!head || left) return null;
  if (sheet) return createPortal(<header className="flex-none border-b border-line">
    <div {...sheet.grip} className={cn("flex min-w-0 items-center pe-2", behind ? "ps-3" : "ps-5", HEAD_ROW)}>
      {backButton}
      <h1 dir="auto" className="m-0 min-w-0 flex-1 cap-truncate text-md font-semibold text-ink">{label}</h1>
      <FrameButton icon="close" label={t("translation:dialog.close")} onPress={() => close()} />
    </div>
    {children && <div className="flex px-3">{children}</div>}
  </header>, head);
  return (behind || children) && createPortal(<header className="flex min-w-0 flex-none items-center gap-2 border-b border-line px-3">
    {backButton}
    {children}
  </header>, head);
}

/** What a person does in a page, after which its position is theirs: pressing, typing, scrolling, a form taking them to a field. */
const ACTS = ["pointerdown", "keydown", "wheel", "focusin"] as const;

/**
 * Holds each page where it was read until the person acts in it, whatever its height does meanwhile: its content
 * arrives, the last page's leaves. No scroll is noted while it is held: the browser cuts the position of a page that is
 * still short, which is no place the person read.
 * An opening at one part of a page (`focus`) goes to that part instead.
 */
function usePageScroll(box: RefObject<HTMLElement | null>, opening: SettingsOpening | null) {
  const { read } = useContext(Surface);
  const page = settingsAddress(opening);
  const body = useRef<HTMLDivElement>(null);
  const toPart = !!opening && "focus" in opening && !!opening.focus;
  useLayoutEffect(() => {
    const area = box.current;
    const content = body.current;
    if (!area || !page || !content) return;
    const top = read.get(page) ?? 0;
    const sizes = new ResizeObserver(() => { area.scrollTop = top; });
    let held = !toPart;
    if (held) {
      area.scrollTop = top;
      for (const child of area.children) sizes.observe(child);
    }
    const note = () => {
      if (held) return;
      const position = area.scrollTop;
      read.set(page, position);
      // Saving may shorten the content or the footer. Keep the page long enough
      // to show this viewport, releasing the extra room as the reader scrolls up.
      content.style.minHeight = position > 0 ? `calc(100% + ${position}px)` : "";
    };
    const release = (event: Event) => {
      // Focus on the box itself is no act in the page.
      if (event.type === "focusin" && event.target === area) return;
      if (!held) return;
      held = false;
      sizes.disconnect();
      note();
    };
    area.addEventListener("scroll", note, { passive: true });
    for (const act of ACTS) area.addEventListener(act, release, { capture: true, passive: true });
    return () => {
      sizes.disconnect();
      content.style.minHeight = "";
      area.removeEventListener("scroll", note);
      for (const act of ACTS) area.removeEventListener(act, release, true);
    };
  }, [box, page, read, toPart]);
  return body;
}

/**
 * A page's head (its name, what it is, then words to ask an agent) is drawn here alone, over its body.
 * The scrolling box fills a pane that clips, so its focus ring is drawn inside it, round its corners.
 * It is the containing block of everything it scrolls (`relative`). Without it an absolute box inside, such as
 * screen-reader-only text far down the page, hangs off the window, and the window itself can then be scrolled, taking
 * its title and tabs out of sight with nothing to bring them back.
 * Beside a wide bar its sides keep room for a ground that hangs past the words (--scroll-hang; the check catalog's headings).
 */
export function SettingsBody({ children, heading, description, examples, page, ...props }: ComponentProps<"div"> & {
  heading?: ReactNode; description?: ReactNode; examples?: boolean; page?: DraftTab;
}) {
  const opening = openingOn(useSettingsOpening(), page);
  const guidance = useSettingsGuidance(opening);
  const requests = examples && guidance?.examples.length ? guidance.examples : undefined;
  const box = useRef<HTMLDivElement>(null);
  const body = usePageScroll(box, opening);
  return <ScrollEdgeBox tabIndex={0} data-sheet-scroll data-slot="settings-body" data-settings-face-scroll {...props} ref={useComposedRefs(box, props.ref, measureScrollGutter)}
    className={cn("relative min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-b-surface scroll-gutter [--scroll-hang:--spacing(2)] [--scroll-room:--spacing(5)] focus-visible:focus-inset narrow:rounded-none", props.className)}>
    <div ref={body} className={PAGE_COLUMN}>
      {heading && <h2 className={cn("m-0 text-lg font-semibold text-ink", !description && !requests && "mb-6")}>{heading}</h2>}
      {description && <p className={cn("m-0 text-sm text-muted [word-break:auto-phrase]", heading ? "mt-2" : "mt-0", !requests && "mb-6")}>{description}</p>}
      {requests && <SettingsExamples examples={requests} className={heading || description ? "mt-3" : "mt-0"} />}
      {children}
    </div>
    <SheetScrollRoom />
  </ScrollEdgeBox>;
}

export function SettingsFooter({ children, ...props }: ComponentProps<"div">) {
  return <div className="flex-none border-t border-line px-5 has-[>div:empty]:hidden"><div {...props}
    className={cn(COLUMN.body, "py-3 empty:hidden", props.className)}>{children}</div></div>;
}
