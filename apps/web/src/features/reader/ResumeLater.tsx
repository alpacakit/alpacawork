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
import { usePeopleStatusFor, useWorkspaceInfo } from "@/data/queries";
import type { Task } from "@/data/types";
import { formatDayTime } from "@/domain/time";
import { useDialogStore } from "@/state/dialog-store";
import { useNow } from "@/state/clock";

type ResumeStatus = z.output<typeof resumeStatusSchema>;
type Reservation = NonNullable<ResumeStatus["reservation"]>;
type Time = { kind: "release" } | { kind: "custom"; at: string };

/** The stopped conversation of a Task, whether it can be continued later, and its latest reservation. */
export function useResumeStatus(task: Pick<Task, "id" | "hash">) {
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

/**
 * A time ahead (a release, a reservation's) is said on the minute it is reached, rounded up as the list row says a
 * reset, never promising an earlier one; a time that has passed is said as History says it.
 */
export const minuteAhead = (iso: string) => new Date(Math.ceil(Date.parse(iso) / 60_000) * 60_000);
export const aheadWords = (iso: string, locale: string) => formatDayTime(minuteAhead(iso).toISOString(), locale);

const reasonOf = (error: unknown): ResumeReason | null =>
  error instanceof ApiError ? (error.detail as { resumeReason?: ResumeReason } | undefined)?.resumeReason ?? null : null;

/** A time as the picker holds it: local "YYYY-MM-DDTHH:mm". */
const pickerValue = (at: Date) => {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

/** What became of a reservation that stood down: the records' event and its time, else its reason. */
function skippedWords(reservation: Reservation, t: (key: string, values?: Record<string, unknown>) => string, locale: string) {
  const when = reservation.skippedAt && formatDayTime(reservation.skippedAt, locale);
  if (reservation.skippedBy && when) return t(`resume.skippedBy.${reservation.skippedBy}`, { when });
  const reason = t(`resume.reason.${reservation.reason}`);
  return when ? t("resume.skippedAt", { when, reason }) : t("resume.skipped", { reason });
}

/**
 * Continue later with the same AI, under a stopped turn's sentence: the line says the reservation's state, the
 * button beside "Continue with the same AI" opens the time choice or cancels a pending reservation, and while one is
 * pending, continuing now asks first (`confirmNow`: what it will do), as it gives the reservation up.
 */
export function useResumeLater(task: Task) {
  const { t, i18n } = useTranslation("ui");
  const now = useNow();
  const status = useResumeStatus(task);
  const write = useResumeWrite(task);
  const [open, setOpen] = useState(false);
  const data = status.data;
  if (!data || !data.target) return null;
  const sameStop = (reservation: ResumeStatus["reservation"]) => reservation && reservation.target.failureLogId === data.target!.failureLogId;
  const reservation = sameStop(data.reservation) ? data.reservation : null;
  const reason = (code: ResumeReason) => t(`resume.reason.${code}`);
  const writeReason = write.error ? reasonOf(write.error) : null;
  const pending = reservation?.state === "pending";
  const releaseAt = data.eligibility.eligible ? data.eligibility.releaseAt : null;
  const line = write.error ? t("resume.refused", { reason: writeReason ? reason(writeReason) : errorText(write.error) })
    : pending ? t("resume.pending", { when: aheadWords(reservation.at, i18n.language) })
    : reservation?.state === "skipped" ? skippedWords(reservation, t, i18n.language)
    : !data.eligibility.eligible ? t("resume.unavailable", { reason: reason(data.eligibility.reason) })
    : null;
  const schedule = (time: Time) => write.mutate({ name: "resume-schedule", data: { resumeFrom: data.target, time } },
    { onSuccess: () => setOpen(false) });
  const button = pending
    ? <Button variant="outline" data-turn-action="resume-cancel" className="min-h-6 px-2 text-xs" disabled={write.isPending}
      onClick={() => write.mutate({ name: "resume-cancel", data: { reservationId: reservation.id } })}>{t("resume.cancel")}</Button>
    : <Button variant="outline" data-turn-action="resume-later" aria-expanded={open} className="min-h-6 px-2 text-xs"
      disabled={!data.eligibility.eligible || write.isPending} onClick={() => { write.reset(); setOpen(!open); }}>{t("resume.later")}</Button>;
  const picker = open && !pending && data.eligibility.eligible
    ? <Picker releaseAt={releaseAt} busy={write.isPending} onPick={schedule} /> : null;
  const early = releaseAt !== null && Date.parse(releaseAt) > now;
  const confirmNow = pending ? t(early ? "resume.confirmNowEarly" : "resume.confirmNow") : null;
  return { line, button, picker, confirmNow };
}

/**
 * The time to continue at: what it does, then the time, set to the release where one is known (kept as it is, the
 * reservation follows the release itself), with a note under a time before it; where none is known, where to read it.
 */
function Picker({ releaseAt, busy, onPick }: { releaseAt: string | null; busy: boolean; onPick: (time: Time) => void }) {
  const { t } = useTranslation("ui");
  const release = releaseAt === null ? "" : pickerValue(minuteAhead(releaseAt));
  const [at, setAt] = useState(release);
  const early = releaseAt !== null && at !== "" && new Date(at).getTime() < Date.parse(releaseAt);
  return <span data-resume-picker className="mt-2 block">
    <span className="block">{t(releaseAt === null ? "resume.pickUnknown" : "resume.pick")}</span>
    <span className="mt-1 flex flex-wrap items-center gap-2">
      <Input type="datetime-local" aria-label={t("resume.custom")} value={at} onChange={event => setAt(event.target.value)} className="h-7 w-auto text-xs" />
      <Button variant="outline" className="min-h-6 px-2 text-xs" disabled={busy || !at}
        onClick={() => onPick(at === release ? { kind: "release" } : { kind: "custom", at: new Date(at).toISOString() })}>{t("resume.atCustom")}</Button>
    </span>
    {early && <span data-resume-early className="mt-1 block text-xs text-muted">{t("resume.beforeRelease")}</span>}
  </span>;
}

/**
 * While the Run that took the Task from an error back to work goes on, what became of the reservation for the stop
 * that Run continues (its `resumes`): it started this work (when, and where to see it), or it was given up for
 * continuing by hand. Only then is it read.
 */
export function ResumedNote({ task }: { task: Task }) {
  const last = task.stateLog.at(-1);
  const runId = task.state === "doing" && last?.fromState === "error" && last.toState === "doing" ? last.runId : undefined;
  return runId ? <ReservationOutcome task={task} runId={runId} /> : null;
}

function ReservationOutcome({ task, runId }: { task: Task; runId: string }) {
  const { t, i18n } = useTranslation("ui");
  const stopped = usePeopleStatusFor(task.id).runs.get(runId)?.resumes;
  const reservation = useResumeStatus(task).data?.reservation;
  if (!stopped || reservation?.target.runId !== stopped) return null;
  if (reservation.state === "accepted" && reservation.runId === runId)
    return <p data-resume-accepted className="my-type-close text-sm">{t("resume.accepted", { when: formatDayTime(reservation.at, i18n.language) })}{" "}
      <button type="button" className="underline underline-offset-2" onClick={() => useDialogStore.getState().openRun({ runId })}>{t("resume.openRun")}</button>
    </p>;
  if (reservation.state === "skipped" && reservation.skippedBy === "continued")
    return <p data-resume-given-up className="my-type-close text-sm">{skippedWords(reservation, t, i18n.language)}</p>;
  return null;
}
