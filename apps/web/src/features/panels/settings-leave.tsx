import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { guardDialogLeave, type DraftTab } from "@/state/dialog-store";
import { desktopShell } from "@/lib/desktop-shell";
import { useHoldReload } from "@/features/update/reload-holds";

/** `tabs`: the tabs of the open dialog the draft spans (the settings' or a project's); moving among them keeps it. */
type Draft = { dirty: boolean; busy: boolean; tabs?: readonly DraftTab[]; discard: () => void };
type ReadDraft = () => Draft;

const SettingsLeave = createContext<{
  register: (read: ReadDraft) => () => void;
  leave: (move: () => void, tab?: DraftTab) => void;
} | null>(null);

export const useSettingsLeave = () => useContext(SettingsLeave);

export function useSettingsDraft(draft: Draft) {
  const register = useSettingsLeave()?.register;
  const latest = useRef(draft);
  latest.current = draft;
  useLayoutEffect(() => register?.(() => latest.current), [register]);
  const desktop = !!desktopShell();
  useHoldReload(desktop && draft.dirty && !!register);

  // The desktop reads the reload hold. In a browser, use the standard document-leave prompt.
  useLayoutEffect(() => {
    if (desktop || !draft.dirty || !register) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [desktop, draft.dirty, register]);
}

/** A move is committed only when drafts are clean, or the person explicitly discards them. */
export function SettingsDraftNavigation({ kind, children }: { kind: "settings" | "project"; children: ReactNode }) {
  const { t } = useTranslation("panels");
  const drafts = useRef(new Set<ReadDraft>());
  const [next, setNext] = useState<{ move: () => void; leaving: ReadDraft[] } | null>(null);
  const register = useCallback((read: ReadDraft) => {
    drafts.current.add(read);
    return () => { drafts.current.delete(read); };
  }, []);
  const leave = useCallback((move: () => void, tab?: DraftTab) => {
    if (next) return;
    // A move within a draft's tabs retains that draft, even when its fields are split across tabs.
    const leaving = [...drafts.current].filter(read => !tab || !read().tabs?.includes(tab));
    if (leaving.some(read => read().busy)) return;
    if (!leaving.some(read => read().dirty)) { move(); return; }
    setNext(held => held ?? { move, leaving });
  }, [next]);
  useLayoutEffect(() => guardDialogLeave(kind, leave), [kind, leave]);

  const dismiss = () => setNext(null);
  const discard = () => {
    if (!next) return;
    dismiss();
    for (const read of next.leaving) {
      if (!drafts.current.has(read)) continue;
      const draft = read();
      if (draft.dirty) draft.discard();
    }
    next.move();
  };
  return <SettingsLeave.Provider value={{ register, leave }}>
    {children}
    <Dialog open={next !== null} onOpenChange={open => { if (!open) dismiss(); }}>
      <DialogContent>
        <DialogHeading title={t("settings.leave.title")} description={t("settings.leave.description")} />
        <DialogBody>
          <DialogFooter className="flex-wrap">
            <Button type="button" onClick={dismiss}>{t("settings.leave.keepEditing")}</Button>
            <Button type="button" variant="outline" className="text-error" onClick={discard}>{t("settings.discard")}</Button>
          </DialogFooter>
        </DialogBody>
      </DialogContent>
    </Dialog>
  </SettingsLeave.Provider>;
}
