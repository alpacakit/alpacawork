import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import { BackButton } from "@/components/ui/back-button";
import { SheetScrollRoom } from "@/components/ui/bottom-sheet";
import { HEAD_ROW } from "@/components/ui/reading";
import { Column, ColumnSlot } from "@/features/inbox/column";
import { FrameButton } from "@/features/reader/ReaderHeader";
import { COLUMN } from "@/features/reader/reading-column";
import { SHEET_SURFACE, StandingGrip, TaskSheet, useSheetControl } from "@/features/reader/TaskSheet";
import { useCloseOnPhoneBack } from "@/lib/close-on-back";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { giveFocusBackLater, openerChain, rememberOpener } from "@/lib/focus-return";
import { focusOpeningForm, useOpeningFocus } from "@/lib/opening-focus";
import { ScrollEdgeBox } from "@/lib/scroll-edge";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { SETTINGS_TITLE, settingsSurfaceKind, useDialogBack, useDialogStore, type SettingsSurface } from "@/state/dialog-store";
import { useNarrow } from "@/state/view-store";
import { SettingsPromptChips } from "./SettingsPromptChips";
import { useSettingsGuidance } from "./settings-guidance";

const Surface = createContext<{ kind: SettingsSurface; label: string }>({ kind: "settings", label: "" });

/** The one face of the settings, a project's settings and Create project, in the page's column or, on a phone, its sheet. */
export function SettingsFrame({ kind, children }: { kind: SettingsSurface; children: ReactNode }) {
  const { t } = useTranslation("panels");
  const label = t(SETTINGS_TITLE[kind]);
  const narrow = useNarrow();
  const root = useRef<HTMLElement>(null);
  const { close } = useFace(root);
  const face = <Surface value={{ kind, label }}>{children}</Surface>;
  if (narrow) return <SettingsSheet root={root} kind={kind} label={label} close={close}>{face}</SettingsSheet>;
  return <ColumnSlot ref={root as RefObject<HTMLDivElement | null>} data-inbox-face-pane data-settings-column>
    <Column label={label} className="flex-1">{face}</Column>
  </ColumnSlot>;
}

/** The opener is held for the lifetime of the face, including moves between the pages inside it. */
function useFace(root: RefObject<HTMLElement | null>) {
  const close = useDialogStore(state => state.close);
  const [opener] = useState(() => openerChain(document.activeElement));
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    rememberOpener(node, opener);
    return () => {
      const doc = node.ownerDocument;
      if (node.contains(doc.activeElement) || doc.activeElement === doc.body) giveFocusBackLater(opener, doc.defaultView);
    };
  }, [root, opener]);
  useEscapeLayer(true, ESCAPE_LAYER.face, event => {
    // Escape inside an editor keeps the face open.
    if (event.target instanceof Element && event.target.closest("input:not([type=button]), textarea, [contenteditable=true], [role=searchbox]")) return;
    close();
  });
  return { close };
}

/** The sheet covers what opened it, so it takes the focus: itself, or the form's first field where something is made. */
function SettingsSheet({ root, kind, label, close, children }: {
  root: RefObject<HTMLElement | null>; kind: SettingsSurface; label: string; close: () => void; children: ReactNode;
}) {
  const [whole, setWhole] = useState(true);
  const leave = () => { close(); return settingsSurfaceKind(useDialogStore.getState().dialog) === null; };
  useCloseOnPhoneBack(true, close);
  useOpeningFocus(kind, () => () => {
    if (kind === "create") return { complete: focusOpeningForm(root.current?.querySelector("form") ?? null), focus: () => {} };
    root.current?.focus({ preventScroll: true });
    return { complete: true, focus: () => {} };
  });
  return <TaskSheet whole={whole} onWhole={setWhole} onClose={leave} rising>
    <section ref={root} tabIndex={-1} aria-label={label} data-settings-column className={cn(SHEET_SURFACE, "outline-none pb-(--coordinator-foot) [:root[data-keyboard-up]_&:focus-within]:pb-0")}>
      <StandingGrip />{children}
    </section>
  </TaskSheet>;
}

/** The face's head: its name, the way back and its close; `children` are the tabs. A phone's sheet is moved by its first row. */
export function SettingsBar({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  const close = useDialogStore(state => state.close);
  const back = useDialogBack();
  const behind = useDialogStore(state => state.behind.at(-1));
  const { label } = useContext(Surface);
  const sheet = useSheetControl();
  const backButton = back && <BackButton data-dialog-back onClick={back}
    label={behind?.kind === "settings" ? t("panels:settings.title") : t("dialog.back")} />;
  const closeButton = <FrameButton icon="close" label={t("translation:dialog.close")} onPress={close} />;
  if (sheet) return <header className="flex-none border-b border-line">
    <div {...sheet.grip} className={cn("flex min-w-0 items-center pe-2", back ? "ps-3" : "ps-5", HEAD_ROW)}>
      {backButton}
      <h1 className="m-0 min-w-0 flex-1 cap-truncate text-md font-semibold text-ink">{label}</h1>
      {closeButton}
    </div>
    {children && <div className="flex px-3">{children}</div>}
  </header>;
  return <header data-inbox-tabbar className="flex min-w-0 gap-2 px-3">
    {backButton}
    <h1 className={cn("m-0 flex-none px-1 text-sm font-semibold text-ink", children && "border-e border-line pe-3")}>{label}</h1>
    {children}
    <span className="ms-auto flex flex-none">{closeButton}</span>
  </header>;
}

/**
 * A page's head (its name, what it is, then words to ask an agent) is drawn here alone, over its body.
 * The scrolling box fills a pane that clips, so its focus ring is drawn inside it, round its corner.
 * It is the containing block of everything it scrolls (`relative`). Without it an absolute box inside, such as
 * screen-reader-only text far down the page, hangs off the window, and the window itself can then be scrolled, taking
 * its title and tabs out of sight with nothing to bring them back.
 */
export function SettingsBody({ children, heading, description, examples, ...props }: ComponentProps<"div"> & {
  heading?: ReactNode; description?: string; examples?: boolean;
}) {
  const guidance = useSettingsGuidance();
  const hasExamples = Boolean(examples && guidance?.examples.length);
  return <ScrollEdgeBox tabIndex={0} data-sheet-scroll data-slot="settings-body" data-settings-face-scroll {...props} ref={useComposedRefs(props.ref, measureScrollGutter)}
    className={cn("relative min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-ee-surface scroll-gutter [--scroll-room:--spacing(5)] focus-visible:focus-inset narrow:rounded-none", props.className)}>
    <div className={cn(COLUMN.body, "py-6 narrow:py-5")}>
      {heading && <h2 className={cn("m-0 text-lg font-semibold text-ink", !description && !hasExamples && "mb-6")}>{heading}</h2>}
      {description && <p className={cn("m-0 text-sm text-muted [word-break:auto-phrase]", heading ? "mt-2" : "mt-0", !hasExamples && "mb-6")}>{description}</p>}
      {hasExamples && <SettingsPromptChips className={heading || description ? "mt-3" : "mt-0"} />}
      {children}
    </div>
    <SheetScrollRoom />
  </ScrollEdgeBox>;
}

export function SettingsFooter({ children, ...props }: ComponentProps<"div">) {
  return <div className="flex-none border-t border-line px-5 has-[>div:empty]:hidden"><div {...props}
    className={cn(COLUMN.body, "py-3 empty:hidden", props.className)}>{children}</div></div>;
}
