import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { policyKey, type Policy } from "@alpacawork/contract";
import { ChangeReasonField } from "@/components/settings/ChangeReasonField";
import { SettingFailure } from "@/components/settings/SettingReadFailure";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SettingsActions, useDraftStatus } from "@/components/settings/SettingsActions";
import { SettingSection } from "@/components/settings/SettingSection";
import { Button } from "@/components/ui/button";
import { ProjectTile } from "@/components/ui/project-tile";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { PolicyNotSaved, policyChanged, usePolicies, useSavePolicy } from "@/data/policies";
import { useProjects, useWriteDisabled } from "@/data/queries";
import { isAppFailure, problemText } from "@/features/forms/problem-text";
import { useHoldReload } from "@/features/update/reload-holds";
import { notify } from "@/lib/notify";
import { PolicyEditor, useShowPolicyProblem, type PolicyProblem } from "./PolicyEditor";
import { useSettingsDraft } from "./settings-leave";

/** One policy as typed, and the one it was typed over: written back to that, it is no draft. `problem` is why its last save was not made. */
type Draft = { text: string; over: Policy; problem?: PolicyProblem };

/**
 * The policy agents follow, all of it in one place: the global one, then every listed project's own under it, each in
 * a box to write in. One save writes those that changed, each against its own revision, so one refused stays as typed
 * while the others are saved.
 */
export function PolicySettingsTab({ actions }: { actions: HTMLElement | null }) {
  const { t } = useTranslation("panels");
  const projects = useProjects();
  const { query, policyOf } = usePolicies(null);
  const save = useSavePolicy(), denied = useWriteDisabled();
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const status = useDraftStatus();
  // The first policy the last save refused: its box is brought into view, since the boxes run past the screen.
  const [refused, setRefused] = useState<{ project: string | null } | null>(null);
  useShowPolicyProblem(refused && `policy-${policyKey(refused.project)}`, refused);
  const changed = [null, ...projects.map(({ id }) => id)].flatMap(project => {
    const draft = drafts[policyKey(project)];
    return draft && policyChanged(draft.over.text, draft.text) ? [{ project, draft }] : [];
  });
  const dirty = changed.length > 0;
  const put = (project: string | null, draft: Draft | null) => setDrafts(({ [policyKey(project)]: _, ...rest }) =>
    draft ? { ...rest, [policyKey(project)]: draft } : rest);
  const discard = () => { setDrafts({}); setReason(""); };
  useHoldReload(dirty);
  useSettingsDraft({ dirty, busy: saving, tabs: ["policy"], discard });

  const submit = async () => {
    setSaving(true);
    let failed = false, first: { project: string | null } | null = null;
    for (const { project, draft } of changed) {
      try {
        await save({ project, text: draft.text, expectedRevision: draft.over.revision, reason });
        put(project, null);
      } catch (error) {
        failed = true;
        if (!(error instanceof PolicyNotSaved) && isAppFailure(error)) { notify.failure(error, { about: "save policy" }); break; }
        first ??= { project };
        // What is typed stays; over a policy saved elsewhere meanwhile, saving again goes over that one.
        put(project, error instanceof PolicyNotSaved ? { ...draft, over: error.current ?? draft.over, problem: error }
          : { ...draft, problem: problemText(error) });
      }
    }
    setSaving(false);
    setRefused(first);
    if (!failed) setReason("");
  };

  if (!query.data) return query.isError
    ? <SettingFailure what={t("settings.policy.loadError")} error={query.error} retry={() => void query.refetch()} />
    : <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={6} /></SettingPlaceholder>;

  const editor = (policy: Policy, labelledBy: string, example: string, className: string) => {
    const key = policyKey(policy.project), held = drafts[key];
    // Only space around it typed is no draft to keep over a policy saved elsewhere since.
    const draft = held && (held.over.revision >= policy.revision || policyChanged(held.over.text, held.text)) ? held : undefined;
    const text = draft?.text ?? policy.text;
    return <PolicyEditor id={`policy-${key}`} project={policy.project} length={[...text].length} aria-labelledby={labelledBy}
      problem={draft?.problem} onTakeSaved={() => put(policy.project, null)}
      placeholder={example} className={className} value={text}
      // What was saved elsewhere stays in sight while it is worked into the words typed.
      onChange={({ target }) => { const over = draft?.over ?? policy;
        put(policy.project, target.value === over.text ? null : { text: target.value, over,
          problem: typeof draft?.problem === "object" ? draft.problem : undefined }); }} />;
  };
  const shared = policyOf(null)!;
  return <div data-settings-policy>
    <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
      <SettingSection id="policy-global-heading" title={t("settings.policy.global")} note={t("settings.policy.globalNote")} spaced>
        {editor(shared, "policy-global-heading", t("settings.policy.globalExample"), "min-h-56")}
      </SettingSection>
      {projects.length > 0 && <SettingSection id="policy-projects-heading" title={t("project.policy")} note={t("settings.policy.projectsNote")} spaced>
        {projects.map(({ id, title, color, depth }) => {
          const policy = policyOf(id);
          // Made since the policies were read: its own come with the read under way.
          return policy && <div key={id} data-policy-project={id} className="flex min-w-0 flex-col gap-2"
            style={depth ? { paddingInlineStart: `${depth * 1.5}rem` } : undefined}>
            <h3 id={`policy-${id}-name`} className="m-0 flex min-w-0 items-center gap-2 text-base font-normal">
              <ProjectTile name={title} color={color} size={24} />
              <span dir="auto" title={title} className="min-w-0 cap-truncate">{title}</span>
              <span className="flex-none text-sm text-soft tabular-nums">{id}</span>
            </h3>
            {editor(policy, `policy-${id}-name`, t("project.policyExample"), "min-h-32 max-h-[min(24rem,45dvh)] [field-sizing:content]")}
          </div>;
        })}
      </SettingSection>}
    </fieldset>
    {actions && createPortal(<div data-policy-save>
      {dirty && <ChangeReasonField id="policy-reason" className="mb-2" value={reason} onChange={setReason} disabled={saving} />}
      <SettingsActions status={status({ saving,
        changed: changed.map(({ project }) => project === null ? t("settings.policy.global") : projects.find(({ id }) => id === project)!.title) })}>
        <Button type="button" variant="outline" disabled={!dirty || saving} onClick={discard}>{t("settings.discard")}</Button>
        <Button type="button" disabled={!dirty || saving || denied} onClick={() => void submit()}>{t("settings.server.save")}</Button>
      </SettingsActions>
    </div>, actions)}
  </div>;
}
