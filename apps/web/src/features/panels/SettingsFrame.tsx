import { createContext, Fragment, useContext, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BackButton } from "@/components/ui/back-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { PendingRegion } from "@/components/ui/loadable";
import { Column, ColumnSlot } from "@/features/inbox/column";
import { COLUMN } from "@/features/reader/reading-column";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { giveFocusBackLater, openerChain, rememberOpener } from "@/lib/focus-return";
import { focusOpeningForm } from "@/lib/opening-focus";
import { ScrollEdgeBox } from "@/lib/scroll-edge";
import { cn } from "@/lib/utils";
import { SETTINGS_TITLE, useDialogBack, useDialogStore, type SettingsSurface } from "@/state/dialog-store";
import { SettingsPromptChips } from "./SettingsPromptChips";
import { useSettingsGuidance } from "./settings-guidance";
import { useComposedRefs } from "radix-ui/internal";
import { measureScrollGutter } from "@/lib/scroll-gutter";

type BarProps = { title?: ReactNode; description?: string; children?: ReactNode };
type BodyProps = ComponentProps<"div"> & {
  heading?: ReactNode; description?: string; examples?: boolean;
};
type FooterProps = ComponentProps<"div">;

const faceParts = {
  Root: Fragment, Bar: FaceBar, Body: FaceBody, Footer: FaceFooter, Pending: FacePending,
  tabListClass: "min-w-0 flex-auto gap-0.5 py-1", tabClass: "px-1.5",
};
const dialogParts = {
  Root: ModalFrame, Bar: ModalBar, Body: ModalBody, Footer: ModalFooter, Pending: ModalPending,
  tabListClass: "-mx-1", tabClass: undefined,
};
const Parts = createContext<typeof faceParts | typeof dialogParts>(faceParts);
const Surface = createContext<{ kind: SettingsSurface; label: string }>({ kind: "settings", label: "" });

export function useSettingsFrame() {
  return useContext(Parts);
}

export function SettingsFrame({ kind, placement, children }: {
  kind: SettingsSurface; placement: "face" | "dialog"; children: ReactNode;
}) {
  const { t } = useTranslation("panels");
  const label = t(SETTINGS_TITLE[kind]);
  const page = <Surface value={{ kind, label }}>
    <Parts value={placement === "face" ? faceParts : dialogParts}>{children}</Parts>
  </Surface>;
  return placement === "face" ? <SettingsFace label={label}>{page}</SettingsFace> : page;
}

function ModalFrame({ children }: { children: ReactNode }) {
  const { kind } = useContext(Surface);
  const close = useDialogStore(state => state.close);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent size={kind === "create" ? "default" : "large"}
      className={kind === "create" ? "narrow:mt-3 narrow:h-[calc(var(--screen-height)-24px)] narrow:max-h-[calc(var(--screen-height)-24px)]" : undefined}
      {...(kind === "create" ? {} : { "aria-describedby": undefined })}
      onOpenAutoFocus={kind === "create" ? event => {
        if (focusOpeningForm((event.currentTarget as HTMLElement | null)?.querySelector("form") ?? null)) event.preventDefault();
      } : undefined}>
      {children}
    </DialogContent>
  </Dialog>;
}

/** The opener is held for the lifetime of the face, including moves between the pages inside it. */
function SettingsFace({ label, children }: { label: string; children: ReactNode }) {
  const close = useDialogStore(state => state.close);
  const root = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => openerChain(document.activeElement));
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    rememberOpener(node, opener);
    return () => {
      const doc = node.ownerDocument;
      if (node.contains(doc.activeElement) || doc.activeElement === doc.body) giveFocusBackLater(opener, doc.defaultView);
    };
  }, [opener]);
  useEscapeLayer(true, ESCAPE_LAYER.face, event => {
    // Escape inside an editor keeps the face open.
    if (event.target instanceof Element && event.target.closest("input:not([type=button]), textarea, [contenteditable=true], [role=searchbox]")) return;
    close();
  });
  return <ColumnSlot ref={root} data-inbox-face-pane data-settings-column>
    <Column label={label} className="flex-1">{children}</Column>
  </ColumnSlot>;
}

function useBar() {
  const { t } = useTranslation();
  const close = useDialogStore(state => state.close);
  const back = useDialogBack();
  const behind = useDialogStore(state => state.behind.at(-1));
  const { label: title } = useContext(Surface);
  return { t, title, close, back, backLabel: behind?.kind === "settings" ? t("panels:settings.title") : t("dialog.back") };
}

function FaceBar({ children }: BarProps) {
  const { t, title, close, back, backLabel } = useBar();
  return <header data-inbox-tabbar className="flex min-w-0 gap-2 px-3">
    {back && <BackButton data-dialog-back label={backLabel} onClick={back} />}
    <h1 className={cn("m-0 flex-none px-1 text-sm font-semibold text-ink", children && "border-e border-line pe-3")}>{title}</h1>
    {children}
    <Button type="button" variant="quiet" size="icon" aria-label={t("translation:dialog.close")} className="ms-auto"
      onClick={() => close()}><Icon name="close" /></Button>
  </header>;
}

function ModalBar({ title, description, children }: BarProps) {
  const bar = useBar();
  return <>
    <DialogHeading title={title ?? bar.title} description={description} back={bar.back} />
    {children && <div className="flex-none px-pane"><div className="border-b border-line">{children}</div></div>}
  </>;
}

/* A settings body is the containing block of everything it scrolls (`relative`). Without it an absolute box inside,
   such as screen-reader-only text far down the page, hangs off the window, and the window itself can then be
   scrolled, taking its title and tabs out of sight with nothing to bring them back. */

/** A page's head (its name, what it is, then words to ask an agent) is drawn here alone, over its body.
 * The scrolling box fills a pane that clips, so its focus ring is drawn inside it, round its corner. */
function FaceBody({ children, heading, description, examples, ...props }: BodyProps) {
  const guidance = useSettingsGuidance();
  const hasExamples = Boolean(examples && guidance?.examples.length);
  return <ScrollEdgeBox tabIndex={0} data-slot="settings-body" data-settings-face-scroll {...props} ref={useComposedRefs(props.ref, measureScrollGutter)}
    className={cn("relative min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-ee-surface scroll-gutter [--scroll-room:--spacing(5)] focus-visible:focus-inset", props.className)}>
    <div className={cn(COLUMN.body, "py-6")}>
      {heading && <h2 className={cn("m-0 text-lg font-semibold text-ink", !description && !hasExamples && "mb-6")}>{heading}</h2>}
      {description && <p className={cn("m-0 text-sm text-muted [word-break:auto-phrase]", heading ? "mt-2" : "mt-0", !hasExamples && "mb-6")}>{description}</p>}
      {hasExamples && <SettingsPromptChips className={heading || description ? "mt-3" : "mt-0"} />}
      {children}
    </div>
  </ScrollEdgeBox>;
}

function ModalBody({ children, heading: _heading, description, examples: _examples, ...props }: BodyProps) {
  const { kind } = useContext(Surface);
  return <DialogBody {...props} className={cn("relative", kind === "settings" && "border-t-0 pt-5", props.className)}>
    {kind === "settings" && description && <p className="mt-0 mb-6 text-sm text-muted [word-break:auto-phrase]">{description}</p>}
    {children}
  </DialogBody>;
}

function FaceFooter({ children, ...props }: FooterProps) {
  return <div className="flex-none border-t border-line px-5 has-[>div:empty]:hidden"><div {...props}
    className={cn(COLUMN.body, "py-3 empty:hidden", props.className)}>{children}</div></div>;
}

/** The face is on screen before its page's code: it is named and can be closed from its first frame. */
function FacePending() {
  return <><FaceBar /><FaceBody><PendingRegion pending shape="settingRows" /></FaceBody></>;
}

/** A dialog opens once, with its page: opening it for the wait would play its entrance twice. */
function ModalPending() {
  return null;
}

function ModalFooter(props: FooterProps) {
  return <DialogFooter {...props} className={cn("mt-0 block flex-none px-pane py-3 empty:hidden narrow:mt-0", props.className)} />;
}
