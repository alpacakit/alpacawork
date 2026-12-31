import { modelRuleId, type ModelRuleKey } from "@alpacawork/contract";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Message } from "@/components/ui/message";
import { useProjects, useWorkspaceInfo } from "@/data/queries";
import { modelTable, type ModelSaveRefusal, type Scope } from "@/features/panels/model-draft";
import { modelPlaces, ModelRefusalText, refusalDestination, scopeChain } from "@/features/panels/model-refusal";
import { deletedModelsQuery, modelSettingsQuery } from "@/features/panels/model-settings-query";
import { openSettings } from "@/state/dialog-store";
import { linkedTarget } from "./linked-target";

/** Why model settings cannot go back, in the words the settings tab refuses a save with, and the way to what to change. */
export function ModelRestoreFailure({ refusal, scope: from, title, onLeave, onOpenView }: {
  refusal: ModelSaveRefusal; scope: Scope; title: string; onLeave: () => void; onOpenView: (view: string) => void;
}) {
  const { t } = useTranslation("changes");
  const { t: panels } = useTranslation("panels");
  const root = useWorkspaceInfo((info) => info.root);
  const projects = useProjects();
  const destination = refusalDestination(refusal);
  // Several settings can go back at once: the refused one is read where it stands, not where the reader started.
  const scope = destination ? destination.key.project : from;
  const live = useQuery(modelSettingsQuery(root, scope)), deleted = useQuery(deletedModelsQuery(root, scope));
  const places = useMemo(() => {
    const views = [...live.data?.rows ?? [], ...live.data?.editor?.related ?? [], ...deleted.data?.rows ?? []];
    return modelPlaces(panels, views, modelTable(views, new Map(), scopeChain(scope, projects), []), projects);
  }, [live.data, deleted.data, projects, scope, panels]);
  const leadTo = (key: ModelRuleKey) => linkedTarget({ target: { kind: "model-rule", id: modelRuleId(key) }, project: key.project }, onOpenView, {});
  // A deleted row is restored where it was defined, which the orders using it need not share.
  const gone = refusal.kind === "work_in_use" && deleted.data?.rows.find(({ key }) => key.work === refusal.work)?.key;
  const link = refusal.kind === "no_launch_candidates" || refusal.kind === "unavailable_models"
    ? { label: "detail.openAgentSettings" as const, open: () => openSettings("ai") }
    : destination && leadTo(gone || destination.key);
  return <Message data-change-restore-error tone="error" size="band" title={title}
    description={live.isPending || deleted.isPending ? undefined : <ModelRefusalText refusal={refusal} places={places} restoring />}
    action={link ? { label: t(link.label), run: () => { onLeave(); link.open(); } } : undefined} />;
}
