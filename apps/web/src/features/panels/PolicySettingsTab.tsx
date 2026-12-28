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
import { useDialogStore } from "@/state/dialog-store";
import { InheritedPolicies, PolicyVersusAgentsMd } from "./PolicyContext";
import { PolicyRow } from "./PolicyRow";
import { PolicyEditor, useShowPolicyProblem, type PolicyProblem } from "./PolicyEditor";
import { useSettingsDraft } from "./settings-leave";

/** One policy as typed, and the one it was typed over: written back to that, it is no draft. `problem` is why its last save was not made. */
type Draft = { text: string; over: Policy; problem?: PolicyProblem };

/**
 * The policy agents follow, all of it in one place: the global one in a box to write in, then every listed project's
 * own, each a row that opens its box. One save writes those that changed, each against its own revision, so one refused stays as typed
 * while the others are saved.
 */
export function PolicySettingsTab({ actions }: { actions: HTMLElement | null }) {
  const { t } = useTranslation("panels");
  // The project whose row the opening asked for, opened so that what is written in it is read.
  const asked = useDialogStore(state => state.dialog?.kind === "settings" && typeof state.dialog.focus === "object" ? state.dialog.focus.project : undefined);
  const projects = useProjects();
  const { query, policyOf } = usePolicies(null);
  const save = useSavePolicy(), denied = useWriteDisabled();
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const status = useDraftStatus();
  // The policies the last save refused, in the order shown: each one's row opens, and the first box is brought into view.
  const [refused, setRefused] = useState<readonly (string | null)[]>([]);
  useShowPolicyProblem(refused.length ? `policy-${policyKey(refused[0]!)}` : null, refused);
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
    let failed = false;
    const kept: (string | null)[] = [];
    for (const { project, draft } of changed) {
      try {
        await save({ project, text: draft.text, expectedRevision: draft.over.revision, reason });
        put(project, null);
      } catch (error) {
        failed = true;
        if (!(error instanceof PolicyNotSaved) && isAppFailure(error)) { notify.failure(error, { about: "save policy" }); break; }
        kept.push(project);
        // What is typed stays; over a policy saved elsewhere meanwhile, saving again goes over that one.
        put(project, error instanceof PolicyNotSaved ? { ...draft, over: error.current ?? draft.over, problem: error }
          : { ...draft, problem: problemText(error) });
      }
    }
    setSaving(false);
    setRefused(kept);
    if (failed) return;
    setReason("");
    notify.success(t("settings.policy.saved"));
  };

  const sharedHeading = { id: "policy-global-heading", title: t("settings.policy.global"), note: t("settings.policy.globalNote") };
  const projectsHeading = { id: "policy-projects-heading", title: t("project.policy"), note: t("settings.policy.projectsNote") };
  if (!query.data) return query.isError
    ? <SettingFailure what={t("settings.policy.loadError")} error={query.error} retry={() => void query.refetch()} />
    : [{ ...sharedHeading, rows: 3 }, { ...projectsHeading, rows: projects.length }].map(({ rows, ...heading }) => rows > 0 &&
      <SettingSection key={heading.id} {...heading} spaced><SettingPlaceholder><RegionSkeleton shape="settingRows" rows={rows} /></SettingPlaceholder></SettingSection>);

  const draftOf = (policy: Policy) => {
    const held = drafts[policyKey(policy.project)];
    // Only space around it typed is no draft to keep over a policy saved elsewhere since.
    return held && (held.over.revision >= policy.revision || policyChanged(held.over.text, held.text)) ? held : undefined;
  };
  const textOf = (policy: Policy) => draftOf(policy)?.text ?? policy.text;
  const editor = (policy: Policy, labelledBy: string, example: string) => {
    const key = policyKey(policy.project), draft = draftOf(policy), text = textOf(policy);
    return <PolicyEditor id={`policy-${key}`} project={policy.project} length={[...text].length} aria-labelledby={labelledBy}
      problem={draft?.problem} onTakeSaved={() => put(policy.project, null)}
      placeholder={example} value={text}
      // What was saved elsewhere stays in sight while it is worked into the words typed.
      onChange={({ target }) => { const over = draft?.over ?? policy;
        put(policy.project, target.value === over.text ? null : { text: target.value, over,
          problem: typeof draft?.problem === "object" ? draft.problem : undefined }); }} />;
  };
  const shared = policyOf(null)!;
  return <div data-settings-policy>
    <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
      <SettingSection {...sharedHeading} spaced>
        <PolicyVersusAgentsMd />
        {editor(shared, sharedHeading.id, t("settings.policy.globalExample"))}
      </SettingSection>
      {projects.length > 0 && <SettingSection {...projectsHeading}>
        {projects.map(project => {
          const { id, title, color, depth } = project, policy = policyOf(id);
          // Made since the policies were read: its own come with the read under way.
          return policy && <div key={id} data-policy-project={id}>
            <PolicyRow title={title} opened={asked === id} length={[...textOf(policy)].length} problem={refused.includes(id) && refused}
              name={<span id={`policy-${id}-name`} className="flex min-w-0 items-center gap-3" style={depth ? { paddingInlineStart: `${depth * 1.5}rem` } : undefined}>
                <ProjectTile name={title} color={color} size={24} />
                <span dir="auto" title={title} className="min-w-0 cap-truncate">{title}</span>
                <span className="flex-none text-sm text-soft tabular-nums">{id}</span>
              </span>}>
              {editor(policy, `policy-${id}-name`, t("project.policyExample"))}
              <InheritedPolicies project={project} projects={projects} />
            </PolicyRow>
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
