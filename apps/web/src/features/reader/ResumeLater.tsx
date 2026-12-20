import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { resumeReservationSchema, resumeStatusSchema, type ResumeReason } from "@alpacawork/contract";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, errorText } from "@/data/client";
import { api } from "@/data/resources";
import { workspaceWriteBasis } from "@/data/connection";
import { useWorkspaceInfo } from "@/data/queries";
import type { Task } from "@/data/types";
import { formatDayTime } from "@/domain/time";
import { useDialogStore } from "@/state/dialog-store";

type ResumeStatus = z.output<typeof resumeStatusSchema>;
type Time = { kind: "release" } | { kind: "custom"; at: string };

/** The stopped conversation of a Task, whether it can be continued later, and its latest reservation. */
function useResumeStatus(task: Pick<Task, "id" | "hash">) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ queryKey: ["resume-status", root, task.id, task.hash], enabled: !!root,
    queryFn: ({ signal }) => api.request(`${commandRoute("task/resume-status")}?task=${encodeURIComponent(task.id)}`, resumeStatusSchema, signal) });
}

function useResumeWrite(task: Pick<Task, "id">) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return useMutation({ meta: { errorToast: false },
    mutationFn: (input: { name: "resume-schedule" | "resume-cancel"; data: Record<string, unknown> }) =>
      api.request(commandRoute(`task/${input.name}`), resumeReservationSchema, undefined, { task: task.id, ...input.data },
        crypto.randomUUID(), workspaceWriteBasis()),
    onSettled: () => client.invalidateQueries({ queryKey: ["resume-status", root, task.id] }) });
}

/** Times are said on the minute the work can start, as the list row says a reset. */
const onMinute = (iso: string, locale: string) => formatDayTime(new Date(Math.ceil(Date.parse(iso) / 60_000) * 60_000).toISOString(), locale);

const reasonOf = (error: unknown): ResumeReason | null =>
  error instanceof ApiError ? (error.detail as { resumeReason?: ResumeReason } | undefined)?.resumeReason ?? null : null;

/** A local "YYYY-MM-DDTHH:mm" for the picker, an hour from now on the minute. */
const pickerDefault = (now: number) => {
  const at = new Date(Math.ceil((now + 3_600_000) / 60_000) * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

/**
 * Continue later with the same AI, under a stopped turn's sentence: the line says the reservation's state, the
 * button beside "Continue with the same AI" opens the time choice or cancels a pending reservation.
 */
export function useResumeLater(task: Task) {
  const { t, i18n } = useTranslation("ui");
  const status = useResumeStatus(task);
  const write = useResumeWrite(task);
  const [open, setOpen] = useState(false);
  const data = status.data;
  if (!data || !data.target) return null;
  const sameStop = (reservation: ResumeStatus["reservation"]) => reservation && reservation.target.failureLogId === data.target!.failureLogId;
  const reservation = sameStop(data.reservation) ? data.reservation : null;
  const when = (iso: string) => onMinute(iso, i18n.language);
  const reason = (code: ResumeReason) => t(`resume.reason.${code}`);
  const writeReason = write.error ? reasonOf(write.error) : null;
  const pending = reservation?.state === "pending";
  const line = write.error ? t("resume.refused", { reason: writeReason ? reason(writeReason) : errorText(write.error) })
    : pending ? t("resume.pending", { when: when(reservation.at) })
    : reservation?.state === "skipped" ? t("resume.skipped", { reason: reason(reservation.reason!) })
    : !data.eligibility.eligible ? t("resume.unavailable", { reason: reason(data.eligibility.reason) })
    : null;
  const schedule = (time: Time) => write.mutate({ name: "resume-schedule", data: { resumeFrom: data.target, time } },
    { onSuccess: () => setOpen(false) });
  const button = pending
    ? <Button variant="outline" data-turn-action="resume-cancel" className="min-h-6 px-2 text-xs" disabled={write.isPending}
      onClick={() => write.mutate({ name: "resume-cancel", data: { reservationId: reservation.id } })}>{t("resume.cancel")}</Button>
    : <Button variant="outline" data-turn-action="resume-later" aria-expanded={open} className="min-h-6 px-2 text-xs"
      disabled={!data.eligibility.eligible || write.isPending} onClick={() => { write.reset(); setOpen(!open); }}>{t("resume.later")}</Button>;
  const releaseAt = data.eligibility.eligible ? data.eligibility.releaseAt : null;
  const picker = open && !pending && data.eligibility.eligible
    ? <Picker releaseAt={releaseAt && when(releaseAt)} busy={write.isPending} onPick={schedule} /> : null;
  return { line, button, picker };
}

function Picker({ releaseAt, busy, onPick }: { releaseAt: string | null; busy: boolean; onPick: (time: Time) => void }) {
  const { t } = useTranslation("ui");
  const [at, setAt] = useState(() => pickerDefault(Date.now()));
  return <span data-resume-picker className="mt-2 flex flex-wrap items-center gap-2">
    {releaseAt && <Button variant="outline" className="min-h-6 px-2 text-xs" disabled={busy}
      onClick={() => onPick({ kind: "release" })}>{t("resume.atRelease", { when: releaseAt })}</Button>}
    <Input type="datetime-local" aria-label={t("resume.custom")} value={at} onChange={event => setAt(event.target.value)} className="h-7 w-auto text-xs" />
    <Button variant="outline" className="min-h-6 px-2 text-xs" disabled={busy || !at}
      onClick={() => onPick({ kind: "custom", at: new Date(at).toISOString() })}>{t("resume.atCustom")}</Button>
  </span>;
}

/**
 * While the Run that took the Task from an error back to work goes on, whether a reservation started it: when, and
 * where to see that work. Only then is the reservation read.
 */
export function ResumedNote({ task }: { task: Task }) {
  const last = task.stateLog.at(-1);
  const runId = task.state === "doing" && last?.fromState === "error" && last.toState === "doing" ? last.runId : undefined;
  return runId ? <ReservedResume task={task} runId={runId} /> : null;
}

function ReservedResume({ task, runId }: { task: Task; runId: string }) {
  const { t, i18n } = useTranslation("ui");
  const reservation = useResumeStatus(task).data?.reservation;
  if (reservation?.state !== "accepted" || reservation.runId !== runId) return null;
  return <p data-resume-accepted className="my-type-close text-sm">{t("resume.accepted", { when: onMinute(reservation.at, i18n.language) })}{" "}
    <button type="button" className="underline underline-offset-2" onClick={() => useDialogStore.getState().openRun({ runId })}>{t("resume.openRun")}</button>
  </p>;
}
