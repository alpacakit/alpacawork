import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { policyKey, type Policy } from "@alpacawork/contract";
import { ChangeReasonField } from "@/components/settings/ChangeReasonField";
import { SettingFailure } from "@/components/settings/SettingReadFailure";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SettingsActions } from "@/components/settings/SettingsActions";
import { SettingSection } from "@/components/settings/SettingSection";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { ProjectTile } from "@/components/ui/project-tile";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/data/client";
import { policyChanged, usePolicies, useSavePolicy } from "@/data/policies";
import { useProjects, useWriteDisabled } from "@/data/queries";
import { isAppFailure, problemText } from "@/features/forms/problem-text";
import { useHoldReload } from "@/features/update/reload-holds";
import { notify } from "@/lib/notify";
import { PolicyEditor } from "./PolicyEditor";
import { useSettingsDraft } from "./settings-leave";

/** One policy as typed, against the revision it was typed over; `problem` is why its last save was refused. */
type Draft = { text: string; revision: number; problem?: string };

/**
 * The policy agents follow, all of it in one place: the global one, then every listed project's own under it, each in
 * a box to write in. One save writes those that changed, each against its own revision, so one refused stays as typed
 * while the others are saved.
 */
export function PolicySettingsTab({ actions }: { actions: HTMLElement | null }) {
  const { t } = useTranslation("panels");
  const projects = useProjects();
  const { query, policyOf } = usePolicies();
  const save = useSavePolicy(), denied = useWriteDisabled();
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false), [saved, setSaved] = useState(false);
  // The first policy the last save refused: its box is brought into view, since the boxes run past the screen.
  const [refused, setRefused] = useState<{ project: string | null } | null>(null);
  useEffect(() => {
    if (refused) document.getElementById(`policy-${policyKey(refused.project)}-problem`)?.scrollIntoView?.({ block: "center" });
  }, [refused]);
  const changed = [null, ...projects.map(({ id }) => id)].flatMap(project => {
    const policy = policyOf(project), draft = drafts[policyKey(project)];
    return policy && draft && policyChanged(policy.text, draft.text) ? [{ project, draft }] : [];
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
        await save({ project, text: draft.text, expectedRevision: draft.revision, reason });
        put(project, null);
      } catch (error) {
        failed = true;
        if (isAppFailure(error)) { notify.failure(error, { about: "save policy" }); break; }
        // Changed elsewhere meanwhile: what is typed stays, and saving again goes over the policy as it now is.
        const now = error instanceof ApiError && error.retry === "reread" ? (await query.refetch()).data?.policies.find(each => each.project === project) : undefined;
        first ??= { project };
        put(project, now ? { ...draft, revision: now.revision, problem: t("settings.policy.changedElsewhere") } : { ...draft, problem: problemText(error) });
      }
    }
    setSaving(false);
    setRefused(first);
    setSaved(!failed);
    if (!failed) setReason("");
  };

  if (!query.data) return query.isError
    ? <SettingFailure what={t("settings.policy.loadError")} error={query.error} retry={() => void query.refetch()} />
    : <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={6} /></SettingPlaceholder>;

  const editor = (policy: Policy, labelledBy: string, example: string, className: string) => {
    const key = policyKey(policy.project), draft = drafts[key], text = draft?.text ?? policy.text;
    return <>
      <PolicyEditor id={`policy-${key}`} project={policy.project} length={[...text].length} aria-labelledby={labelledBy} aria-invalid={!!draft?.problem}
        {...(draft?.problem && { "aria-describedby": `policy-${key}-problem` })}
        placeholder={example} className={className} value={text}
        onChange={event => { setSaved(false); put(policy.project, { text: event.target.value, revision: draft?.revision ?? policy.revision }); }} />
      {draft?.problem && <FieldError id={`policy-${key}-problem`} className="mt-0 flex flex-wrap items-center gap-3">
        <span>{draft.problem}</span>
        <Button type="button" variant="outline" onClick={() => put(policy.project, null)}>{t("settings.server.reload")}</Button>
      </FieldError>}
    </>;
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
    {actions && (dirty || saving || saved) && createPortal(<div data-policy-save>
      {dirty && <ChangeReasonField id="policy-reason" className="mb-2" value={reason} onChange={setReason} disabled={saving} />}
      <SettingsActions status={t(saving ? "settings.personal.saving" : dirty ? "settings.status.dirty" : "settings.status.saved")}>
        <Button type="button" variant="outline" disabled={!dirty || saving} onClick={discard}>{t("settings.discard")}</Button>
        <Button type="button" disabled={!dirty || saving || denied} onClick={() => void submit()}>{t("settings.server.save")}</Button>
      </SettingsActions>
    </div>, actions)}
  </div>;
}
