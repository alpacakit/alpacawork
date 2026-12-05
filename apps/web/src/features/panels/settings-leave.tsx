import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { guardDialogLeave } from "@/state/dialog-store";

type Draft = { dirty: boolean; busy: boolean; discard: () => void };
type ReadDraft = () => Draft;

const SettingsLeave = createContext<{
  register: (read: ReadDraft) => () => void;
  leave: (move: () => void) => void;
} | null>(null);

export const useSettingsLeave = () => useContext(SettingsLeave);

export function useSettingsDraft(draft: Draft) {
  const register = useSettingsLeave()?.register;
  const latest = useRef(draft);
  latest.current = draft;
  useLayoutEffect(() => register?.(() => latest.current), [register]);

  // A same-page Back uses the dialog. Only the browser can ask about leaving this document.
  useLayoutEffect(() => {
    if (!draft.dirty || !register) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft.dirty, register]);
}

/** A move is committed only when drafts are clean, or the person explicitly discards them. */
export function SettingsDraftNavigation({ kind, children }: { kind: "settings" | "project"; children: ReactNode }) {
  const { t } = useTranslation("panels");
  const drafts = useRef(new Set<ReadDraft>());
  const [next, setNext] = useState<(() => void) | null>(null);
  const register = useCallback((read: ReadDraft) => {
    drafts.current.add(read);
    return () => { drafts.current.delete(read); };
  }, []);
  const leave = useCallback((move: () => void) => {
    if (next) return;
    const current = Array.from(drafts.current, read => read());
    if (current.some(draft => draft.busy)) return;
    if (!current.some(draft => draft.dirty)) { move(); return; }
    setNext(held => held ?? move);
  }, [next]);
  useLayoutEffect(() => guardDialogLeave(kind, leave), [kind, leave]);

  const dismiss = () => setNext(null);
  const discard = () => {
    dismiss();
    for (const read of drafts.current) {
      const draft = read();
      if (draft.dirty) draft.discard();
    }
    next?.();
  };
  return <SettingsLeave.Provider value={{ register, leave }}>
    {children}
    <Dialog open={next !== null} onOpenChange={open => { if (!open) dismiss(); }}>
      <DialogContent>
        <DialogHeading title={t("settings.leave.title")} description={t("settings.leave.description")} />
        <DialogBody>
          <DialogFooter className="mt-0 flex-wrap border-t-0 pt-0 narrow:mt-0">
            <Button type="button" onClick={dismiss}>{t("settings.leave.keepEditing")}</Button>
            <Button type="button" variant="outline" className="text-error" onClick={discard}>{t("settings.discard")}</Button>
          </DialogFooter>
        </DialogBody>
      </DialogContent>
    </Dialog>
  </SettingsLeave.Provider>;
}
