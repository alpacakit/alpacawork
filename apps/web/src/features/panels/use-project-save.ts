import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { ControlTaskHeadDTO } from "@alpacawork/contract/control";
import { retryOf } from "@/data/client";
import { rowWriteBasis, workspaceWriteBasis, type WriteBasis } from "@/data/connection";
import { useTask, useTaskView, useWorkspaceInfo, useWriteDisabled } from "@/data/queries";
import { saveSchema, useTaskSchema } from "@/data/fields";
import { PolicyNotSaved, policyChanged, usePolicies, useSavePolicy } from "@/data/policies";
import { useSaveScopedSettings, useScopedSettings } from "@/data/scoped-settings";
import type { WorkspaceInfo } from "@/data/types";
import { intentKey, useWriteIntent } from "@/data/write-intent";
import { useAnswerGuard } from "@/features/forms/answer-guard";
import { useServerForm } from "@/features/forms/server-form";
import { draftAfterResend, draftSummary, projectChange, projectCommand, projectDraftSchema, saveProject, schemaChanged, scopedChanges, scopedDraft, unreadableLimits, type ProjectDraft, type ProjectUpdate } from "./settings-draft";
import { TOP } from "./ProjectOptions";
import { settingsWrites } from "./settings-writes";

export type Project = WorkspaceInfo["projects"][number];
/** What the draft was last read or saved as, the project Task's hash a save expects, and the revisions of its policy and of the settings it decides itself. */
type Base = { hash: string; policyRevision: number; revision: number; draft: ProjectDraft };

/**
 * A project's settings as a draft to save: what it starts from, what a save writes, and what a lost or refused save
 * leaves.
 *
 * Saving writes, each only when it changed: config.yaml's code location first (it leaves the Task's hash as it was
 * read), then the project it is in, then its own fields (field use, so a field just added takes its value), then the Task once
 * (title, colour, summary), then its policy, then the settings it decides in place of the workspace's (`scoped`:
 * read and written only where they are shown). Each says its own failure, so one may be saved while another is not.
 */
export function useProjectSave(project: Project, options?: {
  scoped?: boolean;
  /** Everything typed is saved: by this save, or as a check of a lost one found. */
  onSaved?: () => void;
}) {
  const includeScoped = options?.scoped ?? false;
  const { t } = useTranslation("panels");
  const client = useQueryClient();
  const root = useWorkspaceInfo((info) => info.root);
  const writeDisabled = useWriteDisabled(project.id);
  const task = useTask(project.id);
  const { detail, query } = useTaskView(task);
  // The fields the project's Tasks use (field get at the project): its own summary is not among them.
  const tasksSchema = useTaskSchema(project.id);
  const scopedQuery = useScopedSettings(project.id, includeScoped);
  const saveScoped = useSaveScopedSettings();
  const { query: policiesQuery, policyOf } = usePolicies(project.id);
  const savePolicy = useSavePolicy();
  // Why the last save left the policy unsaved; what is typed stays, over the policy as it is now saved.
  const [policyProblem, setPolicyProblem] = useState<PolicyNotSaved | null>(null);
  const [base, setBase] = useState<Base | null>(null);
  const [reason, setReason] = useState("");
  const send = (input: ProjectUpdate, opId: string, basis?: WriteBasis) => saveProject(client, input, opId, basis);
  const recovery = (body: ProjectUpdate) => ({ path: projectCommand(body), response: 'task' as const, body });
  const taskIntent = useWriteIntent<ProjectUpdate, ControlTaskHeadDTO>(intentKey(root, "project-settings", project.id), recovery);
  const placeIntent = useWriteIntent<ProjectUpdate, ControlTaskHeadDTO>(intentKey(root, "project-location", project.id), recovery);
  const moveIntent = useWriteIntent<ProjectUpdate, ControlTaskHeadDTO>(intentKey(root, "project-parent", project.id), recovery);
  // In the order they are written: the location first.
  const writes = settingsWrites([placeIntent, moveIntent, taskIntent], send);
  /** The draft as a save sends it. */
  const sentDraft = (typed: ProjectDraft): ProjectDraft => ({ ...typed, title: typed.title.trim(), alias: typed.alias.trim(), cwd: typed.cwd.trim() });
  /** Whether any part of `sent` is still to be written over `was`. */
  const unsaved = (was: ProjectDraft, sent: ProjectDraft) => sent.cwd !== was.cwd || sent.parent !== was.parent || schemaChanged(was, sent)
    || Object.keys(projectChange(was, sent)).length > 0 || policyChanged(was.policy, sent.policy)
    || includeScoped && Object.keys(scopedChanges(was.scoped, sent.scoped)).length > 0;
  const form = useServerForm<ProjectDraft>({ schema: projectDraftSchema,
    submit: async (valid) => {
      if (base === null || writeDisabled || writes.busy) return false;
      const answer = capture();
      const was = base.draft, sent = sentDraft(valid);
      if (unreadableLimits(sent.scoped).length) return false;
      const scoped = includeScoped ? scopedChanges(was.scoped, sent.scoped) : {};
      const change = projectChange(was, sent);
      // The location goes first: it writes config.yaml only, so the Task keeps the hash both writes were read with.
      let saved: Base = base, placeFailure: { error: unknown } | null = null;
      // The location publishes a row with the expected hash. A move or a schema save may advance the hash before the feed.
      const sendNext = (input: ProjectUpdate, opId: string, basis?: WriteBasis) => saved === base ? send(input, opId, basis)
        : send(input, opId, basis ?? (saved.hash !== base.hash ? workspaceWriteBasis() : rowWriteBasis(project.id, input.expectedTaskHash)));
      if (sent.cwd !== was.cwd) {
        const writing = placeIntent.submit(() => ({ task: project.id, cwd: sent.cwd || null, expectedTaskHash: base.hash }), send);
        if (writing === undefined) return false;
        try {
          const task = await writing;
          if (!answer.sameDraft()) return;
          saved = { ...saved, hash: task.hash, draft: { ...saved.draft, cwd: sent.cwd } };
        } catch (error) {
          if (!answer.sameDraft()) return;
          placeFailure = { error };
        }
      }
      try {
        if (sent.parent !== was.parent) {
          const writing = moveIntent.submit(() => ({ task: project.id, parent: sent.parent, expectedTaskHash: saved.hash }), sendNext);
          if (writing === undefined) { keep(saved, valid); return false; }
          const task = await writing;
          if (!answer.sameDraft()) return;
          saved = { ...saved, hash: task.hash, draft: { ...saved.draft, parent: sent.parent } };
        }
        if (schemaChanged(was, sent)) {
          // The fields before the values: a value of a field just added is written against the schema that has it.
          const written = await saveSchema(client, root, { task: project.id, fields: sent.ownFields ? sent.fields : null, expectedTaskHash: saved.hash }, crypto.randomUUID());
          if (!answer.sameDraft()) return;
          saved = { ...saved, hash: written.task.hash, draft: { ...saved.draft, fields: sent.fields, ownFields: sent.ownFields } };
        }
        if (Object.keys(change).length) {
          const writing = taskIntent.submit(() => ({ task: project.id, ...change, expectedTaskHash: saved.hash }), sendNext);
          if (writing === undefined) { keep(saved, valid); return false; }
          const task = await writing;
          if (!answer.sameDraft()) return;
          saved = { ...saved, hash: task.hash, draft: { ...sent, policy: was.policy, cwd: saved.draft.cwd, fields: saved.draft.fields, ownFields: saved.draft.ownFields, scoped: saved.draft.scoped } };
        }
        if (policyChanged(was.policy, sent.policy)) {
          const written = await savePolicy({ project: project.id, text: sent.policy, expectedRevision: saved.policyRevision, reason }).catch((error: unknown) => {
            if (error instanceof PolicyNotSaved) return error;
            throw error;
          });
          if (!answer.sameDraft()) return;
          if (written instanceof PolicyNotSaved) {
            const { current } = written;
            keep(current ? { ...saved, policyRevision: current.revision, draft: { ...saved.draft, policy: current.text } } : saved, valid);
            setPolicyProblem(written);
            return false;
          }
          setPolicyProblem(null);
          saved = { ...saved, policyRevision: written.revision, draft: { ...saved.draft, policy: written.text } };
        }
        if (Object.keys(scoped).length) {
          const written = await saveScoped({ project: project.id, expectedRevision: saved.revision, values: scoped,
            reason: "automations.edit_approval" in scoped ? reason : undefined }, crypto.randomUUID());
          if (!answer.sameDraft()) return;
          saved = { ...saved, revision: written.revision, draft: { ...saved.draft, scoped: sent.scoped } };
        }
      } catch (error) {
        if (!answer.sameDraft()) return;
        keep(saved, valid);
        throw error;
      }
      if (placeFailure) {
        // What the Task took stays saved; the location says why it was not.
        keep(saved, valid);
        if (policyChanged(was.policy, sent.policy)) setReason("");
        form.setError("cwd", { type: "server", message: t("project.locationNotSaved") });
        if (retryOf(placeFailure.error) !== "fix") throw placeFailure.error;
        return false;
      }
      setBase(saved);
      form.reset(saved.draft);
      setReason("");
      options?.onSaved?.();
    },
  });
  const capture = useAnswerGuard(form);
  /** A part saved and a part not: the saved part is the base now, and the rest stays as typed. */
  const keep = (saved: Base, typed: ProjectDraft) => { setBase(saved); form.reset(saved.draft); form.reset(typed, { keepDefaultValues: true }); };
  // The draft starts from a read of the project's Task made for this opening (its title, colour, values and hash
  // together), not one kept from before (a reload keeps the views read earlier), and its code location as the index
  // has it; later reads do not move it.
  const [read, setRead] = useState(false);
  useEffect(() => {
    let live = true;
    void query.refetch().then(() => { if (live) setRead(true); });
    return () => { live = false; };
    // Once, as the settings open: the reread after a refusal reads again itself.
  }, []);
  useEffect(() => {
    const schema = tasksSchema.data;
    const scopedReady = !includeScoped || Boolean(scopedQuery.data && !scopedQuery.isFetching);
    const policy = policiesQuery.isFetching ? undefined : policyOf(project.id);
    if (base !== null || !read || query.isFetching || !detail?.settings || !schema || tasksSchema.isFetching || !scopedReady || !policy) return;
    const start: ProjectDraft = { title: detail.title, alias: detail.settings.alias ?? "", color: detail.settings.color, parent: detail.parent ?? TOP, cwd: project.cwd ?? "",
      fields: [...schema.fields], ownFields: schema.from === project.id,
      scoped: scopedDraft(includeScoped ? scopedQuery.data?.settings : undefined),
      summary: draftSummary(detail.values.values), policy: policy.text };
    form.reset(start);
    setPolicyProblem(null);
    setBase({ hash: detail.hash, policyRevision: policy.revision, revision: scopedQuery.data?.revision ?? 0, draft: start });
  }, [base, read, query.isFetching, detail, tasksSchema.data, tasksSchema.isFetching, includeScoped, scopedQuery.data, scopedQuery.isFetching, policiesQuery.data, policiesQuery.isFetching, project.cwd, form]);

  /**
   * Load the latest. A save whose answer was lost is sent again first, as the same operation, and what it answers is
   * folded into the base; what was not sent stays as typed. A refusal (of the save, or of the resent one: changed
   * elsewhere) starts the draft again from the latest read. A restore refusal keeps the record and typed draft.
   */
  const reread = async () => {
    if (base === null) return;
    const answer = capture(), typed = form.getValues();
    let next = base;
    const checked = writes.unconfirmed ? await writes.check(form, (sent, task) => {
      next = { ...next, hash: task.hash, draft: draftAfterResend(next.draft, sent) };
    }) : undefined;
    if (checked === "retained" || !answer.sameOpening()) return;
    writes.clear(form);
    if (checked === "complete") {
      keep(next, typed);
      if (!unsaved(next.draft, sentDraft(typed))) options?.onSaved?.();
      return;
    }
    // The draft starts again from all reads: the Task, the fields its Tasks use, its policy, and (when shown) the settings it decides.
    await Promise.all([query.refetch(), tasksSchema.refetch(), policiesQuery.refetch(), ...(includeScoped ? [scopedQuery.refetch()] : [])]);
    if (!answer.sameOpening()) return;
    setReason("");
    setBase(null);
  };
  const { pending, busy, unproven, unconfirmed, blocked } = writes;
  return { checkKey: writes.checkKey, form, base, task, query, tasksSchema, scopedQuery, policiesQuery, pending, busy, writeDisabled, reread, unproven, unconfirmed, blocked, reason, setReason, policyProblem, setPolicyProblem };
}
