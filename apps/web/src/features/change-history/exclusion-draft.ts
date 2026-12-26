import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { useWorkspaceInfo } from "@/data/queries";
import { notify } from "@/lib/notify";
import { EXCLUSION_WRITES, exclusionsRead, useChangeExclusions, writeExclusions } from "./data";

/**
 * Rules typed over those of revision `from` and not saved yet. `unsaved` says why the last save was not made: the rules
 * were `changed` elsewhere meanwhile, or it `failed`.
 */
type Draft = { rules: string; from: number; unsaved?: "changed" | "failed" };

/** Held outside the dialog, whose closing saves: what could not be saved is there when it opens again. */
const useDrafts = create<Record<string, Draft | undefined>>(() => ({}));

export function useExclusionDraft() {
  const client = useQueryClient(), root = useWorkspaceInfo((info) => info.root);
  const { data: saved } = useChangeExclusions(), draft = useDrafts((drafts) => drafts[root]);
  const { t } = useTranslation("changes");
  const shown = useRef(false);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
  const held = () => useDrafts.getState()[root];
  const put = (next: Draft | undefined) => useDrafts.setState({ [root]: next });
  // Saves run one after another, each reading the draft as it starts: the one before may have moved what it is over.
  const { mutate } = useMutation({
    scope: EXCLUSION_WRITES,
    meta: { errorToast: false },
    // Beside the field the rules changed elsewhere are shown; once it is closed, a toast says where the words are.
    onError: (error) => {
      // Every refusal ends here, also one made before anything is sent, as while out of reach.
      const typed = held(), why = typed && (typed.unsaved ?? "failed");
      put(typed && { ...typed, unsaved: why });
      if (!shown.current && why) notify.error(t(`exclusions.unsaved.${why}`), { detail: t("exclusions.kept", { place: t("group.settings") }) });
      else if (why !== "changed") notify.failure(error, { about: "save change exclusions" });
    },
    mutationFn: async () => {
      const sent = held();
      if (!sent) return;
      const settle = (revision: number) => {
        const now = held();
        put(now && now.rules !== sent.rules ? { rules: now.rules, from: revision } : undefined);
      };
      try { settle((await writeExclusions(client, { rules: sent.rules, expectedRevision: sent.from })).revision); }
      catch (error) {
        const now = await client.fetchQuery({ ...exclusionsRead(root), staleTime: 0 }).catch(() => undefined);
        const moved = !!now && now.revision > sent.from;
        // The save was made and only its answer lost, or someone else saved the same.
        if (moved && now.rules === sent.rules.replace(/\n+$/, "")) { settle(now.revision); return; }
        const typed = held();
        if (typed && moved) put({ ...typed, unsaved: "changed" });
        throw error;
      }
    },
  });
  return {
    saved, draft,
    type: (rules: string) => { if (saved) put({ ...(held() ?? { from: saved.revision }), rules }); },
    /** Once the rules are known to have changed elsewhere, only `replace` or `discard` settles which stand. */
    save: () => { const now = held(); if (now && now.unsaved !== "changed") mutate(); },
    replace: () => { const now = held(); if (now && saved) { put({ rules: now.rules, from: saved.revision }); mutate(); } },
    discard: () => put(undefined),
  };
}
